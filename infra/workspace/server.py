"""ARO persistent workspace (phase C): one always-on machine that keeps each
coding-agent session's repository checked out between commands, so commands
start instantly and installs (node_modules, .venv, build caches) survive.

    POST /run   Authorization: Bearer $WORKSPACE_TOKEN
      { "session": "<uuid>", "repo_url": "<short-lived tarball URL>", "ref_key": "<branch>@<sha>",
        "files": {path: content | null}, "command": "...", "toolchains": ["node","go"],
        "timeout_seconds": 10..300 }
      -> { "exit_code", "timed_out", "output", "duration_ms", "setup" }
    GET  /health -> {"ok": true, "sessions": n}

Isolation: every session runs as its own unprivileged Linux user with a 700
home, an empty environment (no tokens) and a time limit. The repository is
re-synced only when ref_key changes; files the agent staged are layered on top
and files staged earlier but not now are restored. Sessions idle for 3 hours
are deleted. Standard library only.
"""

import hashlib
import hmac
import json
import os
import pwd
import re
import shutil
import signal
import subprocess
import tarfile
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.environ.get("WORKSPACE_ROOT", "/work")
TOKEN = os.environ.get("WORKSPACE_TOKEN", "")
IDLE_SECONDS = 3 * 3600
MAX_OUTPUT = 20_000
MAX_BODY = 12 * 1024 * 1024
NODE_URL = "https://nodejs.org/dist/v22.11.0/node-v22.11.0-linux-x64.tar.xz"
GO_URL = "https://go.dev/dl/go1.23.3.linux-amd64.tar.gz"
UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
_locks: dict = {}
_locks_guard = threading.Lock()
_install_lock = threading.Lock()


def _clip(text: str) -> str:
    if len(text) <= MAX_OUTPUT:
        return text
    half = MAX_OUTPUT // 2
    return text[:half] + f"\n… ({len(text) - MAX_OUTPUT} characters cut) …\n" + text[-half:]


def safe_join(root: str, rel: str) -> str:
    rel = rel.replace("\\", "/")
    while rel.startswith("./"):
        rel = rel[2:]
    parts = rel.split("/")
    if not rel or rel.startswith("/") or any(p in ("", ".", "..") for p in parts) or parts[0] == ".git":
        raise ValueError(f"unsafe path: {rel}")
    path = os.path.realpath(os.path.join(root, rel))
    if not path.startswith(os.path.realpath(root) + os.sep):
        raise ValueError(f"unsafe path: {rel}")
    return path


def _session_lock(session: str) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(session, threading.Lock())


def user_for(session: str) -> str:
    """One Linux user per session (created on first use)."""
    name = "ws_" + hashlib.sha256(session.encode()).hexdigest()[:10]
    home = os.path.join(ROOT, session)
    try:
        pwd.getpwnam(name)
    except KeyError:
        os.makedirs(home, exist_ok=True)
        subprocess.run(["useradd", "-M", "-d", home, "-s", "/bin/bash", name], check=True)
    shutil.chown(home, name, name)
    os.chmod(home, 0o700)
    return name


def _download(url: str, dest: str, limit: int = 500 * 1024 * 1024) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "aro-workspace"})
    with urllib.request.urlopen(req, timeout=120) as res, open(dest, "wb") as out:
        total = 0
        while chunk := res.read(1 << 20):
            total += len(chunk)
            if total > limit:
                raise ValueError("download too large")
            out.write(chunk)


def _tar_members(tar: tarfile.TarFile):
    """Regular files and folders, without GitHub's top "<owner>-<repo>-<sha>/" folder or links."""
    for m in tar.getmembers():
        parts = m.name.split("/", 1)
        if len(parts) < 2 or not parts[1] or not (m.isfile() or m.isdir()):
            continue
        yield m, parts[1]


def sync_repo(home: str, user: str, repo_url: str, ref_key: str, files: dict) -> None:
    """Brings <home>/repo to ref_key plus the staged files, keeping untracked files (installs, caches)."""
    repo = os.path.join(home, "repo")
    archive = os.path.join(home, ".aro_repo.tar.gz")
    meta_path = os.path.join(home, ".aro_meta.json")
    meta = json.load(open(meta_path)) if os.path.exists(meta_path) else {}
    os.makedirs(repo, exist_ok=True)
    if meta.get("ref_key") != ref_key or not os.path.exists(archive):
        if not repo_url:
            raise ValueError("repo_url is required to sync the repository")
        _download(repo_url, archive)
    # Tracked files: extract the archive over the repo, then delete files that left the branch.
    tracked = []
    with tarfile.open(archive, "r:*") as tar:
        for m, rel in _tar_members(tar):
            safe_join(repo, rel)
            m.name = rel
            if m.isfile():
                tracked.append(rel)
            tar.extract(m, repo, filter="data")
    for rel in set(meta.get("tracked", [])) - set(tracked):
        path = safe_join(repo, rel)
        if os.path.isfile(path):
            os.remove(path)
    # Staged edits on top (files staged before but not now were restored by the extract above).
    for rel, content in (files or {}).items():
        path = safe_join(repo, rel)
        if content is None:
            if os.path.isfile(path):
                os.remove(path)
        else:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8") as f:
                f.write(content)
    staged_new = [r for r, c in (files or {}).items() if c is not None and r not in tracked]
    for rel in set(meta.get("staged_new", [])) - set(staged_new):
        path = safe_join(repo, rel)
        if os.path.isfile(path):
            os.remove(path)
    json.dump({"ref_key": ref_key, "tracked": tracked, "staged_new": staged_new, "used": time.time()}, open(meta_path, "w"))
    subprocess.run(["chown", "-R", f"{user}:{user}", home], check=True)


def install(toolchains: list) -> str:
    notes = []
    with _install_lock:
        if "node" in toolchains and not os.path.exists("/opt/node/bin/node"):
            _download(NODE_URL, "/tmp/node.tar.xz")
            os.makedirs("/opt/node", exist_ok=True)
            subprocess.run(["tar", "-xJf", "/tmp/node.tar.xz", "-C", "/opt/node", "--strip-components=1"], check=True)
            notes.append("node 22")
        if "go" in toolchains and not os.path.exists("/opt/go/bin/go"):
            _download(GO_URL, "/tmp/go.tar.gz")
            subprocess.run(["tar", "-xzf", "/tmp/go.tar.gz", "-C", "/opt"], check=True)
            notes.append("go 1.23")
    return ", ".join(notes)


def run_command(home: str, user: str, command: str, timeout: int) -> dict:
    info = pwd.getpwnam(user)
    env = {
        "PATH": f"/opt/node/bin:/opt/go/bin:{home}/.local/bin:/usr/local/bin:/usr/bin:/bin",
        "HOME": home, "LANG": "C.UTF-8", "CI": "1", "GOPATH": f"{home}/go",
        "PIP_DISABLE_PIP_VERSION_CHECK": "1", "PYTHONDONTWRITEBYTECODE": "1", "NPM_CONFIG_UPDATE_NOTIFIER": "false",
    }
    started = time.time()
    proc = subprocess.Popen(
        ["bash", "-c", command], cwd=os.path.join(home, "repo"), env=env, user=info.pw_uid, group=info.pw_gid,
        extra_groups=[], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True,
    )
    timed_out = False
    try:
        out, _ = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        os.killpg(proc.pid, signal.SIGKILL)
        out, _ = proc.communicate()
    return {
        "exit_code": 124 if timed_out else proc.returncode,
        "timed_out": timed_out,
        "output": _clip(out.decode("utf-8", "replace")),
        "duration_ms": int((time.time() - started) * 1000),
    }


def handle_run(body: dict) -> dict:
    session = str(body.get("session") or "")
    if not UUID.match(session):
        raise ValueError("invalid session")
    command = str(body.get("command") or "").strip()
    if not command:
        raise ValueError("no command")
    timeout = max(10, min(int(body.get("timeout_seconds") or 120), 300))
    with _session_lock(session):
        home = os.path.join(ROOT, session)
        user = user_for(session)
        setup = install([t for t in (body.get("toolchains") or []) if t in ("node", "go")])
        sync_repo(home, user, str(body.get("repo_url") or ""), str(body.get("ref_key") or ""), body.get("files") or {})
        return {**run_command(home, user, command, timeout), "setup": setup}


def cleanup_idle(now: float = None) -> int:
    """Deletes sessions unused for IDLE_SECONDS (directory and Linux user)."""
    now = now or time.time()
    removed = 0
    if not os.path.isdir(ROOT):
        return 0
    for session in os.listdir(ROOT):
        meta = os.path.join(ROOT, session, ".aro_meta.json")
        try:
            used = json.load(open(meta)).get("used", 0) if os.path.exists(meta) else os.path.getmtime(os.path.join(ROOT, session))
        except Exception:
            used = 0
        if now - used > IDLE_SECONDS and UUID.match(session):
            with _session_lock(session):
                subprocess.run(["userdel", "ws_" + hashlib.sha256(session.encode()).hexdigest()[:10]], check=False)
                shutil.rmtree(os.path.join(ROOT, session), ignore_errors=True)
            removed += 1
    return removed


class Handler(BaseHTTPRequestHandler):
    def _send(self, status: int, payload: dict) -> None:
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _authorized(self) -> bool:
        given = self.headers.get("authorization", "").removeprefix("Bearer ").strip()
        return bool(TOKEN) and hmac.compare_digest(given, TOKEN)

    def do_GET(self):
        if self.path == "/health":
            count = len([s for s in os.listdir(ROOT) if UUID.match(s)]) if os.path.isdir(ROOT) else 0
            return self._send(200, {"ok": True, "sessions": count})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        if not self._authorized():
            return self._send(401, {"error": "unauthorized"})
        if self.path != "/run":
            return self._send(404, {"error": "not found"})
        length = int(self.headers.get("content-length") or 0)
        if length > MAX_BODY:
            return self._send(413, {"error": "request too large"})
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
            self._send(200, handle_run(body))
        except ValueError as err:
            self._send(400, {"error": str(err)})
        except Exception as err:  # noqa: BLE001 - reported to the agent
            self._send(500, {"error": f"{type(err).__name__}: {err}"})

    def log_message(self, fmt, *args):  # quieter logs: no request bodies
        pass


def main() -> None:
    if not TOKEN:
        raise SystemExit("WORKSPACE_TOKEN is not set")
    os.makedirs(ROOT, exist_ok=True)
    os.chmod(ROOT, 0o711)

    def janitor():
        while True:
            time.sleep(600)
            cleanup_idle()

    threading.Thread(target=janitor, daemon=True).start()
    ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("PORT", "8000"))), Handler).serve_forever()


if __name__ == "__main__":
    main()
