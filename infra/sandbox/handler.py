"""ARO code sandbox: a RunPod Serverless (CPU) worker that runs one command or
Python snippet per job, then restarts, so nothing carries over between jobs.

Input (job["input"]):
  mode:            "repo" (default) | "python"
  repo_url:        short-lived tarball URL (GitHub's redirect for /tarball/<ref>,
                   created by the Edge Function; it expires in minutes, so the
                   user's GitHub token never reaches this worker)
  files:           {path: content | null} staged edits applied on top (null = delete)
  command:         shell command, run in the repository root (mode "repo")
  code:            Python source (mode "python")
  toolchains:      ["node", "go"] to install before running
  timeout_seconds: 10..300

Browser checks (mode "browser"): the repository is set up with `setup` (e.g. "npm ci && npm run build"),
served on 127.0.0.1 by `serve` (a command that listens on `port`) or as static files from `static_dir`,
and each of `paths` (up to 5) is opened in headless Chromium (Playwright) at desktop and phone width.
The result reports HTTP status, page errors, console errors, failed requests, broken images, sideways
overflow on phones, headings and visible text; exit code 1 when a problem was found.

Isolation: the command runs as an unprivileged user with a minimal environment
(no RunPod or other credentials), in a fresh directory, with a time limit and
output cap; the worker is refreshed after every job.
"""

import json
import os
import pwd
import socket
import sys
import shutil
import signal
import subprocess
import tarfile
import tempfile
import time
import urllib.request

import runpod

MAX_OUTPUT = 20_000
MAX_FILES_BYTES = 8 * 1024 * 1024
NODE_URL = "https://nodejs.org/dist/v22.11.0/node-v22.11.0-linux-x64.tar.xz"
GO_URL = "https://go.dev/dl/go1.23.3.linux-amd64.tar.gz"
USER = "sandbox"
PLAYWRIGHT_VERSION = "1.49.1"
BROWSERS = "/opt/pw-browsers"


def _clip(text: str) -> str:
    if len(text) <= MAX_OUTPUT:
        return text
    half = MAX_OUTPUT // 2
    return text[:half] + f"\n… ({len(text) - MAX_OUTPUT} characters cut) …\n" + text[-half:]


def _safe_join(root: str, rel: str) -> str:
    rel = rel.replace("\\", "/")
    while rel.startswith("./"):
        rel = rel[2:]
    parts = rel.split("/")
    if not rel or rel.startswith("/") or any(p in ("", ".", "..") for p in parts) or parts[0] == ".git":
        raise ValueError(f"unsafe path: {rel}")
    path = os.path.realpath(os.path.join(root, rel))
    if not path.startswith(os.path.realpath(root) + os.sep) or "/.git/" in f"/{rel}/":
        raise ValueError(f"unsafe path: {rel}")
    return path


def _download(url: str, dest: str, limit: int = 500 * 1024 * 1024) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "aro-sandbox"})
    with urllib.request.urlopen(req, timeout=120) as res, open(dest, "wb") as out:
        total = 0
        while chunk := res.read(1 << 20):
            total += len(chunk)
            if total > limit:
                raise ValueError("download too large")
            out.write(chunk)


def _extract_repo(archive: str, dest: str) -> None:
    with tarfile.open(archive, "r:*") as tar:
        members = []
        for m in tar.getmembers():
            parts = m.name.split("/", 1)
            if len(parts) < 2 or not parts[1]:
                continue
            if m.issym() or m.islnk() or m.isdev():
                continue
            m.name = parts[1]  # drop GitHub's "<owner>-<repo>-<sha>/" prefix
            _safe_join(dest, m.name)
            members.append(m)
        tar.extractall(dest, members=members, filter="data")


def _install(toolchains: list) -> str:
    notes = []
    tmp = tempfile.mkdtemp()
    if "node" in toolchains and not os.path.exists("/opt/node/bin/node"):
        _download(NODE_URL, f"{tmp}/node.tar.xz")
        os.makedirs("/opt/node", exist_ok=True)
        subprocess.run(["tar", "-xJf", f"{tmp}/node.tar.xz", "-C", "/opt/node", "--strip-components=1"], check=True)
        notes.append("node 22")
    if "go" in toolchains and not os.path.exists("/opt/go/bin/go"):
        _download(GO_URL, f"{tmp}/go.tar.gz")
        subprocess.run(["tar", "-xzf", f"{tmp}/go.tar.gz", "-C", "/opt"], check=True)
        notes.append("go 1.23")
    if "browser" in toolchains and not os.path.exists(f"{BROWSERS}/.ready"):
        pip = [sys.executable, "-m", "pip", "install", "-q", "--no-cache-dir", "--root-user-action=ignore", f"playwright=={PLAYWRIGHT_VERSION}"]
        subprocess.run(pip, check=True, stdout=subprocess.DEVNULL)
        env = {**os.environ, "PLAYWRIGHT_BROWSERS_PATH": BROWSERS}
        subprocess.run([sys.executable, "-m", "playwright", "install", "--with-deps", "--only-shell", "chromium"],
                       check=True, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["chmod", "-R", "a+rX", BROWSERS], check=True)
        open(f"{BROWSERS}/.ready", "w").close()
        notes.append("chromium")
    shutil.rmtree(tmp, ignore_errors=True)
    return ", ".join(notes)


def _env(extra: dict = None) -> dict:
    user = pwd.getpwnam(USER)
    return {
        "PATH": "/opt/node/bin:/opt/go/bin:/home/sandbox/.local/bin:/usr/local/bin:/usr/bin:/bin",
        "HOME": user.pw_dir,
        "LANG": "C.UTF-8",
        "CI": "1",
        "GOPATH": f"{user.pw_dir}/go",
        "GOFLAGS": "-mod=mod",
        "PIP_DISABLE_PIP_VERSION_CHECK": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
        "NPM_CONFIG_UPDATE_NOTIFIER": "false",
        "PLAYWRIGHT_BROWSERS_PATH": BROWSERS,
        **(extra or {}),
    }


def _run(args: list, cwd: str, timeout: int, extra_env: dict = None) -> dict:
    user = pwd.getpwnam(USER)
    env = _env(extra_env)
    started = time.time()
    proc = subprocess.Popen(
        args, cwd=cwd, env=env, user=user.pw_uid, group=user.pw_gid, extra_groups=[],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True,
    )
    timed_out = False
    try:
        out, _ = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        os.killpg(proc.pid, signal.SIGKILL)
        out, _ = proc.communicate()
    return {
        "exit_code": proc.returncode if not timed_out else 124,
        "timed_out": timed_out,
        "output": _clip(out.decode("utf-8", "replace")),
        "duration_ms": int((time.time() - started) * 1000),
    }


CHECK_SCRIPT = r"""
import base64, json, sys
from playwright.sync_api import sync_playwright

port, paths, result_file = int(sys.argv[1]), json.loads(sys.argv[2]), sys.argv[3]
SHOT_BUDGET = 2_400_000  # base64 characters for all screenshots together
shots_size = 0


def shot(page, path, view, quality):
    global shots_size
    data = base64.b64encode(page.screenshot(type="jpeg", quality=quality)).decode()
    if shots_size + len(data) > SHOT_BUDGET:
        return None
    shots_size += len(data)
    return {"path": path, "view": view, "jpeg": data}


base = f"http://127.0.0.1:{port}"
JS_FACTS = '''() => ({
  title: document.title,
  text: (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').slice(0, 1200),
  headings: [...document.querySelectorAll('h1,h2,h3')].slice(0, 12).map(h => h.tagName + ': ' + h.innerText.trim().slice(0, 80)),
  links: document.querySelectorAll('a[href]').length,
  buttons: document.querySelectorAll('button,[role=button]').length,
  inputs: document.querySelectorAll('input,select,textarea').length,
  unlabelled: [...document.querySelectorAll('input:not([type=hidden]),select,textarea')].filter(e => !(e.labels && e.labels.length) && !e.getAttribute('aria-label') && !e.getAttribute('placeholder')).length,
  images: document.images.length,
  broken: [...document.images].filter(i => i.complete && i.naturalWidth === 0).map(i => i.getAttribute('src')).slice(0, 5),
  noAlt: [...document.images].filter(i => !i.hasAttribute('alt')).length,
})'''
out, shots = [], []
with sync_playwright() as p:
    browser = p.chromium.launch()
    for path in paths[:5]:
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        found = {"path": path, "console": [], "errors": [], "failed": [], "bad": []}
        page.on("console", lambda m: found["console"].append(f"{m.type}: {m.text}"[:300]) if m.type == "error" else None)
        page.on("pageerror", lambda e: found["errors"].append(str(e)[:400]))
        page.on("requestfailed", lambda r: found["failed"].append(f"{r.method} {r.url} ({r.failure})"[:300]))
        page.on("response", lambda r: found["bad"].append(f"{r.status} {r.url}"[:300]) if r.status >= 400 else None)
        try:
            res = page.goto(base + path, wait_until="networkidle", timeout=30000)
            found["status"] = res.status if res else None
            page.wait_for_timeout(400)
            found.update(page.evaluate(JS_FACTS))
            shots.append(shot(page, path, "desktop", 60))
            page.set_viewport_size({"width": 390, "height": 844})
            page.wait_for_timeout(300)
            found["phone_overflow"] = page.evaluate("() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth)")
            shots.append(shot(page, path, "phone", 60))
        except Exception as e:  # noqa: BLE001
            found["nav_error"] = str(e)[:400]
        page.close()
        for k in ("console", "errors", "failed", "bad"):
            found[k] = found[k][:8]
        out.append(found)
    browser.close()
with open(result_file, "w", encoding="utf-8") as f:
    json.dump({"pages": out, "screenshots": [s for s in shots if s]}, f)
print(f"checked {len(out)} page(s), {len([s for s in shots if s])} screenshot(s)")
"""


def _report(pages: list) -> tuple:
    """A readable report for the agent, and whether a problem was found."""
    lines, problem = [], False
    for p in pages:
        status = p.get("status")
        head = f"{p['path']} — " + (f"could not open: {p['nav_error']}" if p.get("nav_error") else f"HTTP {status}, title \"{p.get('title', '')}\"")
        lines.append(head)
        issues = []
        if p.get("nav_error") or (status or 0) >= 400:
            issues.append("the page did not load")
        for key, label in (("errors", "JavaScript errors"), ("console", "Console errors"), ("bad", "Responses with errors"), ("failed", "Failed requests")):
            if p.get(key):
                issues.append(f"{label}:\n    " + "\n    ".join(p[key]))
        if p.get("broken"):
            issues.append("Broken images: " + ", ".join(str(b) for b in p["broken"]))
        if p.get("phone_overflow"):
            issues.append(f"On a 390 px phone screen the page is {p['phone_overflow']} px too wide (sideways scrolling)")
        if issues:
            problem = True
            lines += [f"  PROBLEM: {i}" for i in issues]
        notes = []
        if p.get("noAlt"):
            notes.append(f"{p['noAlt']} image(s) without alt text")
        if p.get("unlabelled"):
            notes.append(f"{p['unlabelled']} input(s) without a label")
        if notes:
            lines.append("  Note: " + "; ".join(notes))
        if not p.get("nav_error"):
            lines.append(f"  Elements: {p.get('links', 0)} links, {p.get('buttons', 0)} buttons, {p.get('inputs', 0)} inputs, {p.get('images', 0)} images")
            if p.get("headings"):
                lines.append("  Headings: " + " | ".join(p["headings"]))
            text = (p.get("text") or "").strip()
            lines.append("  Visible text: " + (text[:700].replace("\n", " / ") if text else "(none: the page is blank)"))
            if not text:
                problem = True
        lines.append("")
    verdict = "Problems found (see PROBLEM lines)." if problem else "No problems found."
    return "\n".join(lines) + verdict, problem


def _wait_port(port: int, proc, seconds: int) -> bool:
    end = time.time() + seconds
    while time.time() < end:
        if proc is not None and proc.poll() is not None:
            return False
        with socket.socket() as sock:
            sock.settimeout(1)
            if sock.connect_ex(("127.0.0.1", port)) == 0:
                return True
        time.sleep(0.5)
    return False


def browser_check(inp: dict, repo: str, work: str, deadline: float) -> dict:
    port = int(inp.get("port") or 4173)
    if not 1024 < port < 65536:
        return {"error": "port must be between 1025 and 65535"}
    paths = [p if str(p).startswith("/") else f"/{p}" for p in (inp.get("paths") or ["/"])][:5]
    left = lambda: max(10, int(deadline - time.time()))  # noqa: E731
    setup_out = ""
    setup = str(inp.get("setup") or "").strip()
    if setup:
        r = _run(["bash", "-c", setup], repo, left())
        setup_out = r["output"]
        if r["exit_code"] != 0:
            return {**r, "output": f"The setup command failed (exit {r['exit_code']}), so no page was opened.\n--- setup output ---\n{r['output']}"}
    user = pwd.getpwnam(USER)
    log = open(f"{work}/server.log", "wb")
    serve = str(inp.get("serve") or "").strip()
    if serve:
        args = ["bash", "-c", serve]
    else:
        static = _safe_join(repo, inp["static_dir"]) if inp.get("static_dir") not in (None, "", ".") else repo
        args = ["python3", "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", static]
    server = subprocess.Popen(args, cwd=repo, env=_env({"PORT": str(port), "HOST": "127.0.0.1"}), user=user.pw_uid,
                              group=user.pw_gid, extra_groups=[], stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    try:
        if not _wait_port(port, server, min(90, left())):
            log.flush()
            server_out = _clip(open(f"{work}/server.log", encoding="utf-8", errors="replace").read())
            return {"exit_code": 1, "timed_out": False, "duration_ms": 0,
                    "output": f"The site did not start listening on 127.0.0.1:{port}.\n--- server output ---\n{server_out}"}
        with open(f"{work}/check.py", "w", encoding="utf-8") as f:
            f.write(CHECK_SCRIPT)
        shutil.chown(f"{work}/check.py", USER, USER)
        result_file = f"{work}/result.json"
        r = _run(["python3", "-I", f"{work}/check.py", str(port), json.dumps(paths), result_file], work, left())
        try:
            with open(result_file, encoding="utf-8") as f:
                data = json.load(f)
            pages, screenshots = data["pages"], data.get("screenshots", [])
        except (OSError, ValueError, KeyError):
            return {**r, "output": f"The browser check could not run.\n{r['output']}"}
        text, problem = _report(pages)
        return {"exit_code": 1 if problem else 0, "timed_out": False, "duration_ms": r["duration_ms"], "output": _clip(text),
                "pages": pages, "screenshots": screenshots}
    finally:
        os.killpg(server.pid, signal.SIGKILL) if server.poll() is None else None
        log.close()


def run_job(inp: dict) -> dict:
    mode = inp.get("mode", "repo")
    timeout = max(10, min(int(inp.get("timeout_seconds") or 120), 300))
    work = tempfile.mkdtemp(prefix="job-")
    try:
        setup = []
        toolchains = [t for t in (inp.get("toolchains") or []) if t in ("node", "go")]
        if mode == "browser":
            toolchains.append("browser")
        if toolchains:
            setup.append(_install(toolchains))
        if mode == "python":
            code = str(inp.get("code") or "")
            if not code.strip():
                return {"error": "No code to run."}
            with open(f"{work}/main.py", "w", encoding="utf-8") as f:
                f.write(code)
            shutil.chown(work, USER, USER)
            shutil.chown(f"{work}/main.py", USER, USER)
            return {**_run(["python3", "-I", "main.py"], work, timeout), "setup": ", ".join(s for s in setup if s)}

        command = str(inp.get("command") or "").strip()
        if mode != "browser" and not command:
            return {"error": "No command to run."}
        repo = f"{work}/repo"
        os.makedirs(repo)
        if inp.get("repo_url"):
            _download(inp["repo_url"], f"{work}/repo.tar.gz")
            _extract_repo(f"{work}/repo.tar.gz", repo)
            os.remove(f"{work}/repo.tar.gz")
        files = inp.get("files") or {}
        if sum(len(v or "") for v in files.values()) > MAX_FILES_BYTES:
            return {"error": "Staged changes are too large for the sandbox."}
        for rel, content in files.items():
            path = _safe_join(repo, rel)
            if content is None:
                if os.path.isfile(path):
                    os.remove(path)
            else:
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "w", encoding="utf-8") as f:
                    f.write(content)
        subprocess.run(["chown", "-R", f"{USER}:{USER}", work], check=True)
        if mode == "browser":
            started = time.time()
            result = browser_check(inp, repo, work, started + timeout)
            return {**result, "setup": ", ".join(s for s in setup if s)}
        # Not a login shell: /etc/profile would reset PATH and hide the installed toolchains.
        return {**_run(["bash", "-c", command], repo, timeout), "setup": ", ".join(s for s in setup if s)}
    except Exception as err:  # noqa: BLE001 - reported back to the agent as a tool error
        return {"error": f"{type(err).__name__}: {err}"}
    finally:
        shutil.rmtree(work, ignore_errors=True)


def handler(job):
    # Restart the worker after every job: one job can never affect the next.
    # (runpod >= 1.7 removes "refresh_worker" from the output; an "error" key marks the job failed.)
    return {**run_job(job.get("input") or {}), "refresh_worker": True}


if __name__ == "__main__":
    runpod.serverless.start({"handler": handler, "refresh_worker": True})
