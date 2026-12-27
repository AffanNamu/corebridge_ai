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
  toolchains:      ["node", "go", "flutter"] to install before running (the catalogue's default versions)
  provision:       catalogue entries (docs/ARO_ENVIRONMENTS.md 2.2, sent by the Edge Function from
                   supabase/functions/_shared/tooling/catalog.json) to install before running, each downloaded from the
                   vendor's host, checked against its SHA-256 (a mismatch is refused), unpacked under /opt/aro-tools,
                   verified as the unprivileged user and put first on PATH; the result's `installs` records each one
  package_policy:  {"scripts": false} (modes "repo" and "browser"): npm, pnpm and Yarn 1 installs get --ignore-scripts
                   from small wrappers first on PATH (npm test / npm run are unchanged), Yarn 2+ gets
                   YARN_ENABLE_SCRIPTS=false, pip prefers wheels, uv picks PyTorch's CPU build without a GPU;
                   {"scripts": true} keeps only the last two (the user approved scripts); absent: as before
  timeout_seconds: 10..300
  keep_changes:    true, or a list of paths, folders or globs (mode "repo"): after the command, the text files it
                   created, changed or deleted come back as `kept` {changes, skipped, outside, outside_count, note}
                   so ARO can stage them (formatters, code generators, scripted edits)

In mode "repo" the repository is a real git checkout with two commits: "Working branch" (the snapshot) and "ARO's
staged changes" on top, so `git diff HEAD~1` shows ARO's staged edits, `git diff` / `git status` show what the command
changed, and `git apply --check` works. Git runs as the unprivileged user; if setting it up fails the command still runs
(the result's `setup` says so).

Browser checks (mode "browser"): the repository is set up with `setup` (e.g. "npm ci && npm run build"),
served on 127.0.0.1 by `serve` (a command that listens on `port`) or as static files from `static_dir`,
and each of `paths` (up to 5) is opened in headless Chromium (Playwright) at desktop and phone width.
The result reports HTTP status, page errors, console errors, failed requests, broken images, sideways
overflow on phones, headings and visible text; exit code 1 when a problem was found. DESIGN lines name what a
person would notice (weak contrast, tiny text, small buttons, cut words, a template look); they are advice, not a failure.

Videos (mode "video", ARO Video 1.0): `html` is a HyperFrames composition made by ARO's composer (never user
code); it is rendered to MP4 with HyperFrames (Apache-2.0; headless Chromium + ffmpeg, telemetry off) as the
unprivileged user, then PUT to `upload_url` (a one-time Supabase signed upload link) and, when given, a poster
JPEG to `poster_upload_url`. Returns the file's size, length and frame size. Before the render every scene is
measured in Chromium at its settled moment, and text that leaves the frame or overlaps is fixed (up to three passes;
`video.frames` reports it). With `sound` {music, cues, captions, seed} (ARO Sound) the video gets a music bed and sound
effects made by code, the voice-over is spoken first so `captions` can follow it word by word, the music is ducked
under the voice and the mix is mastered to -14 LUFS.

3D (mode "blender", ARO Code's Cloud Blender): `code` is a Blender Python (bpy) script written by ARO Code's agent. It
runs in headless Blender 4.2 LTS (GPL; a separate program, baked into the image) on an empty scene, as the unprivileged
user. Every object it made is exported as one GLB and PUT to `upload_url`; a Cycles (CPU) preview render goes to
`poster_upload_url` as PNG, plus (when `views_upload_url` is given) a 2x2 PNG sheet of the front, right, back and
left. `formats` (fbx, obj, stl) with `format_upload_urls` adds those files (FBX for Unity/Unreal, OBJ zipped with its
materials, STL in millimetres). With `source_url` (a GLB) and no code it converts that model instead. Returns the
object, vertex and face counts, the model's size and the size of each file.

Voice (ARO Voice): mode "speech" speaks `text` (up to 6000 characters) with a Kokoro-82M `voice` (`speed` 0.7..1.3),
adds ARO's AudioSeal watermark, encodes AAC (.m4a), checks the mark is readable in the finished file and PUTs it to
`upload_url`. Mode "detect_voice" reports whether ARO's mark is in the file at `source_url`. Modes "video" and
"join_video" take `voiceover` {text, voice, speed}: the speech is fitted to the video's length and added as its sound.
The voice models run in this (root) process on text ARO wrote or the user typed; no user code runs.

Clips (ARO Clips): mode "clips_scan" reads one window (`start`, `seconds` up to 300) of the user's video at
`source_url`: the words with their times (faster-whisper running Whisper small, MIT), sentences, shot changes, faces
(OpenCV YuNet, MIT) and loudness. Mode "clips_cut" makes one 1080x1920 short of `start`..`end` (up to 90 s): each shot
cropped around its faces or shown whole on a blurred copy, word-by-word captions, sound at -14 LUFS, PUT to `upload_url`
with a poster. The video is read by FFmpeg straight from its link and analysed as the unprivileged user.

Inspection (mode "inspect"): returns `environment` {os, arch, cpus, memory_mb, disk_free_mb, gpu, tools}: what this
machine is and which tool versions it has (each probed as the unprivileged user, after any `provision`). No
repository, no command.

Isolation: the command runs as an unprivileged user with a minimal environment
(no RunPod or other credentials), in a fresh directory, with a time limit and
output cap; the worker is refreshed after every job.
"""

import hashlib
import json
import os
import pwd
import re
import socket
import stat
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
FLUTTER_VERSION = "3.50.1"
FLUTTER_URL = f"https://storage.googleapis.com/flutter_infra_release/releases/stable/linux/flutter_linux_{FLUTTER_VERSION}-stable.tar.xz"
FLUTTER_SHA256 = "4ad17fc8462fbcef2ba19ff4a78c0a16b7147fde1add8578e267ea62cdb92678"
PLAYWRIGHT_VERSION = "1.49.1"
BROWSERS = "/opt/pw-browsers"
HYPERFRAMES_VERSION = "0.9.64"
HYPERFRAMES_DIR = "/opt/hyperframes"
MAX_HTML_BYTES = 400_000
FONTS_DIR = "/opt/aro-fonts"  # baked into the sandbox image (infra/sandbox/image/fonts.py)
MAX_VIDEO_BYTES = 50 * 1024 * 1024
MAX_AUDIO_BYTES = 60 * 1024 * 1024    # a song laid under a video (join_video music_url)
BLENDER_VERSION = "4.2.23"
ASSETS_DIR = os.environ.get("ARO_ASSETS_DIR", "/opt/aro-assets")  # CC0 HDRIs and materials (image/fetch_assets.py)
BLENDER_DIR = "/opt/blender"  # baked into the sandbox image; downloaded (checksum-verified) on an older image
BLENDER_URL = f"https://download.blender.org/release/Blender4.2/blender-{BLENDER_VERSION}-linux-x64.tar.xz"
BLENDER_SHA256 = "bea0eb3146be13eae6225409a117b215184f41b7f79e799f97cb3abb8f6dc404"
MAX_SCRIPT_BYTES = 200_000
MAX_GLB_BYTES = 50 * 1024 * 1024
NO_TELEMETRY = {"HYPERFRAMES_NO_TELEMETRY": "1", "HYPERFRAMES_NO_UPDATE_CHECK": "1", "DO_NOT_TRACK": "1",
                "PUPPETEER_SKIP_DOWNLOAD": "1", "NPM_CONFIG_UPDATE_NOTIFIER": "false", "NPM_CONFIG_FUND": "false"}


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


# ── Managed tool catalogue (docs/ARO_ENVIRONMENTS.md 2.2) ──────────────────────────────────────────────────────────
# Entries come from supabase/functions/_shared/tooling/catalog.json (the Edge Function sends the ones a job needs, with
# "{version}" already filled in). BUILTIN_TOOLS are the catalogue's default versions of the four toolchains this handler
# installed before the catalogue existed; tests/test_tooling.py checks they match catalog.json.
TOOLS_ROOT = "/opt/aro-tools"
LEGACY_TOOL_PATHS = frozenset({"/opt/node", "/opt/go", "/opt/flutter", "/opt/blender"})
TOOL_HOSTS = frozenset({"nodejs.org", "go.dev", "dl.google.com", "storage.googleapis.com", "download.blender.org",
                        "files.pythonhosted.org", "cmake.org", "github.com"})
MAX_PROVISION = 4
MAX_TOOL_BYTES = 2 * 1024 * 1024 * 1024
TOOL_VERIFY_SECONDS = 60
_TOOL_ID = re.compile(r"^[a-z][a-z0-9-]{0,31}$")
_TOOL_VERSION = re.compile(r"^[0-9A-Za-z][0-9A-Za-z.+_-]{0,39}$")
_SHA256 = re.compile(r"^[0-9a-f]{64}$")
BUILTIN_TOOLS = {
    "node": {"id": "node", "name": "Node.js", "version": "22.11.0", "path": "/opt/node", "kind": "tar", "strip": 1,
             "url": NODE_URL, "sha256": "83bf07dd343002a26211cf1fcd46a9d9534219aad42ee02847816940bf610a72",
             "size": 29235364, "bin": ["bin"], "env": {}, "verify": {"args": ["node", "--version"], "expect": "v22.11.0"}},
    "go": {"id": "go", "name": "Go", "version": "1.23.3", "path": "/opt/go", "kind": "tar", "strip": 1,
           "url": GO_URL, "sha256": "a0afb9744c00648bafb1b90b4aba5bdb86f424f02f9275399ce0c20b93a2c3a8",
           "size": 73629129, "bin": ["bin"], "env": {}, "verify": {"args": ["go", "version"], "expect": "go1.23.3"}},
    "flutter": {"id": "flutter", "name": "Flutter (with Dart)", "version": FLUTTER_VERSION, "path": "/opt/flutter",
                "kind": "tar", "strip": 1, "owner": "sandbox", "url": FLUTTER_URL, "sha256": FLUTTER_SHA256,
                "size": 1518418752, "bin": ["bin"], "env": {},
                "verify": {"args": ["cat", "{root}/version"], "expect": FLUTTER_VERSION}},
    "blender": {"id": "blender", "name": "Blender", "version": BLENDER_VERSION, "path": BLENDER_DIR, "kind": "tar",
                "strip": 1, "url": BLENDER_URL, "sha256": BLENDER_SHA256, "size": 350707672, "bin": [""], "env": {},
                "verify": {"args": ["{root}/blender", "--version"], "expect": f"Blender {BLENDER_VERSION}"}},
}
# What this job installed (reset by run_job) and the PATH entries and variables provisioned tools add to commands.
_JOB_INSTALLS: list = []
_TOOL_PATHS: list = []
_TOOL_ENV: dict = {}


# Install scripts off (docs/ARO_ENVIRONMENTS.md 2.5): small wrappers named npm, pnpm and yarn, first on PATH, add
# --ignore-scripts to install commands only, so `npm test` and `npm run` behave as before; after a plain `npm ci` or
# `npm install`, the project's own preinstall/install/postinstall/prepare still run (dependencies' scripts don't). They find the real program
# on PATH (skipping their own folder) and run it. A command that calls the program by its full path skips them: this
# is a default the tools follow, not a wall (the sandbox is the wall).
PACKAGE_SHIM_INSTALL = {
    "npm": "install|i|in|ins|inst|insta|instal|isnt|isnta|isntal|isntall|add|ci|clean-install|ic|install-clean|"
           "isntall-clean|install-test|it|install-ci-test|cit|update|up|upgrade|udpate|rebuild|rb",
    "pnpm": "install|i|add|update|up|upgrade|rebuild|rb",
    "yarn": "install|add|upgrade|up",
}
PACKAGE_SHIM_PLACE_OPTS = "--prefix|-C|--dir|--cwd|-w|--workspace|--filter|-F"
PACKAGE_SHIM_VALUE_OPTS = "--registry|--cache|--userconfig|--omit|--include|--tag"
_SHIM = """#!/bin/sh
# ARO: install scripts are off in this job; the user can allow them for one command.
real=""
_ifs=$IFS; IFS=:
for d in $PATH; do
  [ "$d" = "{shims}" ] && continue
  if [ -x "$d/{name}" ] && [ ! -d "$d/{name}" ]; then real="$d/{name}"; break; fi
done
IFS=$_ifs
if [ -z "$real" ]; then echo "{name}: command not found" >&2; exit 127; fi
sub=""; skip=""; more=""; moved=""
for a in "$@"; do
  if [ -n "$skip" ]; then skip=""; continue; fi
  case "$a" in
    {place_opts}) skip=1; moved=1 ;;
    {value_opts}) skip=1 ;;
    --prefix=*|--dir=*|--cwd=*|--workspace=*|--filter=*) moved=1 ;;
    -*) ;;
    *) if [ -z "$sub" ]; then sub="$a"; else more=1; fi ;;
  esac
done
{bare}
case "$sub" in
  {install})
    {root_scripts}
    exec "$real" "$@" --ignore-scripts ;;
esac
exec "$real" "$@"
"""
# npm only: after installing exactly what the project declares (no package names, no other folder), the project's own
# install scripts run as usual (postinstall: prisma generate, prepare: a build); only its dependencies' scripts stay off.
_NPM_ROOT_SCRIPTS = """if [ -z "$more" ] && [ -z "$moved" ] && [ -f package.json ]; then
      "$real" "$@" --ignore-scripts || exit $?
      for s in preinstall install postinstall prepare; do "$real" run "$s" --if-present --ignore-scripts || exit $?; done
      exit 0
    fi"""


def package_shims(folder: str) -> list:
    """Writes the npm, pnpm and yarn wrappers into `folder` (root-owned, read and run by anyone); returns their names."""
    os.makedirs(folder, exist_ok=True)
    os.chmod(folder, 0o755)
    for name, install in PACKAGE_SHIM_INSTALL.items():
        # Plain `yarn` is an install. Yarn 2+ has no --ignore-scripts (YARN_ENABLE_SCRIPTS=false covers it), so only
        # Yarn 1 gets the flag.
        bare = ('if [ -z "$sub" ]; then sub=install; fi\n'
                'case "$("$real" --version 2>/dev/null)" in 1.*) ;; *) exec "$real" "$@" ;; esac') if name == "yarn" else ""
        path = os.path.join(folder, name)
        with open(path, "w", encoding="utf-8") as f:
            f.write(_SHIM.replace("{shims}", folder).replace("{name}", name).replace("{install}", install)
                    .replace("{place_opts}", PACKAGE_SHIM_PLACE_OPTS).replace("{value_opts}", PACKAGE_SHIM_VALUE_OPTS).replace("{bare}", bare)
                    .replace("{root_scripts}", _NPM_ROOT_SCRIPTS if name == "npm" else ":"))
        os.chmod(path, 0o755)
    return sorted(PACKAGE_SHIM_INSTALL)


def apply_package_policy(policy, folder: str) -> str:
    """Mode repo and browser: `package_policy` {scripts: false} puts the wrappers first on PATH and sets the variables
    that keep installs from running code (Yarn 2+, pip prefers wheels, PyTorch's CPU build without a GPU). Returns a
    note for the result's setup line ("" when the policy is absent or allows scripts)."""
    if not isinstance(policy, dict):
        return ""
    if _gpu() is None:
        _TOOL_ENV["UV_TORCH_BACKEND"] = "cpu"
    _TOOL_ENV["PIP_PREFER_BINARY"] = "1"
    if policy.get("scripts") is not False:
        return "install scripts allowed"
    package_shims(folder)
    if folder not in _TOOL_PATHS:
        _TOOL_PATHS.insert(0, folder)
    _TOOL_ENV["YARN_ENABLE_SCRIPTS"] = "false"
    return "install scripts off"


def tool_root(entry: dict) -> str:
    return entry.get("path") or f"{TOOLS_ROOT}/{entry['id']}/{entry['version']}"


def check_tool_entry(entry) -> dict:
    """The entry is well formed and points at an allowed vendor host and install folder; raises ValueError if not."""
    if not isinstance(entry, dict):
        raise ValueError("a tool entry must be an object")
    tid, ver = entry.get("id"), entry.get("version")
    if not isinstance(tid, str) or not _TOOL_ID.match(tid) or not isinstance(ver, str) or not _TOOL_VERSION.match(ver):
        raise ValueError("a tool entry needs a valid id and version")
    url = entry.get("url")
    if not isinstance(url, str) or not url.startswith("https://"):
        raise ValueError(f"{tid} {ver}: the download must be https")
    host = url[len("https://"):].split("/", 1)[0].lower()
    if host not in TOOL_HOSTS:
        raise ValueError(f"{tid} {ver}: {host} is not one of the catalogue's vendor hosts")
    if not isinstance(entry.get("sha256"), str) or not _SHA256.match(entry["sha256"]):
        raise ValueError(f"{tid} {ver}: no SHA-256 to check the download against")
    if entry.get("kind") not in ("tar", "wheel"):
        raise ValueError(f"{tid} {ver}: unknown install kind")
    size = entry.get("size")
    if not isinstance(size, int) or not 0 < size <= MAX_TOOL_BYTES:
        raise ValueError(f"{tid} {ver}: missing or too large a size")
    root = tool_root(entry)
    if root not in LEGACY_TOOL_PATHS and not (root.startswith(f"{TOOLS_ROOT}/") and ".." not in root.split("/")):
        raise ValueError(f"{tid} {ver}: can't install to {root}")
    bins = entry.get("bin") or []
    if not isinstance(bins, list) or any(not isinstance(b, str) or b.startswith("/") or ".." in b.split("/") for b in bins):
        raise ValueError(f"{tid} {ver}: bad bin folders")
    env = entry.get("env") or {}
    if not isinstance(env, dict) or any(not re.match(r"^[A-Z][A-Z0-9_]{0,40}$", str(k)) or k in ("PATH", "HOME", "LD_PRELOAD")
                                        for k in env):
        raise ValueError(f"{tid} {ver}: bad variables")
    verify = entry.get("verify") or {}
    if not isinstance(verify.get("args"), list) or not verify["args"] or not isinstance(verify.get("expect"), str):
        raise ValueError(f"{tid} {ver}: no check command")
    return entry


def _sha256_of(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()


def _unpack_tool(entry: dict, archive: str, root: str) -> None:
    os.makedirs(root, exist_ok=True)
    if entry["kind"] == "tar":
        args = ["tar", "-xf", archive, "-C", root, "--no-same-owner"]
        if entry.get("strip"):
            args.append(f"--strip-components={int(entry['strip'])}")
        subprocess.run(args, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        return
    # A wheel (a zip): only its scripts (the program itself) go to <root>/bin.
    import zipfile
    os.makedirs(f"{root}/bin", exist_ok=True)
    found = 0
    with zipfile.ZipFile(archive) as z:
        for info in z.infolist():
            parts = info.filename.split("/")
            if len(parts) == 3 and parts[0].endswith(".data") and parts[1] == "scripts" and parts[2] and not info.is_dir():
                if not re.match(r"^[A-Za-z0-9._-]+$", parts[2]):
                    continue
                with z.open(info) as src, open(f"{root}/bin/{parts[2]}", "wb") as out:
                    shutil.copyfileobj(src, out)
                os.chmod(f"{root}/bin/{parts[2]}", 0o755)
                found += 1
    if not found:
        raise ValueError("the wheel has no program in it")


def _tool_path(entry: dict, root: str) -> list:
    return [f"{root}/{b}".rstrip("/") for b in (entry.get("bin") or [])]


def verify_tool(entry: dict, root: str) -> tuple:
    """Runs the entry's check as the unprivileged user with the tool first on PATH: (passed, first line of output)."""
    args = [a.replace("{root}", root) for a in entry["verify"]["args"]]
    env = _env({k: str(v).replace("{root}", root) for k, v in (entry.get("env") or {}).items()})
    env["PATH"] = ":".join(_tool_path(entry, root) + [env["PATH"]])
    user = pwd.getpwnam(USER)
    try:
        out = subprocess.run(args, env=env, cwd="/tmp", user=user.pw_uid, group=user.pw_gid, extra_groups=[],
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=TOOL_VERIFY_SECONDS)
        text = out.stdout.decode("utf-8", "replace").strip()
        ok = out.returncode == 0 and entry["verify"]["expect"] in text
    except (OSError, subprocess.SubprocessError) as err:
        text, ok = f"{type(err).__name__}: {err}", False
    first = next((line for line in text.splitlines() if entry["verify"]["expect"] in line), text.splitlines()[0] if text else "")
    return ok, first[:200]


def provision_tool(entry: dict, put_on_path: bool = True) -> dict:
    """Installs one catalogue entry (or finds it already there), verifies it and records what happened."""
    started = time.time()
    record = {"id": str(entry.get("id", "?"))[:32], "version": str(entry.get("version", "?"))[:40]}
    tmp = None
    try:
        check_tool_entry(entry)
        root = tool_root(entry)
        record.update({"name": str(entry.get("name") or entry["id"])[:80], "source": entry["url"], "sha256": entry["sha256"],
                       "path": root, "signature": False})
        marker = f"{root}/.aro-tool"
        present = False
        if os.path.isfile(marker):
            with open(marker, encoding="utf-8") as f:
                present = f.read().strip() == entry["sha256"]
        elif root in LEGACY_TOOL_PATHS and os.path.isdir(root):
            present = verify_tool(entry, root)[0]  # baked into the image (checked when the image was built)
        if present:
            record["status"] = "present"
        else:
            shutil.rmtree(root, ignore_errors=True)
            tmp = tempfile.mkdtemp(prefix="tool-")
            archive = f"{tmp}/download"
            _download(entry["url"], archive, limit=int(entry["size"] * 1.05) + (1 << 20))
            got = _sha256_of(archive)
            record["bytes"] = os.path.getsize(archive)
            if got != entry["sha256"]:
                raise ValueError(f"the download did not match its SHA-256 (expected {entry['sha256'][:16]}…, got {got[:16]}…); "
                                 "nothing was installed")
            _unpack_tool(entry, archive, root)
            if entry.get("owner") == "sandbox":
                subprocess.run(["chown", "-R", f"{USER}:{USER}", root], check=True)
            else:
                subprocess.run(["chmod", "-R", "a+rX", root], check=True)
            with open(marker, "w", encoding="utf-8") as f:
                f.write(entry["sha256"])
            record["status"] = "installed"
        ok, line = verify_tool(entry, root)
        record["verified"] = ok
        record["check"] = line
        if not ok:
            record["status"] = "failed"
            record["error"] = f"installed, but its check didn't pass: {line or 'no output'}"
        elif put_on_path:
            for p in reversed(_tool_path(entry, root)):
                if p not in _TOOL_PATHS:
                    _TOOL_PATHS.insert(0, p)
            _TOOL_ENV.update({k: str(v).replace("{root}", root) for k, v in (entry.get("env") or {}).items()})
    except Exception as err:  # noqa: BLE001 - reported in the record; the job carries on
        record.update({"status": "failed", "verified": False, "error": f"{err}"[:300]})
    finally:
        if tmp:
            shutil.rmtree(tmp, ignore_errors=True)
    record["seconds"] = round(time.time() - started, 1)
    _JOB_INSTALLS.append(record)
    return record


def provision_tools(entries) -> str:
    """The job's `provision` list: each entry installed and checked; returns the setup note."""
    if not isinstance(entries, list):
        raise ValueError("provision must be a list of catalogue entries")
    notes = []
    for entry in entries[:MAX_PROVISION]:
        r = provision_tool(entry)
        word = {"present": "ready", "installed": "installed, checksum checked"}.get(r["status"], "FAILED")
        notes.append(f"{r['id']} {r['version']} ({word})")
    return ", ".join(notes)


def _install(toolchains: list) -> str:
    notes = []
    tmp = tempfile.mkdtemp()
    for name in ("node", "go", "flutter"):
        entry = BUILTIN_TOOLS[name]
        if name in toolchains and not os.path.exists(f"{entry['path']}/bin/{'flutter' if name == 'flutter' else name}"):
            r = provision_tool(entry, put_on_path=False)  # /opt/node, /opt/go and /opt/flutter are always on PATH
            if r["status"] == "failed":
                raise ValueError(f"{entry['name']} {entry['version']} couldn't be set up: {r.get('error')}")
            notes.append(f"{name} {entry['version']}")
    if "browser" in toolchains and not os.path.exists(f"{BROWSERS}/.ready"):
        pip = [sys.executable, "-m", "pip", "install", "-q", "--no-cache-dir", "--root-user-action=ignore", f"playwright=={PLAYWRIGHT_VERSION}"]
        subprocess.run(pip, check=True, stdout=subprocess.DEVNULL)
        env = {**os.environ, "PLAYWRIGHT_BROWSERS_PATH": BROWSERS}
        subprocess.run([sys.executable, "-m", "playwright", "install", "--with-deps", "--only-shell", "chromium"],
                       check=True, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["chmod", "-R", "a+rX", BROWSERS], check=True)
        open(f"{BROWSERS}/.ready", "w").close()
        notes.append("chromium")
    if "ffmpeg" in toolchains and not shutil.which("ffmpeg"):
        apt = {**os.environ, "DEBIAN_FRONTEND": "noninteractive"}
        subprocess.run(["apt-get", "update", "-qq"], check=True, env=apt, stdout=subprocess.DEVNULL)
        subprocess.run(["apt-get", "install", "-y", "-qq", "--no-install-recommends", "ffmpeg", "fonts-noto-core", "fonts-noto-color-emoji"],
                       check=True, env=apt, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        notes.append("ffmpeg")
    if "hyperframes" in toolchains and not os.path.exists(f"{HYPERFRAMES_DIR}/node_modules/.bin/hyperframes"):
        os.makedirs(HYPERFRAMES_DIR, exist_ok=True)
        npm_env = {**os.environ, **NO_TELEMETRY, "PATH": f"/opt/node/bin:{os.environ.get('PATH', '/usr/bin:/bin')}"}
        subprocess.run(["/opt/node/bin/npm", "install", "--prefix", HYPERFRAMES_DIR, "--no-audit", "--omit=dev", f"hyperframes@{HYPERFRAMES_VERSION}"],
                       check=True, env=npm_env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.run(["chmod", "-R", "a+rX", HYPERFRAMES_DIR], check=True)
        notes.append(f"hyperframes {HYPERFRAMES_VERSION}")
    if "clips" in toolchains:
        notes.append(_install_clips())
    if "blender" in toolchains and not os.path.exists(f"{BLENDER_DIR}/blender"):
        r = provision_tool(BUILTIN_TOOLS["blender"], put_on_path=False)
        if r["status"] == "failed":
            raise ValueError(f"Blender {BLENDER_VERSION} couldn't be set up: {r.get('error')}")
        notes.append(f"blender {BLENDER_VERSION}")
    shutil.rmtree(tmp, ignore_errors=True)
    return ", ".join(notes)


def _env(extra: dict = None) -> dict:
    user = pwd.getpwnam(USER)
    return {
        **_TOOL_ENV,
        "PATH": ":".join(_TOOL_PATHS + ["/opt/flutter/bin:/opt/node/bin:/opt/go/bin:/home/sandbox/.local/bin:/usr/local/bin:/usr/bin:/bin"]),
        "FLUTTER_SUPPRESS_ANALYTICS": "true",
        "PUB_CACHE": f"{user.pw_dir}/.pub-cache",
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



# ── Inspection (mode "inspect") ───────────────────────────────────────────────────────────────────────────────────
# Tools ARO knows how to ask for their version. Each runs as the unprivileged user with the job's PATH; a tool that
# isn't on PATH is reported as missing without running anything.
PROBES = (
    ("python", ["python3", "--version"]), ("pip", ["pip3", "--version"]), ("uv", ["uv", "--version"]),
    ("node", ["node", "--version"]), ("npm", ["npm", "--version"]), ("go", ["go", "version"]),
    ("flutter", ["cat", "/opt/flutter/version"]), ("java", ["java", "-version"]), ("rustc", ["rustc", "--version"]),
    ("cargo", ["cargo", "--version"]), ("cmake", ["cmake", "--version"]), ("gcc", ["gcc", "--version"]),
    ("make", ["make", "--version"]), ("git", ["git", "--version"]), ("docker", ["docker", "--version"]),
    ("ffmpeg", ["ffmpeg", "-version"]), ("blender", ["/opt/blender/blender", "--version"]),
)


def _first_line(text: str) -> str:
    return next((line.strip() for line in text.splitlines() if line.strip()), "")[:160]


def _probe_version(args: list, env: dict) -> str:
    exe = args[0] if args[0].startswith("/") else shutil.which(args[0], path=env["PATH"])
    if args[0] == "cat":
        exe = shutil.which("cat") if os.path.exists(args[1]) else None
    if not exe or not os.path.exists(exe):
        return None
    user = pwd.getpwnam(USER)
    try:
        out = subprocess.run([exe, *args[1:]], env=env, cwd="/tmp", user=user.pw_uid, group=user.pw_gid, extra_groups=[],
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=20)
        return _first_line(out.stdout.decode("utf-8", "replace")) or "(no version output)"
    except (OSError, subprocess.SubprocessError) as err:
        return f"(didn't answer: {type(err).__name__})"


def _os_release() -> str:
    try:
        with open("/etc/os-release", encoding="utf-8") as f:
            info = dict(line.rstrip("\n").split("=", 1) for line in f if "=" in line)
        return info.get("PRETTY_NAME", "").strip('"') or "Linux"
    except OSError:
        return "Linux"


def _read_first(paths: tuple) -> str:
    for path in paths:
        try:
            with open(path, encoding="utf-8") as f:
                return f.read().strip()
        except OSError:
            continue
    return ""


def _memory_mb() -> int:
    """The memory this container may use: its cgroup limit when it has one (RunPod workers do), else the machine's."""
    total = 0
    try:
        with open("/proc/meminfo", encoding="utf-8") as f:
            for line in f:
                if line.startswith("MemTotal:"):
                    total = int(line.split()[1]) // 1024
                    break
    except (OSError, ValueError):
        pass
    limit = _read_first(("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"))
    if limit.isdigit() and int(limit) > 0:
        mb = int(limit) // (1024 * 1024)
        if not total or mb < total:
            return mb
    return total


def _cpus() -> float:
    """The CPUs this container may use: its cgroup quota when it has one, else the CPUs it may be scheduled on."""
    try:
        count = len(os.sched_getaffinity(0))
    except (AttributeError, OSError):
        count = os.cpu_count() or 0
    quota = _read_first(("/sys/fs/cgroup/cpu.max",)).split()
    if len(quota) == 2 and quota[0].isdigit() and quota[1].isdigit() and int(quota[1]) > 0:
        return min(count, round(int(quota[0]) / int(quota[1]), 1)) if count else round(int(quota[0]) / int(quota[1]), 1)
    v1 = (_read_first(("/sys/fs/cgroup/cpu/cpu.cfs_quota_us",)), _read_first(("/sys/fs/cgroup/cpu/cpu.cfs_period_us",)))
    if v1[0].isdigit() and v1[1].isdigit() and int(v1[1]) > 0:
        return min(count, round(int(v1[0]) / int(v1[1]), 1)) if count else round(int(v1[0]) / int(v1[1]), 1)
    return count


def _gpu() -> dict:
    smi = shutil.which("nvidia-smi")
    if not smi:
        return None
    try:
        q = subprocess.run([smi, "--query-gpu=name,driver_version,memory.total", "--format=csv,noheader"],
                           stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20, check=True).stdout.decode()
        head = subprocess.run([smi], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20).stdout.decode()
    except (OSError, subprocess.SubprocessError):
        return {"error": "nvidia-smi didn't answer"}
    cuda = re.search(r"CUDA Version:\s*([0-9.]+)", head)
    gpus = [dict(zip(("name", "driver", "memory"), [p.strip() for p in line.split(",")])) for line in q.splitlines() if line.strip()]
    return {"count": len(gpus), "gpus": gpus[:8], "cuda": cuda.group(1) if cuda else None}


def inspect_environment() -> dict:
    env = _env()
    disk = shutil.disk_usage(tempfile.gettempdir())
    tools = {name: _probe_version(args, env) for name, args in PROBES}
    return {
        "os": _os_release(),
        "kernel": os.uname().release,
        "arch": os.uname().machine,
        "cpus": _cpus(),
        "memory_mb": _memory_mb(),
        "disk_free_mb": disk.free // (1024 * 1024),
        "gpu": _gpu(),
        "tools": {k: v for k, v in tools.items() if v},
        "missing": sorted(k for k, v in tools.items() if not v),
        "browser": os.path.exists(f"{BROWSERS}/.ready") or os.path.isdir(BROWSERS),
        "place": "sandbox",
    }


# ── Git checkout and kept changes (mode "repo") ────────────────────────────────────────────────────────────────────
# Folders never walked for kept changes: dependencies and caches a command makes as a side effect. Build output folders
# (OUTPUT_DIRS) are walked only when the repository already had files in them, i.e. they are source, not output.
KEEP_SKIP_DIRS = frozenset({
    ".git", "node_modules", ".dart_tool", "__pycache__", ".venv", "venv", ".tox", ".nox", ".mypy_cache", ".pytest_cache",
    ".ruff_cache", ".gradle", ".next", ".nuxt", ".svelte-kit", ".turbo", ".parcel-cache", ".cache", ".pub-cache", ".eggs",
})
OUTPUT_DIRS = frozenset({"build", "dist", "target", "coverage", "out"})
MAX_KEPT_FILES = 300
MAX_KEPT_FILE_BYTES = 1024 * 1024
MAX_KEPT_BYTES = 4 * 1024 * 1024      # all kept texts together (the job result has to carry them)
MAX_SNAPSHOT_FILES = 60_000
MAX_OUTSIDE_LISTED = 50
GIT_SECONDS = 60
GIT_IDENTITY = {"GIT_AUTHOR_NAME": "ARO", "GIT_AUTHOR_EMAIL": "aro@sandbox.invalid",
                "GIT_COMMITTER_NAME": "ARO", "GIT_COMMITTER_EMAIL": "aro@sandbox.invalid"}


def _as_user() -> dict:
    user = pwd.getpwnam(USER)
    return {"user": user.pw_uid, "group": user.pw_gid, "extra_groups": []}


def _git(args: list, repo: str, timeout: int = GIT_SECONDS) -> None:
    """Runs git in the checkout as the unprivileged user (never as root: the command can rewrite .git/config)."""
    env = {**_env(), "GIT_CONFIG_NOSYSTEM": "1", "GIT_TERMINAL_PROMPT": "0", **GIT_IDENTITY}
    subprocess.run(["git", "-c", "core.autocrlf=false", "-c", "gc.auto=0", "-c", "init.defaultBranch=aro", *args],
                   cwd=repo, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=timeout, check=True,
                   **_as_user())


def git_commit_all(repo: str, message: str, first: bool = False) -> None:
    if first:
        _git(["init", "-q"], repo)
        _git(["config", "user.name", "ARO"], repo)
        _git(["config", "user.email", GIT_IDENTITY["GIT_AUTHOR_EMAIL"]], repo)
    _git(["add", "-A", "-f"], repo)
    _git(["commit", "-q", "--no-verify", "--allow-empty", "--no-gpg-sign", "-m", message], repo)


def _glob_regex(pattern: str) -> str:
    """A path pattern as a regex: `**` any folders, `*` anything but '/', `?` one character but '/'. Same as aro-agent."""
    out, i = "", 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out, i = out + "(?:.*/)?", i + 3
        elif pattern.startswith("**", i):
            out, i = out + ".*", i + 2
        elif pattern[i] == "*":
            out, i = out + "[^/]*", i + 1
        elif pattern[i] == "?":
            out, i = out + "[^/]", i + 1
        else:
            out, i = out + re.escape(pattern[i]), i + 1
    return out


def kept_by(path: str, patterns) -> bool:
    """None keeps every path. Otherwise a path is kept when a pattern names it, a folder holding it, or a glob matching it."""
    if patterns is None:
        return True
    for raw in patterns:
        p = str(raw).strip().replace("\\", "/")
        while p.startswith("./"):
            p = p[2:]
        if not p:
            continue
        if any(c in p for c in "*?"):
            if re.fullmatch(_glob_regex(p), path):
                return True
        else:
            p = p.rstrip("/")
            if path == p or path.startswith(p + "/"):
                return True
    return False


def _source_output_dirs(files: dict) -> set:
    """Output-named folders (build/, dist/ …) that already held files: those are walked again after the command."""
    out = set()
    for path in files:
        parts = path.split("/")[:-1]
        for i, name in enumerate(parts):
            if name in OUTPUT_DIRS:
                out.add("/".join(parts[: i + 1]))
    return out


def snapshot_files(root: str, outputs=None) -> dict:
    """{path: ("file", size, sha256) | ("link", target)} outside KEEP_SKIP_DIRS, never following a symlink. `outputs`:
    the output-named folders to walk (None walks them all: before the command, everything there is the repository's)."""
    out = {}
    for dirpath, dirnames, filenames in os.walk(root):
        rel_dir = os.path.relpath(dirpath, root).replace(os.sep, "/")
        rel_dir = "" if rel_dir == "." else rel_dir + "/"
        walk = []
        for d in dirnames:
            if os.path.islink(os.path.join(dirpath, d)):
                filenames.append(d)  # recorded as a link, never followed
            elif d not in KEEP_SKIP_DIRS and (outputs is None or d not in OUTPUT_DIRS or rel_dir + d in outputs):
                walk.append(d)
        dirnames[:] = walk
        for name in filenames:
            full = os.path.join(dirpath, name)
            st = os.lstat(full)
            if stat.S_ISLNK(st.st_mode):
                out[rel_dir + name] = ("link", os.readlink(full))
            elif stat.S_ISREG(st.st_mode):
                out[rel_dir + name] = ("file", st.st_size, _sha256_file(full))
            if len(out) > MAX_SNAPSHOT_FILES:
                raise ValueError(f"more than {MAX_SNAPSHOT_FILES} files")
    return out


def _read_no_follow(path: str) -> bytes:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError("not a regular file")
        with os.fdopen(fd, "rb", closefd=False) as f:
            return f.read(MAX_KEPT_FILE_BYTES + 1)
    finally:
        os.close(fd)


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def stop_user_processes() -> int:
    """Kills whatever the command left running (as the unprivileged user) so nothing changes files while they are read."""
    uid = pwd.getpwnam(USER).pw_uid
    if uid in (0, os.getuid()):
        return 0  # never this process's own user (local tests run as it)
    killed = 0
    for pid in os.listdir("/proc"):
        if not pid.isdigit():
            continue
        try:
            if os.stat(f"/proc/{pid}").st_uid == uid:
                os.kill(int(pid), signal.SIGKILL)
                killed += 1
        except (OSError, ProcessLookupError):
            pass
    return killed


def collect_changes(root: str, before: dict, patterns=None) -> dict:
    """The text files the command created, changed or deleted, as {path: text | None}, with what was left out and why."""
    after = snapshot_files(root, _source_output_dirs(before))
    changes, skipped, outside = {}, [], []
    total = 0
    for path in sorted(set(before) | set(after)):
        prev, cur = before.get(path), after.get(path)
        if prev == cur:
            continue
        if not kept_by(path, patterns):
            outside.append(path)
            continue
        try:
            path.encode("utf-8")
        except UnicodeEncodeError:
            skipped.append({"path": path.encode("utf-8", "replace").decode(), "reason": "file name is not UTF-8"})
            continue
        if cur is None:
            if prev[0] == "file":
                changes[path] = None
            else:
                skipped.append({"path": path, "reason": "symlink removed (symlinks are not kept)"})
            continue
        if cur[0] == "link" or (prev is not None and prev[0] != cur[0]):
            skipped.append({"path": path, "reason": "symlink (symlinks are not kept)"})
            continue
        if len(changes) >= MAX_KEPT_FILES:
            skipped.append({"path": path, "reason": f"over {MAX_KEPT_FILES} files"})
            continue
        if cur[1] > MAX_KEPT_FILE_BYTES:
            skipped.append({"path": path, "reason": "larger than 1 MB"})
            continue
        try:
            data = _read_no_follow(os.path.join(root, path))
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            skipped.append({"path": path, "reason": "binary or not UTF-8 text"})
            continue
        except (OSError, ValueError) as err:
            skipped.append({"path": path, "reason": f"could not be read ({type(err).__name__})"})
            continue
        if "\0" in text:
            skipped.append({"path": path, "reason": "binary or not UTF-8 text"})
            continue
        if total + len(data) > MAX_KEPT_BYTES:
            skipped.append({"path": path, "reason": "over the 4 MB total for kept files"})
            continue
        total += len(data)
        changes[path] = text
    return {"changes": changes, "skipped": skipped, "outside": outside[:MAX_OUTSIDE_LISTED], "outside_count": len(outside)}

CHECK_SCRIPT = r"""
import base64, json, sys
from playwright.sync_api import sync_playwright

port, paths, result_file = int(sys.argv[1]), json.loads(sys.argv[2]), sys.argv[3]
steps = json.loads(sys.argv[4]) if len(sys.argv) > 4 else []
base = f"http://127.0.0.1:{port}"
SHOT_BUDGET = 2_400_000  # base64 characters for all screenshots together
shots_size = 0
JS_FACTS = '''() => {
  const labels = [...document.querySelectorAll('[aria-label]')].map(e => e.getAttribute('aria-label').trim()).filter(Boolean);
  const own = (document.body ? document.body.innerText : '').trim();
  const text = (own.length >= 40 ? own : [own, ...labels].filter(Boolean).join('\\n'));
  return {
    title: document.title,
    text: text.replace(/\\n{3,}/g, '\\n\\n').slice(0, 1200),
    headings: [...document.querySelectorAll('h1,h2,h3,[role=heading]')].slice(0, 12).map(h => (h.tagName.startsWith('H') ? h.tagName : 'Heading') + ': ' + (h.innerText || h.getAttribute('aria-label') || '').trim().slice(0, 80)),
    links: document.querySelectorAll('a[href],[role=link]').length,
    buttons: document.querySelectorAll('button,[role=button]').length,
    inputs: document.querySelectorAll('input,select,textarea,[role=textbox]').length,
    unlabelled: [...document.querySelectorAll('input:not([type=hidden]),select,textarea')].filter(e => !(e.labels && e.labels.length) && !e.getAttribute('aria-label') && !e.getAttribute('placeholder')).length,
    images: document.images.length,
    broken: [...document.images].filter(i => i.complete && i.naturalWidth === 0).map(i => i.getAttribute('src')).slice(0, 5),
    noAlt: [...document.images].filter(i => !i.hasAttribute('alt')).length,
  };
}'''
# What a person would see, measured: numbers that are always right, beside ARO's own look at the screenshots
# (_shared/vision/page_look.ts), which finds what numbers can't. The idea of checking the
# finished page follows Leonxlnx/taste-skill; the signs of a template follow Anthropic's frontend-design skill.
DESIGN_FACTS = '''() => {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  const rgba = (css) => { pen.clearRect(0, 0, 1, 1); pen.fillStyle = '#000'; pen.fillStyle = css; pen.fillRect(0, 0, 1, 1); const d = pen.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (f, b) => [0, 1, 2].map(i => f[i] * f[3] + b[i] * (1 - f[3])).concat(1);
  const light = (c) => { const v = c.slice(0, 3).map(x => { x /= 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
  const ratio = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  const hex = (c) => '#' + c.slice(0, 3).map(x => Math.round(x).toString(16).padStart(2, '0')).join('');
  const short = (t) => { t = t.replace(/\\s+/g, ' ').trim(); return t.length > 40 ? t.slice(0, 39) + '…' : t; };
  // The plain colour behind an element; null when a picture, a gradient or see-through layer makes it unknown.
  const behind = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const c = getComputedStyle(e);
      if (c.backgroundImage !== 'none' || Number(c.opacity) < 1 || c.mixBlendMode !== 'normal' || (c.backdropFilter && c.backdropFilter !== 'none')) return null;
      const b = rgba(c.backgroundColor);
      if (b[3] > 0) layers.push(b);
      if (b[3] === 1) break;
      if (c.position === 'absolute' || c.position === 'fixed') { if (e !== document.body && b[3] < 1) return null; }
    }
    return layers.reverse().reduce((under, f) => over(f, under), [255, 255, 255, 1]);
  };
  const seen = (el) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.visibility !== 'hidden' && c.display !== 'none' && Number(c.opacity) > 0.05; };
  const own = (el) => [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.data).join(' ').trim();
  const disabled = (el) => !!el.closest('[disabled],[aria-disabled=true],[aria-hidden=true]');
  const all = [...document.querySelectorAll('body *')].slice(0, 6000).filter(e => !e.closest('svg,script,style,noscript') && seen(e));
  const words = all.filter(e => /[\\p{L}\\p{N}]/u.test(own(e)));
  const weak = [], small = [], cut = [], fonts = {}, taps = [];
  let labels = 0, shiny = 0, emoji = 0;
  for (const e of words) {
    const c = getComputedStyle(e), size = parseFloat(c.fontSize), t = own(e);
    const family = c.fontFamily.split(',')[0].replace(/["']/g, '').trim();
    fonts[family] = (fonts[family] || 0) + t.length;
    const clipText = (c.webkitBackgroundClip || c.backgroundClip) === 'text';
    if (clipText) shiny++;
    const back = clipText || disabled(e) ? null : behind(e);
    if (back) {
      const ink = over(rgba(c.color), back), r = ratio(ink, back), need = size >= 24 || (size >= 18.66 && Number(c.fontWeight) >= 700) ? 3 : 4.5;
      if (r < need - 0.05) weak.push({ t: short(t), r: Math.round(r * 10) / 10, need, ink: hex(ink), back: hex(back) });
    }
    if (size < 12) small.push({ t: short(t), size: Math.round(size * 10) / 10 });
    if (['hidden', 'clip'].includes(c.overflowX) && c.textOverflow !== 'ellipsis' && c.whiteSpace.includes('nowrap') && e.scrollWidth > e.clientWidth + 3 && e.clientWidth > 20) cut.push(short(t));
    if (c.textTransform === 'uppercase' && parseFloat(c.letterSpacing) > 0 && size <= 15 && t.length < 60) {
      const next = e.nextElementSibling;
      if (next && (/^H[1-3]$/.test(next.tagName) || next.querySelector('h1,h2,h3'))) labels++;
    }
    if (/^(H[1-6]|BUTTON|A)$/.test(e.tagName) && /^\\p{Extended_Pictographic}/u.test(t)) emoji++;
  }
  for (const e of all) {
    if (!e.matches('button,[role=button],a[href],input:not([type=hidden]),select') || disabled(e)) continue;
    if (e.matches('a[href]') && getComputedStyle(e).display === 'inline') continue;  // a link in a sentence
    const r = e.getBoundingClientRect(), box = e.labels && e.labels.length ? e.labels[0].getBoundingClientRect() : r;  // a tap on its label counts too
    if (Math.max(r.height, box.height) < 24 || Math.max(r.width, box.width) < 24) taps.push({ t: short(e.innerText || e.getAttribute('aria-label') || e.getAttribute('placeholder') || e.tagName.toLowerCase()), w: Math.round(r.width), h: Math.round(r.height) });
  }
  const long = [...document.querySelectorAll('p')].filter(p => seen(p) && p.innerText.length > 200 && p.getBoundingClientRect().width / parseFloat(getComputedStyle(p).fontSize) > 50).length;
  const failed = [...document.fonts].filter(f => f.status === 'error').map(f => f.family.replace(/["']/g, ''));
  const back = behind(document.body);
  const only = (list, key) => [...new Map(list.map(x => [key(x), x])).values()];
  return {
    weak: only(weak, x => x.ink + x.back).slice(0, 6), weakCount: weak.length, small: small.slice(0, 4), smallCount: small.length,
    taps: taps.slice(0, 5), tapCount: taps.length, cut: cut.slice(0, 5), long, labels, shiny, emoji,
    fonts: Object.entries(fonts).sort((a, b) => b[1] - a[1]).slice(0, 4).map(x => x[0]), failedFonts: [...new Set(failed)].slice(0, 4),
    ground: back ? hex(back) : '',
  };
}'''
IS_FLUTTER = "() => !!(document.querySelector('flutter-view, flt-glass-pane, flt-scene-host') || window._flutter)"


def shot(page, path, view, quality=60):
    global shots_size
    data = base64.b64encode(page.screenshot(type="jpeg", quality=quality)).decode()
    if shots_size + len(data) > SHOT_BUDGET:
        return None
    shots_size += len(data)
    return {"path": path, "view": view, "jpeg": data}


def settle(page):
    '''Waits for the page; for Flutter apps, for the first frame, then turns on the accessibility tree.'''
    page.wait_for_timeout(400)
    if not page.evaluate(IS_FLUTTER):
        return False
    try:
        page.wait_for_function("() => !!document.querySelector('flutter-view, flt-glass-pane')", timeout=20000)
    except Exception:
        pass
    page.wait_for_timeout(1500)
    page.evaluate("() => { const p = document.querySelector('flt-semantics-placeholder'); if (p) p.click(); }")
    page.wait_for_timeout(800)
    return True


def find(page, label):
    for loc in (page.get_by_role("button", name=label), page.get_by_role("link", name=label), page.get_by_role("tab", name=label),
                page.get_by_label(label), page.get_by_text(label), page.get_by_placeholder(label)):
        try:
            if loc.count():
                return loc.first
        except Exception:  # noqa: BLE001
            pass
    return None


def design(page, flutter):
    if flutter:  # drawn on a canvas: nothing to measure
        return None
    try:
        return page.evaluate(DESIGN_FACTS)
    except Exception:  # noqa: BLE001  a page the measuring can't read still gets its report
        return None


def listen(page, sink):
    page.on("console", lambda m: sink["console"].append(f"{m.type}: {m.text}"[:300]) if m.type == "error" else None)
    page.on("pageerror", lambda e: sink["errors"].append(str(e)[:400]))


out, shots, step_log = [], [], []
with sync_playwright() as p:
    browser = p.chromium.launch()
    for path in paths[:5]:
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        found = {"path": path, "console": [], "errors": [], "failed": [], "bad": []}
        listen(page, found)
        page.on("requestfailed", lambda r: found["failed"].append(f"{r.method} {r.url} ({r.failure})"[:300]))
        page.on("response", lambda r: found["bad"].append(f"{r.status} {r.url}"[:300]) if r.status >= 400 else None)
        try:
            res = page.goto(base + path, wait_until="networkidle", timeout=45000)
            found["status"] = res.status if res else None
            found["flutter"] = settle(page)
            found.update(page.evaluate(JS_FACTS))
            shots.append(shot(page, path, "desktop"))
            wide = design(page, found["flutter"])
            page.set_viewport_size({"width": 390, "height": 844})
            page.wait_for_timeout(1000 if found["flutter"] else 300)
            found["phone_overflow"] = 0 if found["flutter"] else page.evaluate("() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth)")
            found["design"] = {"desktop": wide, "phone": design(page, found["flutter"])}
            shots.append(shot(page, path, "phone"))
        except Exception as e:  # noqa: BLE001
            found["nav_error"] = str(e)[:400]
        page.close()
        for k in ("console", "errors", "failed", "bad"):
            found[k] = found[k][:8]
        out.append(found)

    # Steps: tap, type and take screenshots on a phone-size screen, starting at the first page.
    if steps:
        page = browser.new_page(viewport={"width": 390, "height": 844})
        try:
            page.goto(base + (paths[0] if paths else "/"), wait_until="networkidle", timeout=45000)
            settle(page)
        except Exception as e:  # noqa: BLE001
            step_log.append({"step": "open the app", "ok": False, "error": str(e)[:300]})
            steps = []
        for st in steps[:15]:
            sink = {"console": [], "errors": []}
            listen(page, sink)
            entry = {"ok": True}
            try:
                if st.get("tap"):
                    entry["step"] = f'tap "{st["tap"]}"'
                    el = find(page, str(st["tap"]))
                    if el is None:
                        raise ValueError(f'nothing labelled "{st["tap"]}" on the screen')
                    el.click(timeout=8000)
                    page.wait_for_timeout(int(st.get("wait", 1200)))
                elif "type" in st:
                    entry["step"] = f'type into "{st.get("into", "")}"'
                    if st.get("into"):
                        el = find(page, str(st["into"]))
                        if el is None:
                            raise ValueError(f'no field labelled "{st["into"]}"')
                        el.click(timeout=8000)
                    page.keyboard.type(str(st["type"])[:500], delay=20)
                    page.wait_for_timeout(500)
                elif st.get("press"):
                    entry["step"] = f'press {st["press"]}'
                    page.keyboard.press(str(st["press"])[:30])
                    page.wait_for_timeout(800)
                elif st.get("go"):
                    entry["step"] = f'open {st["go"]}'
                    page.goto(base + str(st["go"]), wait_until="networkidle", timeout=45000)
                    settle(page)
                elif st.get("back"):
                    entry["step"] = "go back"
                    page.go_back(wait_until="networkidle", timeout=20000)
                    page.wait_for_timeout(1000)
                elif "wait" in st:
                    entry["step"] = f'wait {int(st["wait"])} ms'
                    page.wait_for_timeout(min(int(st["wait"]), 10000))
                elif "screenshot" in st:
                    name = str(st.get("screenshot") or f"step {len(step_log) + 1}")[:60]
                    entry["step"] = f'screenshot "{name}"'
                    shots.append(shot(page, name, "phone"))
                    entry["text"] = page.evaluate(JS_FACTS)["text"].replace("\n", " / ")
                else:
                    entry.update(step=json.dumps(st)[:80], ok=False, error="unknown step")
            except Exception as e:  # noqa: BLE001
                entry.update(ok=False, error=str(e).split("\n")[0][:300])
            entry.update(sink)
            step_log.append(entry)
        page.close()
    browser.close()
with open(result_file, "w", encoding="utf-8") as f:
    json.dump({"pages": out, "screenshots": [s for s in shots if s], "steps": step_log}, f)
print(f"checked {len(out)} page(s), {len(step_log)} step(s), {len([s for s in shots if s])} screenshot(s)")
"""


def _design_lines(d: dict) -> list:
    """What a person would notice about the page, from the measurements on a wide and a phone screen."""
    wide, phone = d.get("desktop") or {}, d.get("phone") or {}
    if not wide and not phone:
        return []
    out = []
    # The same colours show up on both screens: each pair once.
    weak = {(w["ink"], w["back"]): w for w in (wide.get("weak") or []) + (phone.get("weak") or [])}
    for w in list(weak.values())[:6]:
        out.append(f"\"{w['t']}\" is hard to read: {w['ink']} on {w['back']} has contrast {w['r']}:1, it needs {w['need']}:1")
    if phone.get("smallCount"):
        s = phone["small"][0]
        out.append(f"{phone['smallCount']} text(s) under 12 px on a phone, e.g. \"{s['t']}\" at {s['size']} px")
    if phone.get("tapCount"):
        out.append(f"{phone['tapCount']} button(s) or link(s) too small for a finger (under 24 px), e.g. " + ", ".join(f"\"{t['t']}\" {t['w']}x{t['h']}" for t in phone["taps"][:3]))
    cut = list(dict.fromkeys((phone.get("cut") or []) + (wide.get("cut") or [])))
    if cut:
        out.append("Words cut off: " + ", ".join(f'"{c}"' for c in cut[:5]))
    if wide.get("long"):
        out.append(f"{wide['long']} paragraph(s) with very long lines on a wide screen: keep them under about 80 characters")
    if wide.get("failedFonts"):
        out.append("Fonts that did not load: " + ", ".join(wide["failedFonts"]))
    signs = []
    if wide.get("labels", 0) >= 3:
        signs.append(f"small capital labels over {wide['labels']} headings")
    if wide.get("shiny"):
        signs.append("letters filled with a gradient")
    if wide.get("emoji", 0) >= 2:
        signs.append("emoji used as icons")
    if signs:
        out.append("Looks like a template: " + ", ".join(signs) + ". Keep it only if the user asked for it")
    return out


def _report(pages: list, steps: list = ()) -> tuple:
    """A readable report for the agent, and whether a problem was found."""
    lines, problem = [], False
    for p in pages:
        if p.get("flutter"):
            lines.append(f"(Flutter app: drawn on a canvas; text below comes from its accessibility labels.)")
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
        looks = p.get("design") or {}
        lines += [f"  DESIGN: {x}" for x in _design_lines(looks)]
        if not p.get("nav_error"):
            lines.append(f"  Elements: {p.get('links', 0)} links, {p.get('buttons', 0)} buttons, {p.get('inputs', 0)} inputs, {p.get('images', 0)} images")
            if p.get("headings"):
                lines.append("  Headings: " + " | ".join(p["headings"]))
            seen = looks.get("desktop") or {}
            if seen.get("fonts"):
                lines.append(f"  Look: letters in {', '.join(seen['fonts'])}" + (f"; page colour {seen['ground']}" if seen.get("ground") else ""))
            text = (p.get("text") or "").strip()
            lines.append("  Visible text: " + (text[:700].replace("\n", " / ") if text else "(none: the page is blank)"))
            if not text and not p.get("flutter"):
                problem = True
        lines.append("")
    if steps:
        lines.append("Steps (phone size, 390x844):")
        for i, st in enumerate(steps, 1):
            mark = "ok" if st.get("ok") else "FAILED"
            lines.append(f"  {i}. {st.get('step')} — {mark}{(': ' + st['error']) if st.get('error') else ''}")
            if st.get("text"):
                lines.append(f"     Screen now shows: {st['text'][:400]}")
            if not st.get("ok"):
                problem = True
        for key, label in (("errors", "JavaScript errors during the steps"), ("console", "Console errors during the steps")):
            found = [e for st in steps for e in st.get(key, [])]
            if found:
                problem = True
                lines.append(f"  PROBLEM: {label}:\n    " + "\n    ".join(found[:8]))
        lines.append("")
    verdict = "Problems found (see PROBLEM and FAILED lines)." if problem else "No problems found."
    return "\n".join(lines) + verdict, problem


SPA_SERVER = r"""
import http.server, os, sys
root, port = os.path.realpath(sys.argv[1]), int(sys.argv[2])
# Single-page apps only (Flutter web builds, or when asked): plain sites keep their real 404s.
spa = (len(sys.argv) > 3 and sys.argv[3] == "spa") or any(os.path.exists(os.path.join(root, f)) for f in ("flutter_bootstrap.js", "flutter.js"))

class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=root, **k)

    def send_head(self):
        # Single-page apps (Flutter web, React routers): unknown paths without a file extension get index.html.
        path = self.translate_path(self.path)
        name = os.path.basename(self.path.split("?")[0].split("#")[0])
        if spa and not os.path.exists(path) and "." not in name and os.path.exists(os.path.join(root, "index.html")):
            self.path = "/index.html"
        return super().send_head()

    def log_message(self, *a):
        pass

http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
"""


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
        with open(f"{work}/spa_server.py", "w", encoding="utf-8") as f:
            f.write(SPA_SERVER)
        shutil.chown(f"{work}/spa_server.py", USER, USER)
        args = ["python3", "-I", f"{work}/spa_server.py", static, str(port), "spa" if inp.get("spa") else "plain"]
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
        steps = inp.get("steps") if isinstance(inp.get("steps"), list) else []
        r = _run(["python3", "-I", f"{work}/check.py", str(port), json.dumps(paths), result_file, json.dumps(steps[:15])], work, left())
        try:
            with open(result_file, encoding="utf-8") as f:
                data = json.load(f)
            pages, screenshots, step_log = data["pages"], data.get("screenshots", []), data.get("steps", [])
        except (OSError, ValueError, KeyError):
            return {**r, "output": f"The browser check could not run.\n{r['output']}"}
        text, problem = _report(pages, step_log)
        return {"exit_code": 1 if problem else 0, "timed_out": False, "duration_ms": r["duration_ms"], "output": _clip(text),
                "pages": pages, "screenshots": screenshots}
    finally:
        os.killpg(server.pid, signal.SIGKILL) if server.poll() is None else None
        log.close()


def _headless_shell() -> str:
    import glob
    for pattern in ("chromium_headless_shell-*/chrome-linux/headless_shell",
                    "chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell",
                    "chromium-*/chrome-linux/chrome"):
        found = sorted(glob.glob(f"{BROWSERS}/{pattern}"))
        if found:
            return found[-1]
    raise FileNotFoundError("no headless Chromium was installed")


def _put(url: str, path: str, content_type: str) -> None:
    if not url.startswith("https://"):
        raise ValueError("upload links must be https")
    with open(path, "rb") as f:
        body = f.read()
    req = urllib.request.Request(url, data=body, method="PUT", headers={"content-type": content_type, "x-upsert": "true"})
    with urllib.request.urlopen(req, timeout=120) as res:  # noqa: S310 - https only, checked above
        if res.status >= 300:
            raise ValueError(f"the upload was refused ({res.status})")


def _probe(path: str) -> dict:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration",
                          "-of", "json", path], capture_output=True, text=True, timeout=30)
    data = json.loads(out.stdout or "{}")
    stream = (data.get("streams") or [{}])[0]
    return {"seconds": round(float((data.get("format") or {}).get("duration") or 0), 2),
            "width": int(stream.get("width") or 0), "height": int(stream.get("height") or 0)}


COMPRESS_CRFS = (23, 20)  # tried in order: x264 constant quality (lower = better and bigger)
MIN_SSIM = 0.985  # the compressed video must look the same as the original (SSIM 1.0 = identical)


def _ssim(project: str, a: str, b: str, timeout: int):
    """SSIM between two videos of the same size (0..1), or None when it can't be measured in time."""
    import re
    r = _run(["ffmpeg", "-hide_banner", "-nostats", "-i", a, "-i", b, "-lavfi", "[0:v][1:v]ssim", "-f", "null", "-"],
             project, timeout)
    m = re.findall(r"All:([0-9.]+)", r["output"])
    return float(m[-1]) if r["exit_code"] == 0 and m else None


def _compress(project: str, name: str, fps: int, tune: str, deadline: float) -> dict:
    """Makes the finished video in `project`/`name` as small as it can be while it still looks the same: re-encoded with
    x264 (slow preset, H.264 High so every phone and browser plays it, fast start for streaming), then compared frame by
    frame with the original (SSIM). The first quality that keeps SSIM >= MIN_SSIM and makes the file smaller replaces
    the original; otherwise the original stays. Never fails the job: out of time or an error keeps the original."""
    src = f"{project}/{name}"
    before = os.path.getsize(src)
    report = {"original_bytes": before, "bytes": before, "compressed": False}
    for crf in COMPRESS_CRFS:
        left = deadline - time.time()
        if left < 45:
            report["skipped"] = "time"
            break
        out = f"{project}/small-{crf}.mp4"
        enc = _run(["ffmpeg", "-v", "error", "-y", "-i", name, "-map", "0:v:0", "-map", "0:a?", "-c:v", "libx264",
                    "-preset", "slow", "-tune", tune, "-crf", str(crf), "-profile:v", "high", "-pix_fmt", "yuv420p",
                    "-g", str(fps * 2), "-c:a", "copy", "-movflags", "+faststart", os.path.basename(out)],
                   project, int(left * 0.6))
        if enc["exit_code"] != 0 or not os.path.isfile(out):
            report["skipped"] = "encoder"
            break
        size = os.path.getsize(out)
        if size >= before:
            os.remove(out)
            continue  # a better quality can only be bigger
        score = _ssim(project, os.path.basename(out), name, max(20, int(deadline - time.time() - 15)))
        if score is None:
            os.remove(out)
            report["skipped"] = "time"
            break
        if score >= MIN_SSIM:
            os.replace(out, src)
            report.update({"bytes": size, "compressed": True, "crf": crf, "ssim": round(score, 4)})
            break
        os.remove(out)
        report["ssim_rejected"] = round(score, 4)
    return report


# ---- The look of an old video tape (1980s and 1990s home video) ----------------------------------------------------
# What a VHS recorder did to a picture, in the order in which it happened: brightness and colour are split (YIQ), brightness
# keeps about 240 lines across and gets a hard edge from the recorder's sharpening, colour is far softer, arrives a little
# late and bleeds downwards, the tape adds noise and white specks, every line trembles a little, and the bottom lines tear
# where the recorder changes heads. The steps and the bandwidths (2.4, 1.9 and 1.4 MHz for brightness, 0.32 to 0.28 MHz for
# colour) follow the ntsc-rs library by valadaptive (MIT / ISC / Apache-2.0); the code is ARO's own, in NumPy.
TAPES = {  # brightness and colour bandwidth (MHz), colour delay, tremble (pixels), noise, specks per frame, tearing, colour strength
    "tape_light": {"luma": 3.0, "chroma": 0.5, "late": 1.5, "shake": 0.25, "noise": 0.012, "specks": 0.3, "tear": 0, "colour": 0.95},
    "tape": {"luma": 2.4, "chroma": 0.32, "late": 3.0, "shake": 0.5, "noise": 0.022, "specks": 1.5, "tear": 7, "colour": 0.92},
    "tape_worn": {"luma": 1.6, "chroma": 0.28, "late": 5.0, "shake": 1.1, "noise": 0.04, "specks": 9.0, "tear": 13, "colour": 0.8},
}

TAPE_BYTES = 40_000_000  # the most the picture may take


def _tape_filters(n: int, rate: float, t: dict):
    """How much of each frequency along a line gets through: (brightness, colour, soft noise)."""
    import numpy as np
    f = np.fft.rfftfreq(n) * rate  # MHz
    def low(cut, order=1):  # a real recorder's filter: it also delays, so edges smear to the right
        return 1.0 / (1.0 + 1.0j * f / cut - (f / cut) ** 2 * 0.5) ** order
    luma = low(t["luma"] * 1.25)
    luma = luma * (1.0 + 0.85 * (1.0 - low(t["luma"] * 0.55)))        # the sharpening of the recorder: bright and dark rims
    colour = low(t["chroma"] * 1.6, 2) * np.exp(-2j * np.pi * np.fft.rfftfreq(n) * t["late"])
    return luma, colour, low(1.2)


def tape_frame(rgb, index: int, t: dict, filters, seed: int = 7):
    """One picture (rows, columns, 3; 0..255) as it comes back from the tape. The same index always gives the same picture."""
    import numpy as np
    h, w, _ = rgb.shape
    pad = 32
    rng = np.random.default_rng([seed, index])
    x = rgb.astype(np.float32) / 255.0
    y = x @ np.array([0.299, 0.587, 0.114], np.float32)
    i = x @ np.array([0.5959, -0.2746, -0.3213], np.float32)
    q = x @ np.array([0.2115, -0.5227, 0.3112], np.float32)
    luma, colour, soft = filters
    def through(p, response, extra=None):
        s = np.fft.rfft(np.pad(p, ((0, 0), (pad, pad)), mode="edge"), axis=1) * response
        if extra is not None:
            s = s + extra
        return np.fft.irfft(s, n=w + 2 * pad, axis=1)[:, pad:pad + w].astype(np.float32)
    grain = np.fft.rfft(rng.standard_normal((h, w + 2 * pad)), axis=1)
    y = through(y, luma, grain * soft * t["noise"] * 1.8)
    # Colour noise: large, slow clouds of tint, in lines.
    blots = np.fft.rfft(rng.standard_normal((2, h, w + 2 * pad)), axis=2) * filters[1] * t["noise"] * 5.0
    i, q = through(i, colour, blots[0]), through(q, colour, blots[1])
    for p in (i, q):  # each line shares its colour with the one above
        p[1:] = (p[1:] + p[:-1]) * 0.5
    y = 0.03 + y * 0.93
    # White specks with a tail: places where the tape has lost its coating.
    for _ in range(rng.poisson(t["specks"])):
        r, c, long = int(rng.integers(h)), int(rng.integers(w)), int(rng.integers(6, 40))
        tail = np.linspace(1, 0, long)[: w - c] ** 1.5
        y[r, c:c + len(tail)] += tail * rng.uniform(0.35, 0.9)
    # Every line starts a little too early or too late; the waves wander slowly from picture to picture.
    rows = np.arange(h)
    shift = t["shake"] * (0.55 * np.sin(rows * 0.021 + index * 0.37) + 0.35 * np.sin(rows * 0.13 + index * 1.9)
                          + 0.25 * np.repeat(rng.standard_normal(h // 3 + 1), 3)[:h])
    if t["tear"]:
        last = np.clip((rows - (h - t["tear"])) / t["tear"], 0, 1)
        shift = shift + last ** 1.5 * (w * 0.085 + rng.uniform(-3, 3))
        y = y + (last > 0)[:, None] * rng.standard_normal((h, w)).astype(np.float32) * 0.07
    at = np.arange(w)[None, :] - shift[:, None]
    a = np.floor(at).astype(np.int32)
    part = (at - a).astype(np.float32)
    lo, hi, line = np.clip(a, 0, w - 1), np.clip(a + 1, 0, w - 1), rows[:, None]
    y, i, q = (p[line, lo] * (1 - part) + p[line, hi] * part for p in (y, i, q))
    if t["tear"]:
        y = np.where((at < 0) & (last > 0)[:, None], 0.05, y)
    i, q = i * t["colour"] + 0.006, q * t["colour"]
    out = np.stack([y + 0.956 * i + 0.619 * q, y - 0.272 * i - 0.647 * q, y - 1.106 * i + 1.703 * q], axis=2)
    return (np.clip(out, 0, 1) * 255.0 + 0.5).astype(np.uint8)


def _tape(project: str, name: str, kind: str, fps: int, deadline: float) -> dict:
    """Runs the finished video in `project`/`name` through an old tape. The picture is worked on with 480 lines, as on a
    television of that time, and scaled back to its own size. Its sound is copied, without the highest tones. A failure
    leaves the video as it was and says so."""
    import numpy as np
    t = TAPES[kind]
    facts = _probe(f"{project}/{name}")
    W, H = facts["width"], facts["height"]
    k = 480 / max(1, min(W, H))
    w, h = max(2, round(W * k / 2) * 2), max(2, round(H * k / 2) * 2)
    filters = _tape_filters(w + 64, 14.318 * 640 / 754, t)
    began, size, n = time.time(), w * h * 3, 0
    rate = min(8000, int(TAPE_BYTES * 8 / 1000 / max(1.0, facts["seconds"])))  # kbit/s; grain is dear, and a video may have 50 MB
    from concurrent.futures import ThreadPoolExecutor
    pool, waiting = ThreadPoolExecutor(min(8, max(2, os.cpu_count() or 2))), []
    read = subprocess.Popen(["ffmpeg", "-v", "error", "-i", name, "-vf", f"scale={w}:{h}:flags=area,format=rgb24", "-r", str(fps),
                             "-f", "rawvideo", "-"], cwd=project, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    write = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-r", str(fps), "-i", "-",
                              "-i", name, "-map", "0:v:0", "-map", "1:a?", "-vf", f"scale={W}:{H}:flags=bicubic,format=yuv420p",
                              "-c:v", "libx264", "-preset", "medium", "-tune", "film", "-crf", "24", "-maxrate", f"{rate}k", "-bufsize", f"{rate * 2}k",
                              "-profile:v", "high", "-g", str(fps * 2), "-af", "highpass=f=70,lowpass=f=10000", "-c:a", "aac", "-b:a", "160k",
                              "-movflags", "+faststart", "tape.mp4"], cwd=project, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    error = ""
    try:
        while True:
            raw = read.stdout.read(size)
            if len(raw) == size:
                waiting.append(pool.submit(tape_frame, np.frombuffer(raw, np.uint8).reshape(h, w, 3), n + len(waiting), t, filters))
            if waiting and (len(raw) < size or len(waiting) >= 16):
                write.stdin.write(waiting.pop(0).result().tobytes())
                n += 1
            if len(raw) < size and not waiting:
                break
            if time.time() > deadline:
                error = "there was not enough time"
                break
        said = write.communicate(timeout=max(20, deadline - time.time()))[1]
        if write.returncode or not n:
            error = error or (said or b"").decode("utf-8", "replace")[-200:] or "no pictures"
    except (OSError, subprocess.TimeoutExpired) as err:
        error = type(err).__name__
    finally:
        pool.shutdown(wait=True, cancel_futures=True)
        for p in (read, write):
            if p.poll() is None:
                p.kill()
            p.wait()
        read.stdout.close()
    if error:
        return {"error": f"The old-tape look could not be added: {error}"}
    os.replace(f"{project}/tape.mp4", f"{project}/{name}")
    return {"look": kind, "frames": n, "seconds": round(time.time() - began, 1)}


def _finish_look(inp: dict, project: str, fps: int, tune: str, deadline: float, progress) -> tuple:
    """The last work on out.mp4: the old-tape look when it was asked for (input `tape`), else compression. The look leaves a
    third of the time that is left for compressing the clean video, should it fail. Returns (compression, tape)."""
    tape = None
    if inp.get("tape") in TAPES:
        _stage(progress, "old tape")
        now = time.time()
        tape = _tape(project, "out.mp4", inp["tape"], fps, now + (deadline - now) * 0.67)
        if "error" not in tape:
            size = os.path.getsize(f"{project}/out.mp4")
            return {"original_bytes": size, "bytes": size, "compressed": False, "skipped": "tape"}, tape
    _stage(progress, "compressing")
    return _compress(project, "out.mp4", fps, tune, deadline), tape


# ---- ARO Voice: speech (Kokoro-82M, ONNX) with an AudioSeal watermark ----------------------------------------------
VOICE_DIR = os.environ.get("ARO_VOICE_DIR", "/opt/aro-voice")  # baked into the sandbox image (image/fetch_voice.py)
VOICE_RATE = 24000  # Kokoro's sample rate
WM_RATE, WM_WINDOW = 16000, 48000  # the watermark models work on 3-second windows at 16 kHz
# Every ARO voice carries this 16-bit mark (AudioSeal's message): "ARO made this". Detection checks the bits too.
ARO_MARK = [1, 0, 1, 0, 0, 1, 1, 1, 0, 0, 0, 0, 1, 0, 1, 0]
MAX_SPEECH_CHARS = 6000
# Kokoro voice names start with the language: a = American English, b = British English, e = Spanish, f = French,
# h = Hindi, i = Italian, p = Brazilian Portuguese, z = Mandarin Chinese. The second letter is f(emale) or m(ale).
VOICE_LANGS = {"a": "en-us", "b": "en-gb", "e": "es", "f": "fr-fr", "h": "hi", "i": "it", "p": "pt-br", "z": "zh"}
_VOICE = {}


def voice_names() -> list:
    d = f"{VOICE_DIR}/voices"
    return sorted(n[:-4] for n in os.listdir(d) if n.endswith(".bin") and n[0] in VOICE_LANGS) if os.path.isdir(d) else []


def _voice_engine():
    """Loads Kokoro and the watermark models once per process (about 2 s)."""
    if "tts" not in _VOICE:
        import onnxruntime as ort
        so = ort.SessionOptions()
        so.intra_op_num_threads = max(1, os.cpu_count() or 1)
        so.log_severity_level = 3
        load = lambda name: ort.InferenceSession(f"{VOICE_DIR}/{name}", so, providers=["CPUExecutionProvider"])
        _VOICE.update(tts=load("kokoro.onnx"), wm_gen=load("aro_wm_gen.onnx"), wm_det=load("aro_wm_det.onnx"),
                      vocab=json.load(open(f"{VOICE_DIR}/tokenizer.json", encoding="utf-8"))["model"]["vocab"])
    return _VOICE


def _g2p(lang: str):
    """Text to Kokoro phonemes: misaki's lexicon for English (eSpeak NG for unknown words), eSpeak NG for the others."""
    key = f"g2p-{lang}"
    if key not in _VOICE:
        if lang in ("a", "b"):
            from misaki import en, espeak
            g = en.G2P(trf=False, british=lang == "b", fallback=espeak.EspeakFallback(british=lang == "b"))
            _VOICE[key] = lambda text: g(text)[0]
        elif lang == "z":
            from misaki import zh
            g = zh.ZHG2P()
            _VOICE[key] = lambda text: g(text)[0]
        else:
            from misaki import espeak
            g = espeak.EspeakG2P(language=VOICE_LANGS[lang])
            _VOICE[key] = lambda text: g(text)[0]
    return _VOICE[key]


def _sentences(text: str) -> list:
    """Splits text into sentence-sized pieces (Kokoro reads at most 510 phonemes at a time)."""
    text = re.sub(r"\s+", " ", text).strip()
    parts = re.split(r"(?<=[.!?。！？;；:])\s+|(?<=[。！？])", text)
    out = []
    for p in parts:
        while len(p) > 300:  # a very long sentence: break at a comma or space
            cut = max(p.rfind(",", 0, 300), p.rfind("，", 0, 300), p.rfind(" ", 0, 300))
            cut = cut if cut > 60 else 300
            out.append(p[:cut + 1].strip())
            p = p[cut + 1:]
        if p.strip():
            out.append(p.strip())
    return out


def _resample(x, rate_in: int, rate_out: int):
    """Band-limited resampling with an FFT (exact for the 24k/16k/48k ratios used here)."""
    import numpy as np
    if rate_in == rate_out or not len(x):
        return x
    n_out = int(round(len(x) * rate_out / rate_in))
    spec = np.fft.rfft(x)
    keep = min(len(spec), n_out // 2 + 1)
    out = np.zeros(n_out // 2 + 1, dtype=complex)
    out[:keep] = spec[:keep]
    return (np.fft.irfft(out, n_out) * (n_out / len(x))).astype(np.float32)


def _windows(x):
    import numpy as np
    n = (len(x) + WM_WINDOW - 1) // WM_WINDOW
    padded = np.zeros(max(1, n) * WM_WINDOW, dtype=np.float32)
    padded[:len(x)] = x
    return padded.reshape(-1, 1, 1, WM_WINDOW)


def watermark(audio, rate: int):
    """Adds ARO's AudioSeal mark: computed at 16 kHz in 3-second windows, then brought back to `rate` and added."""
    import numpy as np
    eng = _voice_engine()
    low = _resample(audio, rate, WM_RATE)
    msg = np.array([ARO_MARK], dtype=np.int64)
    marks = [eng["wm_gen"].run(None, {"audio": w, "message": msg})[0].reshape(-1) for w in _windows(low)]
    mark = _resample(np.concatenate(marks)[:len(low)], WM_RATE, rate)
    n = min(len(audio), len(mark))
    out = audio.copy()
    out[:n] += mark[:n]
    return np.clip(out, -1.0, 1.0)


def detect_watermark(audio, rate: int) -> dict:
    """How sure the detector is that ARO's mark is in this audio (0..1, over the parts that hold sound), and whether
    the 16 bits read back as ARO's."""
    import numpy as np
    eng = _voice_engine()
    low = _resample(audio, rate, WM_RATE)
    if len(low) < WM_RATE // 2:
        return {"score": 0.0, "aro": False, "seconds": round(len(low) / WM_RATE, 2)}
    loud_at = np.flatnonzero(np.abs(low) > 1e-3)
    low = low[loud_at[0]:] if len(loud_at) else low  # windows start where the sound does
    probs, bits, weights = [], [], []
    for w in _windows(low):
        frames, message = eng["wm_det"].run(None, {"audio": w})
        loud = np.abs(w.reshape(-1)) > 1e-3
        if loud.sum() < WM_RATE // 4:
            continue
        probs.append(float(frames[0, 1, loud].mean()))
        bits.append(message.reshape(-1))
        weights.append(float(loud.sum()))
    if not probs:
        return {"score": 0.0, "aro": False, "seconds": round(len(low) / WM_RATE, 2)}
    score = float(np.average(probs, weights=weights))
    read = (np.average(np.stack(bits), axis=0, weights=weights) > 0.5).astype(int).tolist()
    matched = sum(int(a == b) for a, b in zip(read, ARO_MARK))
    return {"score": round(score, 4), "bits_matched": matched, "aro": score >= 0.5 and matched >= 13,
            "seconds": round(len(low) / WM_RATE, 2)}


def _trim_silence(x, margin: float = 0.04):
    """Cuts the quiet start and end Kokoro leaves around each sentence (keeps `margin` seconds)."""
    import numpy as np
    loud = np.flatnonzero(np.abs(x) > max(0.01, 0.02 * float(np.abs(x).max() if len(x) else 0)))
    if not len(loud):
        return x[:0]
    m = int(margin * VOICE_RATE)
    return x[max(0, loud[0] - m):loud[-1] + m]


def synthesize(text: str, voice: str, speed: float = 1.0) -> list:
    """Text to a list of sentences, each 24 kHz mono float32 samples with its silences trimmed (no watermark yet)."""
    return [piece for _, piece in synthesize_sentences(text, voice, speed)]


def synthesize_sentences(text: str, voice: str, speed: float = 1.0) -> list:
    """Like synthesize, but each spoken piece comes with the sentence it says: [(sentence, samples), ...]."""
    import numpy as np
    eng = _voice_engine()
    path = f"{VOICE_DIR}/voices/{voice}.bin"
    if not re.fullmatch(r"[a-z]{2}_[a-z]{2,20}", voice or "") or voice[0] not in VOICE_LANGS or not os.path.isfile(path):
        raise ValueError(f"Unknown voice {voice!r}.")
    styles = np.fromfile(path, dtype=np.float32).reshape(-1, 1, 256)
    g2p, vocab = _g2p(voice[0]), eng["vocab"]
    pieces = []
    for sentence in _sentences(text):
        ids = [vocab[c] for c in g2p(sentence) if c in vocab][:510]
        if not ids:
            continue
        out = eng["tts"].run(None, {"input_ids": np.array([[0, *ids, 0]], dtype=np.int64),
                                    "style": styles[min(len(ids), len(styles) - 1)],
                                    "speed": np.array([speed], dtype=np.float32)})[0]
        piece = _trim_silence(out.reshape(-1).astype(np.float32))
        if len(piece):
            pieces.append((sentence, piece))
    if not pieces:
        raise ValueError("Nothing to say: the text has no words this voice can read.")
    return pieces


SENTENCE_GAP = 0.3  # seconds of silence between sentences


def _join(pieces: list):
    import numpy as np
    gap = np.zeros(int(SENTENCE_GAP * VOICE_RATE), dtype=np.float32)
    out = []
    for i, p in enumerate(pieces):
        out += ([gap] if i else []) + [p]
    return np.concatenate(out)


def _write_wav(path: str, audio, rate: int) -> None:
    import numpy as np
    import wave
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes((np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes())


def _read_audio(path: str, rate: int, timeout: int = 120):
    """Any audio or video file to mono float32 samples at `rate`, through ffmpeg."""
    import numpy as np
    p = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", str(rate), "-f", "f32le", "-"],
                       capture_output=True, timeout=timeout)
    if p.returncode != 0:
        raise ValueError(f"Could not read the audio: {p.stderr.decode(errors='replace')[-300:]}")
    return np.frombuffer(p.stdout, dtype=np.float32).copy()


def speak(text: str, voice: str, project: str, name: str, speed: float = 1.0, fit_seconds: float = 0.0) -> dict:
    """Speaks `text`, watermarks it and writes `<name>.wav` in `project`. With `fit_seconds`, speech longer than that is
    read faster (up to 1.3x); if it is still too long, whole sentences are dropped from the end (the writer is asked to
    stay within the time, so this is the last resort), and only a single sentence that can't fit is cut with a fade."""
    import numpy as np
    started = time.time()
    said = synthesize_sentences(text, voice, speed)
    total = lambda ps: (sum(len(p) for _, p in ps) + SENTENCE_GAP * VOICE_RATE * (len(ps) - 1)) / VOICE_RATE
    used, dropped, cut = speed, 0, False
    if fit_seconds and total(said) > fit_seconds:
        faster = min(1.3, speed * total(said) / fit_seconds * 1.03)
        if faster > speed + 0.01:
            said, used = synthesize_sentences(text, voice, faster), round(faster, 2)
        while len(said) > 1 and total(said) > fit_seconds:
            said, dropped = said[:-1], dropped + 1
    pieces = [p for _, p in said]
    # When each sentence is heard (seconds into the file): captions are timed from this.
    timeline, at = [], 0.0
    for sentence, p in said:
        timeline.append({"text": sentence, "start": round(at, 3), "end": round(at + len(p) / VOICE_RATE, 3)})
        at += len(p) / VOICE_RATE + SENTENCE_GAP
    audio = _join(pieces)
    if fit_seconds and len(audio) > fit_seconds * VOICE_RATE:
        keep = int(fit_seconds * VOICE_RATE)
        fade = min(keep, int(0.25 * VOICE_RATE))
        audio = audio[:keep].copy()
        audio[keep - fade:] *= np.linspace(1, 0, fade, dtype=np.float32)
        cut = True
        timeline = [{**t, "end": min(t["end"], fit_seconds)} for t in timeline if t["start"] < fit_seconds - 0.2]
    audio = watermark(audio, VOICE_RATE)
    _write_wav(f"{project}/{name}.wav", audio, VOICE_RATE)
    return {"voice": voice, "seconds": round(len(audio) / VOICE_RATE, 2), "speed": used, "sentences": len(pieces),
            "dropped_sentences": dropped, "cut": cut, "synth_seconds": round(time.time() - started, 2), "timeline": timeline}

VOICE_LEAD = 0.3  # a voice-over starts this many seconds into the video


def _add_voiceover(inp: dict, project: str, name: str, deadline: float) -> dict:
    """Speaks `voiceover.text` with `voiceover.voice` (watermarked), fitted to the video's length, and puts it in
    `project`/`name` as its sound (AAC). The picture is copied untouched. Never fails the render: a problem is reported
    as `error` and the video keeps no sound."""
    vo = inp.get("voiceover")
    if not isinstance(vo, dict) or not str(vo.get("text") or "").strip():
        return {}
    if deadline - time.time() < 40:
        return {"error": "There was not enough time left for the voice-over."}
    try:
        seconds = _probe(f"{project}/{name}")["seconds"]
        speed = min(1.3, max(0.7, float(vo.get("speed") or 1.0)))
        facts = speak(str(vo["text"])[:MAX_SPEECH_CHARS], str(vo.get("voice") or "af_heart"), project, "voiceover",
                      speed=speed, fit_seconds=max(1.0, seconds - VOICE_LEAD - 0.3))
        # The sound is padded and cut to exactly the video's length (-shortest with apad overshoots by ~0.3 s).
        r = _run(["ffmpeg", "-v", "error", "-y", "-i", name, "-i", "voiceover.wav", "-filter_complex",
                  f"[1:a]adelay={int(VOICE_LEAD * 1000)}:all=1,apad=whole_dur={seconds},atrim=0:{seconds}[a]",
                  "-map", "0:v:0", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-t", str(seconds),
                  "-movflags", "+faststart", "with-voice.mp4"],
                 project, max(20, int(deadline - time.time() - 20)))
        if r["exit_code"] != 0 or not os.path.isfile(f"{project}/with-voice.mp4"):
            return {"error": f"The voice-over could not be added: {r['output'][-300:]}"}
        os.replace(f"{project}/with-voice.mp4", f"{project}/{name}")
        facts.pop("timeline", None)
        return {**facts, "watermarked": True}
    except Exception as err:  # noqa: BLE001 - the video is still delivered, without sound
        return {"error": f"The voice-over failed: {type(err).__name__}: {str(err)[:300]}"}


def speech_job(inp: dict, work: str, timeout: int, progress=None) -> dict:
    """Mode "speech": text to a watermarked AAC file (.m4a, plays on every phone and browser), uploaded to upload_url.
    The finished file is checked for ARO's watermark before upload: an unmarked voice is never delivered."""
    started = time.time()
    text = str(inp.get("text") or "").strip()
    if not text:
        return {"error": "No text to speak."}
    if len(text) > MAX_SPEECH_CHARS:
        return {"error": f"The text is longer than {MAX_SPEECH_CHARS} characters."}
    if not str(inp.get("upload_url") or "").startswith("https://"):
        return {"error": "No upload link for the audio."}
    project = f"{work}/speech"
    os.makedirs(project)
    _stage(progress, "speaking")
    try:
        facts = speak(text, str(inp.get("voice") or "af_heart"), project, "speech",
                      speed=min(1.3, max(0.7, float(inp.get("speed") or 1.0))))
    except ValueError as err:
        return {"error": str(err)}
    facts.pop("timeline", None)
    subprocess.run(["chown", "-R", f"{USER}:{USER}", work], check=True)
    r = _run(["ffmpeg", "-v", "error", "-y", "-i", "speech.wav", "-c:a", "aac", "-b:a", "64k", "-ac", "1",
              "-movflags", "+faststart", "speech.m4a"], project, max(20, int(timeout - (time.time() - started))))
    out = f"{project}/speech.m4a"
    if r["exit_code"] != 0 or not os.path.isfile(out):
        return {**r, "exit_code": r["exit_code"] or 1, "output": f"The audio could not be encoded.\n{r['output']}"}
    check = detect_watermark(_read_audio(out, WM_RATE), WM_RATE)
    if not check["aro"]:
        return {"error": f"The watermark check failed (score {check['score']}), so the audio was not delivered."}
    _stage(progress, "uploading")
    _put(inp["upload_url"], out, "audio/mp4")
    size = os.path.getsize(out)
    return {"exit_code": 0, "timed_out": False, "duration_ms": int((time.time() - started) * 1000),
            "output": f"Spoke {facts['seconds']}s with {facts['voice']} ({size} bytes, watermark {check['score']}).",
            "speech": {**facts, "bytes": size, "watermark": check}}


def detect_voice_job(inp: dict, work: str, timeout: int) -> dict:
    """Mode "detect_voice": is ARO's watermark in this audio or video (`source_url`, a signed download link)? Reads
    up to the first 10 minutes."""
    started = time.time()
    if not str(inp.get("source_url") or "").startswith("https://"):
        return {"error": "No file to check."}
    path = f"{work}/check"
    _download(inp["source_url"], path, limit=200 * 1024 * 1024)
    p = subprocess.run(["ffmpeg", "-v", "error", "-t", "600", "-i", path, "-vn", "-ac", "1", "-ar", str(WM_RATE), "-f", "f32le", "-"],
                       capture_output=True, timeout=max(20, timeout - 30))
    if p.returncode != 0:
        return {"error": "The file has no sound that can be read."}
    import numpy as np
    check = detect_watermark(np.frombuffer(p.stdout, dtype=np.float32).copy(), WM_RATE)
    verdict = "ARO's watermark is in this audio." if check["aro"] else "No ARO watermark was found."
    return {"exit_code": 0, "timed_out": False, "duration_ms": int((time.time() - started) * 1000),
            "output": f"{verdict} (score {check['score']}, {check.get('bits_matched', 0)}/16 bits)", "watermark": check}


# ------------------------------------------------------------------------------------------------ ARO Sound
# A video's sound, made on the CPU with no samples and no downloads: music beds and sound effects built by code (NumPy),
# the voice-over laid on top with the music ducked under it, and the mix mastered to -14 LUFS / -1.5 dBTP (the level
# social platforms play at). Captions are timed from the voice-over's sentences. The approach (procedural beds and
# effects, ducking by about 9 dB, a loudness master, word-timed captions) follows kaomei/explainer-video (MIT); the
# code and the sounds are ARO's own. Everything is deterministic: the same video always gets the same sound.
SOUND_RATE = 48000
SOUND_BEDS = ("calm", "warm", "pulse", "bright", "drive", "deep")
SOUND_CUES = ("whoosh", "pop", "tick", "riser", "chime", "stamp", "hit")
MAX_CUES = 80
DUCK_DB = -9.0                      # the music dips this much while the voice speaks
TARGET_LUFS, TARGET_TP = -14.0, -1.5
BED_RMS, VOICE_RMS, CUE_PEAK = 0.06, 0.13, 0.35   # levels before the master (linear, full scale = 1)

# name: (beats per minute, four chords as MIDI notes (two bars each), layers and their levels, reverb seconds)
BED_PLANS = {
    "calm": (76, [[60, 64, 67, 71], [57, 60, 64, 67], [53, 57, 60, 64], [55, 59, 62, 67]], {"pad": 1.0, "arp": 0.32}, 2.2),
    "warm": (92, [[62, 66, 69, 73], [59, 62, 66, 69], [55, 59, 62, 66], [57, 61, 64, 69]],
             {"pad": 0.7, "keys": 0.6, "kick": 0.3, "hat": 0.1}, 1.6),
    "pulse": (108, [[57, 60, 64], [53, 57, 60], [60, 64, 67], [55, 59, 62]],
              {"pad": 0.7, "bass": 0.55, "kick": 0.42, "hat": 0.13}, 1.4),
    "bright": (116, [[53, 57, 60, 64], [60, 64, 67], [50, 53, 57, 60], [58, 62, 65]],
               {"pad": 0.5, "arp16": 0.4, "kick": 0.48, "clap": 0.22, "hat": 0.12}, 1.2),
    "drive": (124, [[52, 55, 59], [48, 52, 55], [55, 59, 62], [50, 54, 57]],
              {"pad": 0.5, "bass": 0.75, "kick": 0.65, "hat": 0.18, "clap": 0.28}, 1.0),
    "deep": (70, [[50, 53, 57, 64], [46, 50, 53, 60], [48, 52, 55, 62], [45, 48, 52, 59]], {"pad": 1.0, "sub": 0.55}, 2.6),
}


def _midi(n: float) -> float:
    return 440.0 * 2 ** ((n - 69) / 12)


def _ramp(n: int, attack: float, release: float):
    """A gain envelope: rises over `attack` seconds, falls over the last `release` seconds."""
    import numpy as np
    e = np.ones(n, dtype=np.float32)
    a = min(n, int(attack * SOUND_RATE))
    r = min(n - a, int(release * SOUND_RATE))
    if a:
        e[:a] = np.linspace(0, 1, a, dtype=np.float32)
    if r:
        e[n - r:] *= np.linspace(1, 0, r, dtype=np.float32)
    return e


def _decay(n: int, seconds: float):
    import numpy as np
    return np.exp(-np.arange(n, dtype=np.float32) / (seconds * SOUND_RATE)).astype(np.float32)


def _tone(freq: float, n: int, harmonics: int = 1, tilt: float = 1.0, detune: float = 0.0, phase: float = 0.0):
    """An additive tone: harmonics 1..H at 1/k^tilt (tilt 1 is saw-like, higher is darker), never above 21 kHz."""
    import numpy as np
    t = np.arange(n, dtype=np.float64) / SOUND_RATE
    f = freq * 2 ** (detune / 1200)
    out = np.zeros(n, dtype=np.float64)
    for k in range(1, harmonics + 1):
        if f * k >= SOUND_RATE * 0.44:
            break
        out += np.sin(2 * np.pi * f * k * t + phase * k) / k ** tilt
    return out.astype(np.float32)


def _sweep(f0: float, f1: float, n: int):
    """A sine gliding from f0 to f1 Hz (exponentially)."""
    import numpy as np
    f = f0 * (f1 / f0) ** (np.arange(n, dtype=np.float64) / max(1, n - 1))
    return np.sin(2 * np.pi * np.cumsum(f) / SOUND_RATE).astype(np.float32)


def _band(x, lo: float = 0.0, hi: float = 0.0):
    """Soft FFT band-pass: lo=0 is a low-pass at hi, hi=0 a high-pass at lo. Circular, so a loop stays seamless."""
    import numpy as np
    if not len(x):
        return x
    f = np.fft.rfftfreq(len(x), 1 / SOUND_RATE)
    g = np.ones_like(f)
    if lo:
        g /= np.sqrt(1 + (lo / np.maximum(f, 1e-3)) ** 4)
    if hi:
        g /= np.sqrt(1 + (f / hi) ** 4)
    return np.fft.irfft(np.fft.rfft(x) * g, len(x)).astype(np.float32)


def _moving_band(noise, lo_hz, hi_hz):
    """Noise through a band-pass that moves: lo_hz(p) / hi_hz(p) give the band at position p (0..1). Overlap-add."""
    import numpy as np
    n, hop = len(noise), 512
    win = np.hanning(2 * hop).astype(np.float32)
    out = np.zeros(n + 2 * hop, dtype=np.float32)
    padded = np.concatenate([noise, np.zeros(2 * hop, dtype=np.float32)])
    for s in range(0, n, hop):
        p = s / max(1, n)
        out[s:s + 2 * hop] += _band(padded[s:s + 2 * hop] * win, lo_hz(p), hi_hz(p))
    return out[:n]


def _peak(x, level: float = 1.0):
    import numpy as np
    m = float(np.abs(x).max()) if len(x) else 0.0
    return (x * (level / m)).astype(np.float32) if m > 0 else x


def sound_effect(kind: str, seconds: float = 0.0, seed: int = 0):
    """One effect as mono samples at SOUND_RATE, peak 1.0. `seconds` sets a riser's length."""
    import math
    import numpy as np
    rng = np.random.default_rng(7919 + seed)
    noise = lambda s: rng.standard_normal(int(s * SOUND_RATE)).astype(np.float32)
    if kind == "whoosh":      # air past the camera at a cut: a band of noise that rises and falls
        x = noise(0.5)
        out = _moving_band(x, lambda p: 250 + 1800 * math.sin(math.pi * p), lambda p: 700 + 5200 * math.sin(math.pi * p))
        return _peak(out * np.sin(np.pi * np.linspace(0, 1, len(out), dtype=np.float32)) ** 2)
    if kind == "pop":         # a figure lands: a short falling blip
        n = int(0.14 * SOUND_RATE)
        body = _sweep(950, 320, n) * _decay(n, 0.035)
        click = _band(noise(0.14), 2000, 9000) * _decay(n, 0.003) * 0.4
        return _peak(body + click)
    if kind == "tick":        # an item appears: a soft wooden tick
        n = int(0.06 * SOUND_RATE)
        return _peak(_tone(2350, n, 2, 2.0) * _decay(n, 0.01) + _band(noise(0.06), 3000, 10000) * _decay(n, 0.002) * 0.5)
    if kind == "riser":       # tension before the payoff: noise and a tone climbing together
        s = max(0.4, min(3.0, seconds or 1.2))
        x = noise(s)
        n = len(x)
        out = _moving_band(x, lambda p: 200 + 3000 * p * p, lambda p: 900 + 9000 * p * p) + _sweep(180, 720, n) * 0.25
        env = np.linspace(0, 1, n, dtype=np.float32) ** 2.2
        env[-int(0.02 * SOUND_RATE):] *= np.linspace(1, 0, int(0.02 * SOUND_RATE), dtype=np.float32)
        return _peak(out * env)
    if kind == "chime":       # the end: a bell with inharmonic partials
        n = int(2.0 * SOUND_RATE)
        out = sum(_tone(784 * r, n) * a * _decay(n, d) for r, a, d in
                  ((1.0, 1.0, 0.7), (2.0, 0.45, 0.45), (3.01, 0.22, 0.3), (4.2, 0.12, 0.2), (5.43, 0.07, 0.12)))
        return _peak(out * _ramp(n, 0.003, 0.05))
    if kind == "stamp":       # one huge word: a low thump with a short burst
        n = int(0.4 * SOUND_RATE)
        return _peak(_sweep(150, 48, n) * _decay(n, 0.09) + _band(noise(0.4), 0, 1800) * _decay(n, 0.012) * 0.6)
    if kind == "hit":         # the title: a deep, soft boom
        n = int(1.3 * SOUND_RATE)
        return _peak(_sweep(95, 42, n) * _decay(n, 0.38) + _band(noise(1.3), 120, 1600) * _decay(n, 0.09) * 0.22)
    raise ValueError(f"Unknown sound effect {kind!r}.")


def _drum(kind: str, rng):
    import numpy as np
    if kind == "kick":
        n = int(0.38 * SOUND_RATE)
        return _sweep(130, 44, n) * _decay(n, 0.11) + _band(rng.standard_normal(n).astype(np.float32), 0, 3000) * _decay(n, 0.004) * 0.3
    if kind == "hat":
        n = int(0.09 * SOUND_RATE)
        return _band(rng.standard_normal(n).astype(np.float32), 7000, 13000) * _decay(n, 0.022) * 0.8
    n = int(0.3 * SOUND_RATE)     # clap: three quick bursts and a tail
    x = _band(rng.standard_normal(n).astype(np.float32), 900, 3600)
    env = np.zeros(n, dtype=np.float32)
    for k, off in enumerate((0.0, 0.011, 0.022)):
        s = int(off * SOUND_RATE)
        env[s:] = np.maximum(env[s:], _decay(n - s, 0.006 if k < 2 else 0.07))
    return x * env


def _place(track, x, at: int) -> None:
    """Adds `x` into `track` at sample `at`, wrapping round the end (the track is a loop)."""
    n = len(track)
    for start in range(0, len(x), n):
        part = x[start:start + n]
        a = (at + start) % n
        first = min(len(part), n - a)
        track[a:a + first] += part[:first]
        if first < len(part):
            track[:len(part) - first] += part[first:]


def _bed_loop(name: str, seed: int):
    """One seamless loop of a bed (four chords, two bars each) as (harmony, drums), each stereo (2, n)."""
    import numpy as np
    bpm, chords, layers, _ = BED_PLANS[name]
    beat = 60.0 / bpm
    n = int(round(32 * beat * SOUND_RATE))
    rng = np.random.default_rng(104729 + seed)
    harm = np.zeros((2, n), dtype=np.float32)
    drums = np.zeros((2, n), dtype=np.float32)
    seg = 8 * beat
    for c, notes in enumerate(chords):
        at = int(c * seg * SOUND_RATE)
        if "pad" in layers:       # a soft, slightly detuned string-like pad, held across the two bars
            m = int((seg + 0.6) * SOUND_RATE)
            env = _ramp(m, 0.45, 0.6) * layers["pad"]
            for ch, det in ((0, -6.0), (1, 6.0)):
                voice = sum(_tone(_midi(x), m, 6, 1.6, det + 3.0 * (i % 2), phase=0.7 * i) for i, x in enumerate(notes))
                _place(harm[ch], voice * env / len(notes), at)
        root = min(notes)
        bass_note = root - 24 if root >= 52 else root - 12
        for b in range(8):
            t = int((c * seg + b * beat) * SOUND_RATE)
            if "keys" in layers and b % 2 == 0:   # a warm electric-piano chord on every other beat
                m = int(1.6 * SOUND_RATE)
                hit = sum(_tone(_midi(x + 12), m, 3, 2.2) for x in notes) / len(notes)
                for ch in (0, 1):
                    _place(harm[ch], hit * _decay(m, 0.55) * _ramp(m, 0.004, 0.1) * layers["keys"], t)
            if "bass" in layers:                  # eighth notes on the root
                m = int(beat / 2 * 0.95 * SOUND_RATE)
                note = _band(_tone(_midi(bass_note), m, 6, 1.2), 0, 900) * _ramp(m, 0.004, 0.04) * (0.55 + 0.45 * _decay(m, 0.12))
                for half in (0, 1):
                    for ch in (0, 1):
                        _place(harm[ch], note * layers["bass"], t + int(half * beat / 2 * SOUND_RATE))
            if "sub" in layers and b == 0:        # one long low note a chord
                m = int(seg * SOUND_RATE)
                for ch in (0, 1):
                    _place(harm[ch], _tone(_midi(bass_note), m) * _ramp(m, 1.2, 1.5) * layers["sub"], t)
            for arp, steps in (("arp", 2), ("arp16", 4)):
                if arp in layers:                 # broken chords an octave up, eighths or sixteenths
                    m = int(beat / steps * 1.8 * SOUND_RATE)
                    for k in range(steps):
                        x = notes[(b * steps + k) % len(notes)] + 12
                        pluck = _tone(_midi(x), m, 3, 2.5) * _decay(m, 0.16 if steps == 2 else 0.08) * _ramp(m, 0.003, 0.03)
                        pan = 0.35 + 0.3 * ((b * steps + k) % 3) / 2
                        _place(harm[0], pluck * layers[arp] * (1 - pan) * 2, t + int(k * beat / steps * SOUND_RATE))
                        _place(harm[1], pluck * layers[arp] * pan * 2, t + int(k * beat / steps * SOUND_RATE))
            four = name in ("pulse", "bright", "drive")
            if "kick" in layers and (four or b % 4 in (0, 2)) and not (name == "warm" and b % 4 == 2 and c % 2):
                k = _drum("kick", rng) * layers["kick"]
                _place(drums[0], k, t)
                _place(drums[1], k, t)
            if "hat" in layers:                   # off-beat hats
                h = _drum("hat", rng) * layers["hat"]
                off = t + int(beat / 2 * SOUND_RATE)
                _place(drums[0], h * 0.8, off)
                _place(drums[1], h * 1.2, off)
            if "clap" in layers and b % 2 == 1:
                cl = _drum("clap", rng) * layers["clap"]
                _place(drums[0], cl, t)
                _place(drums[1], cl, t)
    # A room: circular convolution with a decaying, darkened noise tail (seamless across the loop).
    rt = BED_PLANS[name][3]
    tail = int(min(n - 1, rt * SOUND_RATE))
    for ch in (0, 1):
        ir = np.zeros(n, dtype=np.float32)
        ir[:tail] = _band(rng.standard_normal(tail).astype(np.float32), 0, 5000) * np.exp(-6.9 * np.arange(tail) / tail)
        ir = ir / (np.sqrt((ir ** 2).sum()) + 1e-9)
        wet = np.fft.irfft(np.fft.rfft(harm[ch]) * np.fft.rfft(ir), n).astype(np.float32)
        harm[ch] = _band(harm[ch] + 0.45 * wet, 40, 9000)
    return harm, drums


def music_bed(name: str, seconds: float, seed: int = 0):
    """A bed `seconds` long, stereo (2, n) at SOUND_RATE: the loop repeated, drums in after two bars, faded at both
    ends, at BED_RMS."""
    import numpy as np
    if name not in BED_PLANS:
        raise ValueError(f"Unknown music bed {name!r}.")
    n = int(seconds * SOUND_RATE)
    harm, drums = _bed_loop(name, seed)
    reps = -(-n // harm.shape[1])
    harm = np.tile(harm, (1, reps))[:, :n]
    drums = np.tile(drums, (1, reps))[:, :n]
    bars2 = int(8 * 60.0 / BED_PLANS[name][0] * SOUND_RATE)
    if seconds > 8 and bars2 < n:            # the drums come in after two bars (on a short video, at once)
        gate = np.ones(n, dtype=np.float32)
        gate[:bars2] = 0
        gate[bars2:bars2 + 2400] = np.linspace(0, 1, min(2400, n - bars2), dtype=np.float32)
        drums = drums * gate
    out = harm + drums
    out *= _ramp(n, min(0.8, seconds / 6), min(2.0, seconds / 4))
    rms = float(np.sqrt((out ** 2).mean())) or 1.0
    return (out * (BED_RMS / rms)).astype(np.float32)


def _duck_gain(voice, n: int):
    """The music's gain while the voice speaks: DUCK_DB under speech, 1.0 elsewhere, moving in about 40 ms and out
    over about 350 ms, and starting to dip 30 ms before each word."""
    import numpy as np
    hop = SOUND_RATE // 100
    frames = -(-n // hop)
    v = np.zeros(frames * hop, dtype=np.float32)
    v[:min(len(voice), len(v))] = voice[:len(v)]
    rms = np.sqrt((v.reshape(frames, hop) ** 2).mean(axis=1))
    loud = rms[rms > 1e-4]
    thresh = 0.25 * float(np.sqrt((loud ** 2).mean())) if len(loud) else 1.0
    target = np.where(rms > thresh, 10 ** (DUCK_DB / 20), 1.0)
    target = np.concatenate([target[3:], np.ones(3)])           # look ahead 30 ms
    g = np.empty(frames, dtype=np.float32)
    cur = 1.0
    for i, want in enumerate(target):
        cur += (want - cur) * (0.25 if want < cur else 0.03)       # ~40 ms down, ~350 ms back up
        g[i] = cur
    return np.repeat(g, hop)[:n]


def _loudnorm(project: str, src: str, dest: str, timeout: int) -> dict:
    """Two-pass FFmpeg loudness master to TARGET_LUFS / TARGET_TP (linear gain, so the dynamics are kept)."""
    f = f"loudnorm=I={TARGET_LUFS}:TP={TARGET_TP}:LRA=11:print_format=json"
    first = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", src, "-af", f, "-f", "null", "-"], cwd=project,
                           capture_output=True, text=True, timeout=timeout)
    m = json.loads(first.stderr[first.stderr.rfind("{"):first.stderr.rfind("}") + 1])
    second = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-y", "-i", src, "-af",
                             f + f":measured_I={m['input_i']}:measured_TP={m['input_tp']}:measured_LRA={m['input_lra']}"
                             f":measured_thresh={m['input_thresh']}:offset={m['target_offset']}:linear=true",
                             "-ar", str(SOUND_RATE), "-c:a", "pcm_s16le", dest], cwd=project, capture_output=True, text=True, timeout=timeout)
    if second.returncode != 0:
        raise RuntimeError(second.stderr[-300:])
    out = json.loads(second.stderr[second.stderr.rfind("{"):second.stderr.rfind("}") + 1])
    return {"lufs": round(float(out["output_i"]), 1), "true_peak": round(float(out["output_tp"]), 1)}


def mix_sound(project: str, seconds: float, voice_wav: str = "", voice_at: float = 0.0, bed: str = "", cues: list = (),
              seed: int = 0, bed_gain: float = 1.0) -> dict:
    """Builds the video's sound in `project`/sound.wav: the bed, the effects and the voice (placed at `voice_at`
    seconds), the bed ducked under the voice, mastered. Returns what is in it."""
    import numpy as np
    n = int(round(seconds * SOUND_RATE))
    mix = np.zeros((2, n), dtype=np.float32)
    facts: dict = {"seconds": round(seconds, 2)}
    voice = np.zeros(0, dtype=np.float32)
    if voice_wav:
        v = _read_audio(f"{project}/{voice_wav}", SOUND_RATE)
        rms = float(np.sqrt((v[np.abs(v) > 1e-3] ** 2).mean())) if (np.abs(v) > 1e-3).any() else 1.0
        start = int(voice_at * SOUND_RATE)
        voice = np.zeros(n, dtype=np.float32)
        part = v[:max(0, n - start)] * (VOICE_RMS / rms)
        voice[start:start + len(part)] = part
    if bed:
        music = music_bed(bed, seconds, seed) * bed_gain
        if len(voice):
            music = music * _duck_gain(voice, n)
            facts["ducking_db"] = DUCK_DB
        mix += music
        facts["music"] = bed
    placed = 0
    for cue in list(cues)[:MAX_CUES]:
        kind, at = cue.get("kind"), float(cue.get("at", 0))
        if kind not in SOUND_CUES or not 0 <= at < seconds:
            continue
        fx = sound_effect(kind, float(cue.get("seconds") or 0), seed + placed) * CUE_PEAK * min(1.0, max(0.1, float(cue.get("gain", 1))))
        if kind == "riser":                        # a riser ends on its mark
            at = max(0.0, at - len(fx) / SOUND_RATE)
        s = int(at * SOUND_RATE)
        part = fx[:max(0, n - s)]
        pan = float(cue.get("pan", 0))
        mix[0, s:s + len(part)] += part * (1 - max(0.0, pan))
        mix[1, s:s + len(part)] += part * (1 + min(0.0, pan))
        placed += 1
    if placed:
        facts["effects"] = placed
    if len(voice):
        mix += voice
        facts["voice"] = True
    peak = float(np.abs(mix).max()) or 1.0
    if peak > 0.98:                                # headroom before the master; loudnorm sets the final level
        mix *= 0.98 / peak
    pcm = (np.clip(mix.T, -1, 1) * 32767).astype("<i2")
    import wave
    with wave.open(f"{project}/sound-raw.wav", "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SOUND_RATE)
        w.writeframes(pcm.tobytes())
    facts.update(_loudnorm(project, "sound-raw.wav", "sound.wav", 120))
    return facts


# Captions: each sentence's words get times in proportion to their length (letters, plus a pause after a comma), within
# the sentence's exact start and end from the voice. Then they are grouped into short lines the viewer reads at a glance.
CAPTION_LIMITS = {"16:9": (7, 42, 24), "9:16": (4, 24, 14), "1:1": (5, 30, 17)}   # words, characters, CJK characters a line
_CJK = re.compile(r"[぀-ヿ㐀-鿿가-힯豈-﫿]")


def _caption_tokens(sentence: str) -> list:
    """The words of a sentence (CJK text: each character), keeping their punctuation."""
    out = []
    for w in sentence.split():
        if _CJK.search(w):
            buf = ""
            for ch in w:
                if _CJK.match(ch):
                    if buf:
                        out.append(buf)
                    buf = ch
                else:
                    buf += ch
            if buf:
                out.append(buf)
        else:
            out.append(w)
    return out


def word_times(timeline: list, offset: float = 0.0) -> list:
    """[{w, start, end}] for every word of a voice timeline (sentences with start and end), shifted by `offset`."""
    words = []
    for si, s in enumerate(timeline):
        toks = _caption_tokens(str(s.get("text") or ""))
        if not toks:
            continue
        weights = []
        for i, tok in enumerate(toks):
            core = re.sub(r"[^\w]", "", tok)
            pause = 2.5 if i and re.search(r"[,;:—–，、；：]$", toks[i - 1]) else 0.0
            weights.append((pause, (3.0 if _CJK.search(tok) else max(1, len(core)) + 1.2)))
        total = sum(p + w for p, w in weights)
        span = max(0.05, float(s["end"]) - float(s["start"]))
        at = float(s["start"])
        for tok, (pause, w) in zip(toks, weights):
            at += span * pause / total
            dur = span * w / total
            words.append({"w": tok, "start": round(at + offset, 3), "end": round(at + dur + offset, 3), "s": si})
            at += dur
    return words


def caption_lines(words: list, aspect: str, seconds: float) -> list:
    """Words grouped into caption lines: [{start, end, words: [{w, at}]}], `at` relative to the line's start. A line
    never spans two sentences; it breaks at a comma where it can, and a long clause is cut into even lines."""
    max_words, max_chars, max_cjk = CAPTION_LIMITS.get(aspect, CAPTION_LIMITS["16:9"])

    def fits(ws: list) -> bool:
        if any(_CJK.search(w["w"]) for w in ws):
            return len(ws) <= max_cjk and sum(len(w["w"]) for w in ws) <= max_cjk + 2
        return len(ws) <= max_words and sum(len(w["w"]) + 1 for w in ws) - 1 <= max_chars

    def even(ws: list) -> list:
        for parts in range(1, len(ws) + 1):
            size = -(-len(ws) // parts)
            pieces = [ws[i:i + size] for i in range(0, len(ws), size)]
            if all(fits(p) for p in pieces):
                return pieces
        return [[w] for w in ws]

    sentences: dict = {}
    for w in words:
        sentences.setdefault(w.get("s", 0), []).append(w)
    lines = []
    for sent in sentences.values():
        clauses, cur = [], []
        for w in sent:
            cur.append(w)
            if re.search(r"[,;:—–，、；：]$", w["w"]):
                clauses.append(cur)
                cur = []
        if cur:
            clauses.append(cur)
        merged: list = []
        for c in clauses:      # a clause of one or two words joins its neighbour when the line still fits
            if merged and (len(c) < 3 or len(merged[-1]) < 3) and fits(merged[-1] + c):
                merged[-1] = merged[-1] + c
            else:
                merged.append(c)
        for c in merged:
            lines += even(c)
    out = []
    for k, line in enumerate(lines):
        start = max(0.0, line[0]["start"] - 0.06)
        if out:
            start = max(start, out[-1]["end"])
        nxt = lines[k + 1][0]["start"] - 0.06 if k + 1 < len(lines) else seconds
        end = min(seconds, max(line[-1]["end"] + 0.4, start + 0.6), max(start + 0.3, nxt))
        if end - start < 0.2:
            continue
        out.append({"start": round(start, 2), "end": round(end, 2),
                    "words": [{"w": w["w"], "at": round(max(0.0, w["start"] - start), 2)} for w in line]})
    return out


CAPTION_MARK = "<!--aro:captions-->"


def add_captions(html: str, lines: list) -> tuple:
    """Puts the caption lines into the composition as timed clips (track 1, above the scenes). Each word turns from
    muted to full colour as it is spoken. Returns (html, lines added); a composition without the mark is left as is."""
    import html as htmllib
    if CAPTION_MARK not in html or not lines:
        return html, 0
    clips = []
    for line in lines:
        words = ""
        for i, w in enumerate(line["words"]):
            # CJK characters sit side by side; other words are spaced.
            gap = "" if not i or (_CJK.match(w["w"]) and _CJK.search(line["words"][i - 1]["w"])) else " "
            words += f'{gap}<span class="cw" style="animation-delay:{w["at"]}s">{htmllib.escape(w["w"])}</span>'
        clips.append(f'<div class="clip cap" data-start="{line["start"]}" data-duration="{round(line["end"] - line["start"], 2)}" '
                     f'data-track-index="1">{words}</div>')
    html = html.replace(CAPTION_MARK, "\n    ".join(clips), 1)
    html = html.replace('<div id="root" ', '<div id="root" class="has-cap" ', 1)
    return html, len(clips)


# Frame check: before the render, each scene is opened in Chromium at the moment its motion has settled (and with the
# widest caption that plays over it) and measured. Text outside the frame is shrunk to fit; text that overlaps other
# text or the captions makes the scene's block smaller and moves it up. Up to three passes; what is left is reported.
FRAME_CHECK_JS = r"""
(cfg) => {
  const root = document.getElementById('root');
  const W = root.offsetWidth, H = root.offsetHeight;
  const beats = [...root.querySelectorAll(':scope > section.beat')];
  const caps = [...root.querySelectorAll(':scope > .cap')];
  const all = [...beats, ...caps];
  const TEXT = '.display, .sub, .label, .items li, .blabel, .bval, .count';
  let id = 0;
  document.querySelectorAll(TEXT + ', .cap').forEach((el) => { if (!el.dataset.qa) el.dataset.qa = String(++id); });
  const box = (el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    const b = r.getBoundingClientRect();
    return b.width > 0 && b.height > 0 ? { l: b.left, t: b.top, r: b.right, b: b.bottom } : null;
  };
  const area = (a) => Math.max(0, a.r - a.l) * Math.max(0, a.b - a.t);
  const inter = (a, b) => Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
  const settle = (el, s) => {
    root.offsetHeight;
    for (const a of el.getAnimations({ subtree: true })) { a.pause(); a.currentTime = s * 1000; }
  };
  const opacityOf = (el) => { let o = 1; for (let e = el; e && e !== root; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; };
  const issues = [];
  beats.forEach((sec, i) => {
    const start = Number(sec.dataset.start), dur = Number(sec.dataset.duration);
    const s = Math.max(0.5, Math.min(dur - 0.4, 2.8));
    let cap = null;
    for (const c of caps) {
      const cs = Number(c.dataset.start), ce = cs + Number(c.dataset.duration);
      if (cs < start + dur && ce > start && (!cap || c.textContent.length > cap.textContent.length)) cap = c;
    }
    for (const el of all) el.style.display = (el === sec || el === cap) ? '' : 'none';
    settle(sec, s);
    if (cap) settle(cap, 60);
    const texts = [...sec.querySelectorAll(TEXT)].map((el) => ({ el, b: box(el) })).filter((x) => x.b && opacityOf(x.el) > 0.05);
    if (!texts.length) issues.push({ beat: i, kind: 'blank' });
    for (const x of texts) {
      const over = Math.max(-x.b.l, -x.b.t, x.b.r - W, x.b.b - H);
      if (over > 2) {
        const fit = Math.min((W - 2 * cfg.margin) / (x.b.r - x.b.l), (H - 2 * cfg.margin) / (x.b.b - x.b.t), 1);
        issues.push({ beat: i, kind: 'outside', qa: x.el.dataset.qa, over: Math.round(over), fit });
      }
    }
    for (let a = 0; a < texts.length; a++) for (let b = a + 1; b < texts.length; b++) {
      const A = texts[a], B = texts[b];
      if (A.el.contains(B.el) || B.el.contains(A.el)) continue;
      const ov = inter(A.b, B.b) / Math.max(1, Math.min(area(A.b), area(B.b)));
      if (ov > 0.32) issues.push({ beat: i, kind: 'overlap', qa: [A.el.dataset.qa, B.el.dataset.qa], ratio: Math.round(ov * 100) / 100 });
    }
    const cb = cap && box(cap);
    if (cb) {
      let lift = 0;
      for (const x of texts) if (inter(x.b, cb) > 0) lift = Math.max(lift, x.b.b - cb.t);
      if (lift > 0) issues.push({ beat: i, kind: 'caption', lift: Math.round(lift) });
    }
  });
  for (const el of all) el.style.display = '';
  return { issues, beats: beats.length, captions: caps.length, width: W, height: H };
}
"""

FRAME_FIX_JS = r"""
(issues) => {
  const root = document.getElementById('root');
  const beats = [...root.querySelectorAll(':scope > section.beat')];
  let fixed = 0;
  for (const it of issues) {
    const sec = beats[it.beat];
    if (!sec) continue;
    if (it.kind === 'outside') {
      const el = sec.querySelector(`[data-qa="${it.qa}"]`);
      if (!el) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      const orig = Number(el.dataset.qaOrig || size);
      el.dataset.qaOrig = String(orig);
      const next = Math.max(orig * 0.4, Math.floor(size * Math.min(0.92, it.fit * 0.96)));
      if (next < size) { el.style.fontSize = next + 'px'; fixed++; }
    } else if (it.kind === 'overlap' || it.kind === 'caption') {
      const stack = sec.querySelector('.stack');
      if (!stack) continue;
      const k = Number(stack.dataset.qaScale || 1);
      if (k > 0.73) {
        const nk = Math.round(k * 0.9 * 100) / 100;
        stack.dataset.qaScale = String(nk);
        stack.style.transform = `scale(${nk})`;
        stack.style.transformOrigin = 'center';
        fixed++;
      }
      if (it.kind === 'caption') {
        const pad = parseFloat(getComputedStyle(sec).paddingBottom) || 0;
        sec.style.paddingBottom = Math.round(pad + it.lift + 24) + 'px';
        fixed++;
      }
    }
  }
  return fixed;
}
"""

FRAME_CLEAN_JS = r"""
() => {
  document.querySelectorAll('[data-qa], [data-qa-orig], [data-qa-scale]').forEach((el) => {
    delete el.dataset.qa; delete el.dataset.qaOrig; delete el.dataset.qaScale;
  });
  return '<!doctype html>\n' + document.documentElement.outerHTML + '\n';
}
"""

FRAME_PASSES = 3


def check_frames(project: str, deadline: float) -> dict:
    """Checks (and where it can, fixes) `project`/index.html before the render. Rewrites the file only when something
    was fixed. Never fails the render: a problem with the check itself is reported as `error`."""
    if deadline - time.time() < 30:
        return {"error": "There was not enough time left for the frame check."}
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=_headless_shell())
            with open(f"{project}/index.html", encoding="utf-8") as f:
                html = f.read()
            w = int((re.search(r'data-width="(\d+)"', html) or [0, 1920])[1])
            h = int((re.search(r'data-height="(\d+)"', html) or [0, 1080])[1])
            page = browser.new_page(viewport={"width": w, "height": h})
            page.goto(f"file://{project}/index.html")
            page.evaluate("document.fonts.ready.then(() => true)")
            cfg = {"margin": round(min(w, h) * 0.02)}
            found, fixed, passes = [], 0, 0
            report = page.evaluate(FRAME_CHECK_JS, cfg)
            while report["issues"] and passes < FRAME_PASSES:
                if passes == 0:
                    found = report["issues"]
                passes += 1
                done = page.evaluate(FRAME_FIX_JS, report["issues"])
                if not done:
                    break
                fixed += done
                report = page.evaluate(FRAME_CHECK_JS, cfg)
            if fixed:
                with open(f"{project}/index.html", "w", encoding="utf-8") as f:
                    f.write(page.evaluate(FRAME_CLEAN_JS))
            browser.close()
        return {"scenes": report["beats"], "captions": report["captions"], "found": len(found), "fixes": fixed, "passes": passes,
                "left": [{k: v for k, v in i.items() if k in ("beat", "kind")} for i in report["issues"]][:20]}
    except Exception as err:  # noqa: BLE001 - the render goes on unchecked
        return {"error": f"The frame check failed: {type(err).__name__}: {str(err)[:300]}"}


def _blank_scenes(project: str, name: str, scenes: list) -> list:
    """After the render: the scenes whose settled frame shows nothing but the background (no text or shapes)."""
    import numpy as np
    blank = []
    for i, (start, dur) in enumerate(scenes):
        at = start + max(0.5, min(dur - 0.4, 2.8))
        p = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{at:.2f}", "-i", name, "-frames:v", "1", "-vf", "scale=240:-2,format=gray",
                            "-f", "rawvideo", "-"], cwd=project, capture_output=True, timeout=30)
        px = np.frombuffer(p.stdout, dtype=np.uint8).astype(np.int16)
        if not len(px):
            continue
        if float((np.abs(px - np.median(px)) > 40).mean()) < 0.002:
            blank.append(i)
    return blank


def _embed_fonts(html: str, project: str) -> tuple:
    """Declare every baked-in font family the composition names, with its files beside the page, so HyperFrames finds
    the faces already declared and never fetches Google Fonts. Returns (html, families embedded). Without the baked
    fonts (an older image) the page is left as it is and HyperFrames fetches them itself."""
    import re
    try:
        with open(f"{FONTS_DIR}/index.json", encoding="utf-8") as f:
            index = json.load(f)
    except (OSError, ValueError):
        return html, []
    named = {name.strip().strip("'\"").lower() for stack in re.findall(r"font-family\s*:\s*([^;}<]+)", html)
             for name in stack.split(",")}
    ids = sorted({index[n] for n in named if n in index})
    if not ids:
        return html, []
    os.makedirs(f"{project}/aro-fonts", exist_ok=True)
    css = []
    for fid in ids:
        folder = f"{FONTS_DIR}/{fid}"
        for name in os.listdir(folder):
            if name.endswith(".woff2"):
                shutil.copy(f"{folder}/{name}", f"{project}/aro-fonts/{name}")
        with open(f"{folder}/face.css", encoding="utf-8") as f:
            css.append(f.read())
    tag = '<style data-aro-fonts="true">\n' + "".join(css) + "</style>"
    at = html.lower().find("<head>")
    html = html[:at + 6] + tag + html[at + 6:] if at >= 0 else tag + html
    return html, ids


def _speak_for_video(inp: dict, project: str, seconds: float, deadline: float) -> dict:
    """Speaks the voice-over before the render (so the captions can follow it) into `project`/voiceover.wav."""
    vo = inp.get("voiceover")
    if not isinstance(vo, dict) or not str(vo.get("text") or "").strip():
        return {}
    if deadline - time.time() < 60:
        return {"error": "There was not enough time left for the voice-over."}
    try:
        speed = min(1.3, max(0.7, float(vo.get("speed") or 1.0)))
        return {**speak(str(vo["text"])[:MAX_SPEECH_CHARS], str(vo.get("voice") or "af_heart"), project, "voiceover",
                        speed=speed, fit_seconds=max(1.0, seconds - VOICE_LEAD - 0.3)), "watermarked": True}
    except Exception as err:  # noqa: BLE001 - the video is still delivered, without the voice
        return {"error": f"The voice-over failed: {type(err).__name__}: {str(err)[:300]}"}


def _mark_mix(path: str) -> None:
    """Puts ARO's AudioSeal mark on a finished stereo mix (16-bit WAV at SOUND_RATE). The voice-over is marked when it is
    spoken, but the detector listens to the whole track, and the music before and after the voice carries no mark; so
    the mark is computed on the mono mix and added to both channels, and every part of the soundtrack carries it."""
    import numpy as np
    import wave
    with wave.open(path) as w:
        ch, rate = w.getnchannels(), w.getframerate()
        x = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32).reshape(-1, ch) / 32767
    mono = x.mean(axis=1)
    mark = watermark(mono, rate) - np.clip(mono, -1.0, 1.0)
    out = np.clip(x + mark[:, None], -1.0, 1.0)
    with wave.open(path, "wb") as w:
        w.setnchannels(ch)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes((out * 32767).astype("<i2").tobytes())


def _add_sound(inp: dict, project: str, name: str, voice: dict, deadline: float) -> dict:
    """Mixes the bed, the effects and the spoken voice-over (mix_sound) and puts the result in `project`/`name` as its
    sound (AAC 48 kHz stereo); the picture is copied untouched. With a voice-over, the whole mix is marked (_mark_mix)
    and the mark is checked in it: if it is not found, the music is turned down, and if it is still not found the voice
    is delivered alone. Never fails the render: a problem is reported as `error`."""
    sound = inp.get("sound") if isinstance(inp.get("sound"), dict) else {}
    if deadline - time.time() < 40:
        return {"error": "There was not enough time left to mix the sound."}
    try:
        seconds = _probe(f"{project}/{name}")["seconds"]
        bed = sound.get("music") if sound.get("music") in SOUND_BEDS else ""
        cues = [c for c in (sound.get("cues") or []) if isinstance(c, dict)] if isinstance(sound.get("cues"), list) else []
        seed = int(sound.get("seed") or 0) % 1_000_000
        spoken = bool(voice) and not voice.get("error") and os.path.isfile(f"{project}/voiceover.wav")
        if not bed and not cues and not spoken:
            return {}
        check = None
        for gain in (1.0, 0.5, 0.0):
            facts = mix_sound(project, seconds, "voiceover.wav" if spoken else "", VOICE_LEAD, bed if gain else "",
                              cues if gain else [], seed, bed_gain=gain or 1.0)
            if not spoken:
                break
            if gain and (bed or cues):
                _mark_mix(f"{project}/sound.wav")
            check = detect_watermark(_read_audio(f"{project}/sound.wav", WM_RATE), WM_RATE)
            if check["aro"] or not (bed or cues):
                break
        if check is not None:
            facts["watermark"] = {"aro": bool(check["aro"]), "score": check["score"]}
        r = _run(["ffmpeg", "-v", "error", "-y", "-i", name, "-i", "sound.wav", "-map", "0:v:0", "-map", "1:a",
                  "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", str(SOUND_RATE), "-t", str(seconds),
                  "-movflags", "+faststart", "with-sound.mp4"], project, max(20, int(deadline - time.time() - 20)))
        if r["exit_code"] != 0 or not os.path.isfile(f"{project}/with-sound.mp4"):
            return {"error": f"The sound could not be added: {r['output'][-300:]}"}
        os.replace(f"{project}/with-sound.mp4", f"{project}/{name}")
        return facts
    except Exception as err:  # noqa: BLE001 - the video is still delivered, without sound
        return {"error": f"The sound failed: {type(err).__name__}: {str(err)[:300]}"}


def _composition_facts(html: str) -> tuple:
    """(aspect, seconds, [(start, duration) of each scene]) from an ARO composition."""
    w = int((re.search(r'data-width="(\d+)"', html) or [0, 1920])[1])
    h = int((re.search(r'data-height="(\d+)"', html) or [0, 1080])[1])
    aspect = "9:16" if h > w else "1:1" if h == w else "16:9"
    root = re.search(r'id="root"[^>]*data-duration="([\d.]+)"', html)
    scenes = [(float(a), float(b)) for a, b in re.findall(r'<section[^>]*class="clip beat[^"]*" data-start="([\d.]+)" data-duration="([\d.]+)"', html)]
    return aspect, float(root[1]) if root else sum(d for _, d in scenes), scenes


def render_video(inp: dict, work: str, timeout: int, progress=None) -> dict:
    started = time.time()
    html = str(inp.get("html") or "")
    if not html.strip() or len(html.encode("utf-8")) > MAX_HTML_BYTES:
        return {"error": "The video composition is missing or too large."}
    if not str(inp.get("upload_url") or "").startswith("https://"):
        return {"error": "No upload link for the video."}
    quality = inp.get("quality") if inp.get("quality") in ("draft", "standard", "high") else "standard"
    fps = inp.get("fps") if inp.get("fps") in (24, 25, 30, 60) else 30
    project = f"{work}/video"
    os.makedirs(project)
    html, fonts = _embed_fonts(html, project)
    aspect, total, scenes = _composition_facts(html)
    # ARO Sound (input `sound`): the voice is spoken before the render, so the captions can follow it.
    sound = inp.get("sound") if isinstance(inp.get("sound"), dict) else None
    voiceover = captions = None
    if sound is not None and inp.get("voiceover"):
        _stage(progress, "voice-over")
        voiceover = _speak_for_video(inp, project, total, started + timeout - 150)
        timeline = voiceover.pop("timeline", None) or []
        if sound.get("captions") and timeline:
            html, n = add_captions(html, caption_lines(word_times(timeline, VOICE_LEAD), aspect, total))
            captions = {"lines": n}
    with open(f"{project}/index.html", "w", encoding="utf-8") as f:
        f.write(html)
    _stage(progress, "checking the frames")
    frames = check_frames(project, started + timeout - 120)
    subprocess.run(["chown", "-R", f"{USER}:{USER}", work], check=True)
    _stage(progress, "rendering")
    env = {**NO_TELEMETRY, "HYPERFRAMES_BROWSER_PATH": _headless_shell(), "HYPERFRAMES_FFMPEG_PATH": shutil.which("ffmpeg") or "ffmpeg"}
    r = _run([f"{HYPERFRAMES_DIR}/node_modules/.bin/hyperframes", "render", "--output", "out.mp4", "--quality", quality,
              "--fps", str(fps), "--quiet"], project, timeout, env)
    out = f"{project}/out.mp4"
    if r["exit_code"] != 0 or not os.path.isfile(out):
        return {**r, "exit_code": r["exit_code"] or 1, "output": f"The video did not render.\n{r['output']}"}
    if scenes and "error" not in frames:
        try:
            frames["blank"] = _blank_scenes(project, "out.mp4", scenes)
        except Exception:  # noqa: BLE001 - a report, not a gate
            pass
    audio = None
    if sound is not None:
        _stage(progress, "mixing the sound")
        audio = _add_sound(inp, project, "out.mp4", voiceover or {}, started + timeout - 60)
        if voiceover and not voiceover.get("error") and (audio or {}).get("error"):
            voiceover = {"error": audio["error"]}
    elif inp.get("voiceover"):
        _stage(progress, "voice-over")
        voiceover = _add_voiceover(inp, project, "out.mp4", started + timeout - 60)
    # Motion design is flat graphics and type: x264's animation tuning keeps edges crisp at a smaller size.
    compression, tape = _finish_look(inp, project, fps, "animation", started + timeout - 30, progress)
    size = os.path.getsize(out)
    if size > MAX_VIDEO_BYTES:
        return {**r, "exit_code": 1, "output": "The rendered video is larger than 50 MB."}
    facts = _probe(out)
    _stage(progress, "uploading")
    _put(inp["upload_url"], out, "video/mp4")
    poster = False
    if str(inp.get("poster_upload_url") or "").startswith("https://"):
        at = min(max(0.5, facts["seconds"] * 0.15), max(0.0, facts["seconds"] - 0.1))
        jpg = f"{project}/poster.jpg"
        p = subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", str(at), "-i", out, "-frames:v", "1", "-q:v", "3", jpg], timeout=60)
        if p.returncode == 0 and os.path.isfile(jpg):
            _put(inp["poster_upload_url"], jpg, "image/jpeg")
            poster = True
    return {**r, "output": f"Rendered and uploaded {facts['seconds']}s at {facts['width']}x{facts['height']} ({size} bytes).",
            "video": {**facts, "bytes": size, "fps": fps, "poster": poster, "fonts": fonts, "compression": compression, "frames": frames,
                      **({"tape": tape} if tape is not None else {}),
                      **({"voiceover": voiceover} if voiceover is not None else {}),
                      **({"sound": audio} if audio is not None else {}),
                      **({"captions": captions} if captions is not None else {})}}


# ------------------------------------------------------------------------------------------------ ARO showcase films
# A 3D model (GLB) filmed like a car advert: the wheels are found and rigged in the page, the car drives on an asphalt road
# under a real HDRI sky, or turns on a studio turntable. Brought in from ARO 3D Studio (aro_studio/video/showcase.py and
# aro_studio/vehicles/autorig.py). three.js (MIT) draws it in headless Chromium (SwiftShader, CPU), FFmpeg encodes it.
# Every frame is a pure function of time, so a long film is split into chunks on several workers and joined (join_video).
SHOWCASE_DIR = os.environ.get("ARO_SHOWCASE_DIR", "/opt/aro-showcase")  # showcase.html (infra/sandbox/showcase/)
THREE_DIR = os.environ.get("ARO_THREE_DIR", "/opt/three/node_modules/three")
THREE_PATHS = ("build", "examples/jsm/loaders", "examples/jsm/libs", "examples/jsm/utils", "examples/jsm/exporters",
               "examples/jsm/postprocessing", "examples/jsm/shaders", "examples/jsm/lights")
SHOWCASE_STYLES = ("sunset", "day", "night", "studio")
SHOWCASE_MAX_FRAMES = 60 * 60
# ARO's own vehicles, baked into the image (image/Dockerfile): a film of "a sports car at sunset" needs no model from the user.
SHOWCASE_LIBRARY = {
    "concept_car": {"file": "concept_car.glb", "credit": "Car Concept by Eric Chadwick, (c) Darmstadt Graphics Group GmbH, "
                    "CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), from the Khronos glTF Sample Assets"},
}
SHOWCASE_LAUNCH = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--use-gl=angle"]


def _showcase_config(inp: dict) -> dict:
    def text(key: str, default: str = "") -> str:
        return str(inp.get(key) if inp.get(key) is not None else default)[:80]
    w, h = int(inp.get("width") or 1920), int(inp.get("height") or 1080)
    if not (320 <= w <= 3840 and 320 <= h <= 3840) or w % 2 or h % 2:
        raise ValueError("width and height must be even and between 320 and 3840")
    fps = int(inp.get("fps") or 30)
    seconds = float(inp.get("seconds") or 8)
    if fps not in (24, 25, 30, 60) or not 2 <= seconds <= 60 or seconds * fps > SHOWCASE_MAX_FRAMES:
        raise ValueError("fps must be 24, 25, 30 or 60 and the film 2-60 seconds")
    return {
        "width": w, "height": h, "fps": fps, "seconds": seconds,
        "motion": inp.get("motion") if inp.get("motion") in ("auto", "drive", "turntable") else "auto",
        "camera": inp.get("camera") if inp.get("camera") in ("track", "side", "chase", "cuts") else "track",
        "scene": inp.get("scene") if inp.get("scene") in ("road", "city") else "road",
        "shot_seconds": min(4.0, max(1.5, float(inp.get("shot_seconds") or 2.4))),
        "style": inp.get("style") if inp.get("style") in SHOWCASE_STYLES else "sunset",
        "forward": inp.get("forward") if inp.get("forward") in ("auto", "+z", "-z") else "auto",
        "length_m": float(inp.get("length_m") or 0) if 0 <= float(inp.get("length_m") or 0) <= 40 else 0,
        "speed": min(40.0, max(2.0, float(inp.get("speed_mps") or 11))),
        "bloom": bool(inp.get("bloom", True)), "rig": inp.get("rig", True) is not False, "debug": bool(inp.get("debug")), "debug_nospin": bool(inp.get("debug_nospin")),
        "paint": inp.get("paint") if isinstance(inp.get("paint"), str) and re.fullmatch(r"#[0-9a-fA-F]{6}", inp.get("paint")) else "",
        "title": text("title"), "subtitle": text("subtitle"), "endMark": text("end_mark", "ARO 3D 1.0"),
        "endTag": text("end_tag", "Made with ARO 3D"), "label": text("label", "Made with ARO 3D"),
    }


def _showcase_stage(project: str, cfg: dict) -> None:
    """The page, the model, three.js and the HDRI/textures the look needs, in one private folder served on 127.0.0.1."""
    with open(f"{SHOWCASE_DIR}/showcase.html", encoding="utf-8") as f:
        page = f.read()
    # JSON inside <script type="application/json">: escape "<" so no text can close the tag
    page = page.replace("__ARO_CONFIG__", json.dumps(cfg).replace("<", "\\u003c"))
    with open(f"{project}/index.html", "w", encoding="utf-8") as f:
        f.write(page)
    for rel in THREE_PATHS:
        shutil.copytree(f"{THREE_DIR}/{rel}", f"{project}/three/{rel}", dirs_exist_ok=True)
    os.makedirs(f"{project}/assets/hdri")
    env = {"studio": "studio"}.get(cfg["style"], cfg["style"])
    shutil.copy(f"{ASSETS_DIR}/hdri/{env}.hdr", f"{project}/assets/hdri/{env}.hdr")
    for tex in ("asphalt", "grass", "ground", "concrete"):
        if os.path.isdir(f"{ASSETS_DIR}/textures/{tex}"):
            shutil.copytree(f"{ASSETS_DIR}/textures/{tex}", f"{project}/assets/textures/{tex}")


def _showcase_frame(page, t: float, fps: int, blur: int, shutter: float = 0.5) -> bytes:
    """One frame as PNG bytes. With motion blur, several instants inside the shutter interval are drawn and averaged, so
    spinning wheels, the road and camera moves blur like a real 180-degree shutter."""
    import io
    if blur <= 1:
        page.evaluate("([t, f]) => window.aroRenderFrame(t, f)", [t, t])
        return page.screenshot(type="png")
    import numpy as np
    from PIL import Image
    open_s = shutter / fps
    acc = None
    for k in range(blur):
        page.evaluate("([t, f]) => window.aroRenderFrame(t, f)", [max(0.0, t - open_s / 2 + open_s * (k + 0.5) / blur), t])
        img = np.asarray(Image.open(io.BytesIO(page.screenshot(type="png"))).convert("RGB"), dtype=np.float32)
        acc = img if acc is None else acc + img
    buf = io.BytesIO()
    Image.fromarray(np.clip(acc / blur + 0.5, 0, 255).astype(np.uint8)).save(buf, "PNG", compress_level=1)
    return buf.getvalue()


def showcase_job(inp: dict, work: str, timeout: int, progress=None) -> dict:
    """Renders frames [frame_start, frame_end) of a showcase film of the GLB at `glb_url` and uploads the MP4 to
    `upload_url`. Optional: `poster_upload_url` (a JPEG at 40% of the film, or of the chunk), `rig_upload_url` (the rigged
    GLB with Steer_/Spin_ pivots), `probe` true (only find the wheels and report, no film). Chunks are encoded with the same
    settings so join_video can join them without re-encoding."""
    import functools
    import http.server
    import threading
    started = time.time()
    try:
        cfg = _showcase_config(inp)
    except (TypeError, ValueError) as e:
        return {"error": f"Showcase settings: {e}"}
    probe = bool(inp.get("probe"))
    library = SHOWCASE_LIBRARY.get(str(inp.get("library") or ""))
    if not library and not str(inp.get("glb_url") or "").startswith("https://"):
        return {"error": "No model to film."}
    if not probe and not str(inp.get("upload_url") or "").startswith("https://"):
        return {"error": "No upload link for the video."}
    total = int(round(cfg["seconds"] * cfg["fps"]))
    a = max(0, int(inp.get("frame_start") or 0))
    b = min(total, int(inp.get("frame_end") or total))
    if not probe and a >= b:
        return {"error": "No frames to render."}
    blur = max(1, min(8, int(inp.get("motion_blur") or 3)))
    project = f"{work}/showcase"
    os.makedirs(project)
    _stage(progress, "downloading")
    try:
        if library:
            shutil.copy(f"{SHOWCASE_DIR}/library/{library['file']}", f"{project}/model.glb")
        else:
            _download(inp["glb_url"], f"{project}/model.glb", limit=MAX_GLB_BYTES)
    except Exception as e:  # noqa: BLE001
        return {"error": f"The model could not be {'found' if library else 'downloaded'} ({type(e).__name__})."}
    with open(f"{project}/model.glb", "rb") as f:
        if f.read(4) != b"glTF":
            return {"error": "The model is not a GLB file."}
    _showcase_stage(project, cfg)
    subprocess.run(["chown", "-R", f"{USER}:{USER}", work], check=False)

    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):  # noqa: D401 - silence
            pass
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=project))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{httpd.server_address[1]}/index.html"
    out = f"{project}/out.mp4"
    errors: list = []
    enc = None
    report: dict = {}
    poster = rig = False
    end = a
    try:
        from playwright.sync_api import sync_playwright
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=_headless_shell(), args=SHOWCASE_LAUNCH)
            page = browser.new_page(viewport={"width": cfg["width"], "height": cfg["height"]})
            page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
            page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            page.on("response", lambda r: errors.append(f"HTTP {r.status} for {r.url.rsplit('/', 1)[-1]}") if r.status >= 400 else None)
            _stage(progress, "setting the scene")
            page.goto(url)
            try:
                page.wait_for_function("window.aroState === 'ready'", timeout=180_000)
            except Exception as e:  # noqa: BLE001 - report what the page said
                return {"error": f"The scene did not load: {errors[:3] or type(e).__name__}"}
            report = page.evaluate("window.aroReport")
            if library:
                report["credit"] = library["credit"]
            if str(inp.get("rig_upload_url") or "").startswith("https://") and report.get("rigged"):
                import base64
                with open(f"{project}/rigged.glb", "wb") as f:
                    f.write(base64.b64decode(page.evaluate("window.aroExportGLB()")))
                page.evaluate("t => window.aroRenderFrame(t)", 0)
                _put(inp["rig_upload_url"], f"{project}/rigged.glb", "model/gltf-binary")
                rig = True
            if probe:
                if str(inp.get("poster_upload_url") or "").startswith("https://"):
                    jpg = f"{project}/poster.jpg"
                    page.evaluate("t => window.aroRenderFrame(t)", cfg["seconds"] * 0.3)
                    page.screenshot(path=jpg, type="jpeg", quality=88)
                    _put(inp["poster_upload_url"], jpg, "image/jpeg")
                    poster = True
                browser.close()
                return {"exit_code": 0, "output": "Model checked.", "showcase": {**report, "poster": poster, "rig": rig,
                        "frames": total, "seconds_taken": round(time.time() - started, 1)}}
            _stage(progress, "rendering")
            enc = subprocess.Popen(
                ["ffmpeg", "-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", str(cfg["fps"]), "-i", "-",
                 "-c:v", "libx264", "-preset", "medium", "-crf", "17", "-pix_fmt", "yuv420p", "-profile:v", "high",
                 "-g", str(cfg["fps"] * 2), "-movflags", "+faststart",
                 "-metadata", "comment=ARO showcase film" + ("; the 3D model was AI-generated" if inp.get("ai_generated", True) else ""),
                 "-metadata", "encoder=ARO 3D", out],
                stdin=subprocess.PIPE, stderr=subprocess.PIPE)
            deadline = started + timeout - 40
            mid = a + (b - a) * 2 // 5
            end = b
            for i in range(a, b):
                if time.time() > deadline:   # keep what is done: the job queues frames i..b again
                    end = i
                    break
                png = _showcase_frame(page, i / cfg["fps"], cfg["fps"], blur)
                enc.stdin.write(png)
                if i == mid and str(inp.get("poster_upload_url") or "").startswith("https://"):
                    from PIL import Image
                    import io
                    Image.open(io.BytesIO(png)).convert("RGB").save(f"{project}/poster.jpg", "JPEG", quality=88)
                if progress and (i - a) % 24 == 0:
                    _stage(progress, f"rendering {round(100 * (i - a) / (b - a))}%")
            browser.close()
    finally:
        httpd.shutdown()
        if enc and enc.stdin:
            enc.stdin.close()
        code = enc.wait(timeout=300) if enc else 1
    if end == a:
        return {"error": "Out of time before the first frame: the scene is too heavy for one chunk."}
    if code != 0 or not os.path.isfile(out):
        return {"error": f"FFmpeg failed: {(enc.stderr.read() if enc and enc.stderr else b'').decode()[:300]}"}
    real = [e for e in errors if "favicon" not in e]
    if real:
        return {"error": f"The scene reported errors: {real[:3]}"}
    if a == 0 and end == total and not inp.get("chunked"):
        _stage(progress, "compressing")
        _compress(project, "out.mp4", cfg["fps"], "film", started + timeout - 30)
    size = os.path.getsize(out)
    if size > MAX_VIDEO_BYTES:
        return {"error": "The video is larger than 50 MB."}
    _stage(progress, "uploading")
    _put(inp["upload_url"], out, "video/mp4")
    if os.path.isfile(f"{project}/poster.jpg"):
        _put(inp["poster_upload_url"], f"{project}/poster.jpg", "image/jpeg")
        poster = True
    facts = _probe(out)
    return {"exit_code": 0, "output": f"Rendered frames {a}-{end} of {total} ({size} bytes).",
            "showcase": {**report, "poster": poster, "rig": rig, "frames": [a, end], "total_frames": total, "bytes": size,
                         "video": facts, "seconds_taken": round(time.time() - started, 1)}}


KIT_SCRIPT = r"""
# ARO look kit: one-line looks for scene scripts. It runs before the script, in the same globals.
# Assets are CC0 (Poly Haven, ambientCG), baked into the image at ARO_ASSETS_DIR.
import bpy, math, os
from mathutils import Matrix, Vector

def _aro_names(sub, ext):
    try:
        return sorted(n[: -len(ext)] if ext else n for n in os.listdir(os.path.join(ARO_ASSETS_DIR, sub))
                      if (n.endswith(ext) if ext else os.path.isdir(os.path.join(ARO_ASSETS_DIR, sub, n))))
    except OSError:
        return []

ARO_HDRIS = _aro_names("hdri", ".hdr")
ARO_MATERIALS = _aro_names("textures", "")

def _aro_set(obj, attr, value):
    try:
        setattr(obj, attr, value)
    except (AttributeError, TypeError, ValueError):
        pass

def _aro_assign(obj, mat):
    if obj is not None and getattr(obj, "data", None) is not None and hasattr(obj.data, "materials"):
        if obj.data.materials:
            obj.data.materials[0] = mat
        else:
            obj.data.materials.append(mat)
    return mat

def aro_look(style="realistic"):
    # "realistic": filmic colour (AgX), ray-traced reflections, ambient occlusion, soft shadows, motion blur.
    # "cartoon": flat, bright colours (Standard view), no motion blur. Pair it with aro_toon and aro_outline.
    sc, ee = bpy.context.scene, bpy.context.scene.eevee
    if style == "cartoon":
        sc.view_settings.view_transform = "Standard"
        _aro_set(sc.view_settings, "look", "None")
        _aro_set(ee, "use_gtao", False)
        _aro_set(ee, "use_raytracing", False)
        sc.render.use_motion_blur = False
    else:
        sc.view_settings.view_transform = "AgX"
        _aro_set(sc.view_settings, "look", "AgX - Medium High Contrast")
        _aro_set(ee, "use_raytracing", True)
        _aro_set(ee.ray_tracing_options, "resolution_scale", "2")
        _aro_set(ee, "use_gtao", True)
        _aro_set(ee, "use_shadows", True)
        _aro_set(ee, "shadow_ray_count", 2)
        sc.render.use_motion_blur = True
        sc.render.motion_blur_shutter = 0.5
    return style

def aro_hdri(name="studio", strength=1.0, rotation=0.0, background=None):
    # Lights and reflects the whole scene with a real photographed sky or studio (see ARO_HDRIS: studio, day, sunset,
    # night). background=None shows the HDRI behind the scene; an (r, g, b) colour shows that colour to the camera
    # instead, while the HDRI still lights the scene (good for product shots).
    path = os.path.join(ARO_ASSETS_DIR, "hdri", f"{name}.hdr")
    if not os.path.isfile(path):
        raise ValueError(f"No HDRI named {name!r}. Choose from: {', '.join(ARO_HDRIS) or 'none installed'}.")
    w = bpy.data.worlds.new(f"ARO {name}")
    w.use_nodes = True
    n, l = w.node_tree.nodes, w.node_tree.links
    env, mp, tc = n.new("ShaderNodeTexEnvironment"), n.new("ShaderNodeMapping"), n.new("ShaderNodeTexCoord")
    env.image = bpy.data.images.load(path, check_existing=True)
    mp.inputs["Rotation"].default_value[2] = math.radians(rotation)
    l.new(tc.outputs["Generated"], mp.inputs["Vector"])
    l.new(mp.outputs["Vector"], env.inputs["Vector"])
    bg = n["Background"]
    bg.inputs["Strength"].default_value = strength
    l.new(env.outputs["Color"], bg.inputs["Color"])
    if background is not None:
        mix, lp, plain = n.new("ShaderNodeMixShader"), n.new("ShaderNodeLightPath"), n.new("ShaderNodeBackground")
        plain.inputs["Color"].default_value = tuple(background)[:3] + (1.0,)
        l.new(lp.outputs["Is Camera Ray"], mix.inputs["Fac"])
        l.new(bg.outputs[0], mix.inputs[1])
        l.new(plain.outputs[0], mix.inputs[2])
        l.new(mix.outputs[0], n["World Output"].inputs["Surface"])
    bpy.context.scene.world = w
    return w

def aro_pbr(obj, name, scale=1.0, tint=None, roughness=None, bump=0.6):
    # A real material from photos (see ARO_MATERIALS: wood, marble_black, marble_white, concrete, rock, ground,
    # brick, sand, metal_brushed, grass, bark, bark_pine). Box-projected in object space, so no UV unwrapping is needed; scale is how
    # many times the texture repeats per unit. tint multiplies the colour; roughness overrides the roughness map.
    folder = os.path.join(ARO_ASSETS_DIR, "textures", name)
    if not os.path.isdir(folder):
        raise ValueError(f"No material named {name!r}. Choose from: {', '.join(ARO_MATERIALS) or 'none installed'}.")
    m = bpy.data.materials.new(f"ARO {name}")
    m.use_nodes = True
    n, l = m.node_tree.nodes, m.node_tree.links
    p = n["Principled BSDF"]
    tc, mp = n.new("ShaderNodeTexCoord"), n.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (scale, scale, scale)
    l.new(tc.outputs["Object"], mp.inputs["Vector"])
    def tex(kind, data):
        t = n.new("ShaderNodeTexImage")
        t.image = bpy.data.images.load(os.path.join(folder, f"{kind}.jpg"), check_existing=True)
        if data:
            t.image.colorspace_settings.name = "Non-Color"
        t.projection, t.projection_blend = "BOX", 0.25
        l.new(mp.outputs["Vector"], t.inputs["Vector"])
        return t
    color = tex("color", False).outputs["Color"]
    if tint is not None:
        mul = n.new("ShaderNodeMix")
        mul.data_type, mul.blend_type = "RGBA", "MULTIPLY"
        mul.inputs["Factor"].default_value = 1.0
        mul.inputs[7].default_value = tuple(tint)[:3] + (1.0,)
        l.new(color, mul.inputs[6])
        color = mul.outputs[2]
    l.new(color, p.inputs["Base Color"])
    if roughness is None:
        l.new(tex("roughness", True).outputs["Color"], p.inputs["Roughness"])
    else:
        p.inputs["Roughness"].default_value = roughness
    nm = n.new("ShaderNodeNormalMap")
    nm.inputs["Strength"].default_value = bump
    l.new(tex("normal", True).outputs["Color"], nm.inputs["Color"])
    l.new(nm.outputs["Normal"], p.inputs["Normal"])
    if name.startswith("metal"):
        p.inputs["Metallic"].default_value = 1.0
    elif name in ("grass", "ground", "sand", "rock", "bark", "bark_pine"):
        p.inputs["Specular IOR Level"].default_value = 0.12  # soil and plants never shine like a wet floor
    return _aro_assign(obj, m)

def aro_paint(obj=None, color=(0.8, 0.8, 0.8), roughness=0.4, coat=0.0):
    # Painted or plastic surface; coat > 0 adds a glossy clear coat (car paint, ceramics).
    m = bpy.data.materials.new("ARO paint")
    m.use_nodes = True
    p = m.node_tree.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = tuple(color)[:3] + (1.0,)
    p.inputs["Roughness"].default_value = roughness
    p.inputs["Coat Weight"].default_value = coat
    return _aro_assign(obj, m)

def aro_metal(obj=None, color=(0.91, 0.92, 0.92), roughness=0.25):
    # Polished or satin metal. Gold (1.0, 0.72, 0.32), copper (0.95, 0.55, 0.4), steel (0.91, 0.92, 0.92).
    m = aro_paint(None, color, roughness)
    m.name = "ARO metal"
    m.node_tree.nodes["Principled BSDF"].inputs["Metallic"].default_value = 1.0
    return _aro_assign(obj, m)

def aro_glass(obj=None, tint=(0.97, 0.98, 1.0), reflect=0.12, roughness=0.02):
    # Clear glass that shows what is behind it in EEVEE (bottles, windows, vases). Put coloured contents inside as
    # a separate, slightly smaller object.
    m = bpy.data.materials.new("ARO glass")
    m.use_nodes = True
    n, l = m.node_tree.nodes, m.node_tree.links
    n.remove(n["Principled BSDF"])
    tr, gl, fr, mx = (n.new("ShaderNodeBsdfTransparent"), n.new("ShaderNodeBsdfGlossy"), n.new("ShaderNodeLayerWeight"),
                      n.new("ShaderNodeMixShader"))
    tr.inputs["Color"].default_value = tuple(tint)[:3] + (1.0,)
    gl.inputs["Roughness"].default_value = roughness
    fr.inputs["Blend"].default_value = reflect
    l.new(fr.outputs["Fresnel"], mx.inputs["Fac"])
    l.new(tr.outputs[0], mx.inputs[1])
    l.new(gl.outputs[0], mx.inputs[2])
    l.new(mx.outputs[0], n["Material Output"].inputs["Surface"])
    m.surface_render_method = "BLENDED"
    m.use_backface_culling = False
    return _aro_assign(obj, m)

def aro_emit(obj=None, color=(1.0, 0.6, 0.2), strength=4.0):
    # Something that glows: screens, lamps, neon, flames, lava.
    m = bpy.data.materials.new("ARO glow")
    m.use_nodes = True
    n = m.node_tree.nodes
    n.remove(n["Principled BSDF"])
    e = n.new("ShaderNodeEmission")
    e.inputs["Color"].default_value = tuple(color)[:3] + (1.0,)
    e.inputs["Strength"].default_value = strength
    m.node_tree.links.new(e.outputs[0], n["Material Output"].inputs["Surface"])
    return _aro_assign(obj, m)

def aro_toon(obj=None, color=(1.0, 1.0, 1.0), shade=0.55):
    # Cartoon (cel) shading: flat colour with two hard shadow bands. Light it with one strong sun.
    m = bpy.data.materials.new("ARO toon")
    m.use_nodes = True
    n, l = m.node_tree.nodes, m.node_tree.links
    n.remove(n["Principled BSDF"])
    d, s2r, ramp = n.new("ShaderNodeBsdfDiffuse"), n.new("ShaderNodeShaderToRGB"), n.new("ShaderNodeValToRGB")
    ramp.color_ramp.interpolation = "CONSTANT"
    e = ramp.color_ramp.elements
    e[0].position, e[0].color = 0.0, (shade * 0.75,) * 3 + (1.0,)
    e[1].position, e[1].color = 0.04, (shade,) * 3 + (1.0,)
    e.new(0.16).color = (1.0, 1.0, 1.0, 1.0)
    mul = n.new("ShaderNodeMix")
    mul.data_type, mul.blend_type = "RGBA", "MULTIPLY"
    mul.inputs["Factor"].default_value = 1.0
    mul.inputs[7].default_value = tuple(color)[:3] + (1.0,)
    em = n.new("ShaderNodeEmission")
    l.new(d.outputs[0], s2r.inputs[0])
    l.new(s2r.outputs["Color"], ramp.inputs["Fac"])
    l.new(ramp.outputs["Color"], mul.inputs[6])
    l.new(mul.outputs[2], em.inputs["Color"])
    l.new(em.outputs[0], n["Material Output"].inputs["Surface"])
    return _aro_assign(obj, m)

def aro_outline(obj, width=0.04, color=(0.02, 0.015, 0.04)):
    # Cartoon ink outline (an inside-out shell that only shows its back faces). width is in scene units.
    if obj is None or obj.type != "MESH":
        return None
    if not obj.data.materials:
        obj.data.materials.append(aro_paint(None))
    ink = bpy.data.materials.get("ARO ink")
    if ink is None:
        ink = aro_emit(None, color, 1.0)
        ink.name = "ARO ink"
        ink.use_backface_culling = True
    obj.data.materials.append(ink)
    s = obj.modifiers.new("ARO outline", "SOLIDIFY")
    scale = max(1e-3, sum(abs(v) for v in obj.scale) / 3)
    s.thickness, s.offset, s.use_flip_normals, s.use_rim = width / scale, 1.0, True, False
    s.material_offset = len(obj.data.materials) - 1
    return s

def aro_sky(bottom=(1.0, 0.55, 0.45), middle=(0.3, 0.18, 0.55), top=(0.05, 0.04, 0.18), stars=0.0):
    # A painted gradient sky for cartoon scenes (horizon, middle, overhead); stars 0..1 adds stars overhead.
    w = bpy.data.worlds.new("ARO sky")
    w.use_nodes = True
    n, l = w.node_tree.nodes, w.node_tree.links
    tc, sep, ramp = n.new("ShaderNodeTexCoord"), n.new("ShaderNodeSeparateXYZ"), n.new("ShaderNodeValToRGB")
    e = ramp.color_ramp.elements
    e[0].position, e[0].color = 0.0, tuple(bottom)[:3] + (1.0,)
    e[1].position, e[1].color = 0.35, tuple(middle)[:3] + (1.0,)
    e.new(0.8).color = tuple(top)[:3] + (1.0,)
    l.new(tc.outputs["Generated"], sep.inputs[0])
    l.new(sep.outputs["Z"], ramp.inputs["Fac"])
    color = ramp.outputs["Color"]
    if stars > 0:
        vor, lt, mask, add = n.new("ShaderNodeTexVoronoi"), n.new("ShaderNodeMath"), n.new("ShaderNodeMath"), n.new("ShaderNodeMix")
        vor.inputs["Scale"].default_value = 60
        lt.operation, mask.operation = "LESS_THAN", "MULTIPLY"
        lt.inputs[1].default_value = 0.035
        add.data_type, add.blend_type = "RGBA", "ADD"
        add.inputs[7].default_value = (1.0, 1.0, 0.9, 1.0)
        l.new(tc.outputs["Generated"], vor.inputs["Vector"])
        l.new(vor.outputs["Distance"], lt.inputs[0])
        l.new(lt.outputs[0], mask.inputs[0])
        l.new(sep.outputs["Z"], mask.inputs[1])
        mask2 = n.new("ShaderNodeMath")
        mask2.operation = "MULTIPLY"
        mask2.inputs[1].default_value = stars
        l.new(mask.outputs[0], mask2.inputs[0])
        l.new(mask2.outputs[0], add.inputs["Factor"])
        l.new(color, add.inputs[6])
        color = add.outputs[2]
    l.new(color, n["Background"].inputs["Color"])
    bpy.context.scene.world = w
    return w

def aro_bevel(obj, width=0.01, segments=3):
    # Rounded edges catch highlights: real objects never have perfectly sharp corners.
    b = obj.modifiers.new("ARO bevel", "BEVEL")
    b.width, b.segments, b.limit_method = width, segments, "ANGLE"
    return b

def aro_studio_lights(target=(0.0, 0.0, 0.0), distance=3.0, power=1.0):
    # Photo-studio lighting around target: a large warm key light, a cool rim light behind and a soft fill.
    made = []
    t = Vector(target)
    for name, off, size, energy, color in (("Key", (-0.55, -0.5, 0.65), 1.4, 260, (1.0, 0.95, 0.88)),
                                           ("Rim", (0.45, 0.55, 0.5), 0.8, 260, (0.85, 0.9, 1.0)),
                                           ("Fill", (0.65, -0.45, 0.2), 1.5, 60, (1.0, 1.0, 1.0))):
        light = bpy.data.lights.new(f"ARO {name}", "AREA")
        light.size, light.energy, light.color = size * distance / 3, energy * power * (distance / 3) ** 2, color
        o = bpy.data.objects.new(f"ARO {name}", light)
        bpy.context.scene.collection.objects.link(o)
        o.location = t + Vector(off).normalized() * distance
        o.rotation_euler = (t - o.location).to_track_quat("-Z", "Y").to_euler()
        made.append(o)
    return made

# ---- Trees, bushes and grass, grown (not drawn): a trunk that divides into branches, twigs and real leaves ----
# The way of growing (branches as chains of sections that wander, twist and bend towards the light, children spread
# evenly along and around their parent) and the starting numbers follow EZ-Tree by Daniel Greenheck (MIT licence).
# levels, children per level, angle from the parent, length, radius (level 0 absolute, then a share of the parent),
# sections, wander, twist, first child, taper, pull towards the light, leaves (count, size, angle, shape), bark.
ARO_TREES = {
    "oak": dict(levels=3, kids=(8, 5, 3), angle=(0, 60, 50, 40), length=(26, 19, 12.4, 7.2), radius=(1.9, 0.72, 0.69, 0.9),
                sections=(10, 7, 4, 3), wander=(0.03, 0.13, 0.13, 0.09), twist=(-0.2, 0.3, 0, 0), start=(0, 0.42, 0.1, 0.1),
                taper=(0.72, 0.45, 0.69, 0.75), pull=0.009, leaves=(12, 3.0, 46), leaf="oak", bark="bark", height=9.0,
                color=(0.075, 0.17, 0.028)),
    "ash": dict(levels=3, kids=(8, 4, 3), angle=(0, 48, 62, 55), length=(40, 24, 11, 4.6), radius=(1.9, 0.6, 0.76, 0.75),
                sections=(12, 8, 5, 3), wander=(0.03, 0.18, 0.16, 0.09), twist=(0.09, -0.07, 0, 0), start=(0, 0.28, 0.3, 0),
                taper=(0.7, 0.68, 0.72, 0.6), pull=0.012, leaves=(11, 3.0, 50), leaf="broad", bark="bark", height=12.0,
                color=(0.09, 0.21, 0.035)),
    "birch": dict(levels=2, kids=(16, 4), angle=(0, 58, 42), length=(50, 11, 8), radius=(0.72, 0.36, 0.66),
                  sections=(14, 8, 5), wander=(0.04, 0.1, 0.12), twist=(0, 0, 0), start=(0, 0.4, 0.2),
                  taper=(0.6, 0.5, 0.7), pull=0.008, leaves=(22, 2.1, 38), leaf="broad", bark="birch", height=11.0,
                  color=(0.16, 0.27, 0.045)),
    "pine": dict(levels=1, kids=(92,), angle=(0, 108), length=(50, 20), radius=(1.05, 0.3), sections=(12, 7),
                 wander=(0.02, 0.06), twist=(0, 0), start=(0, 0.17), taper=(1.0, 1.0), pull=-0.002, leaves=(30, 2.7, 42),
                 leaf="needle", bark="bark_pine", height=13.0, color=(0.03, 0.085, 0.032), cone=True),
    "acacia": dict(levels=3, kids=(5, 4, 3), angle=(0, 46, 40, 34), length=(20, 24, 13, 6), radius=(1.35, 0.66, 0.66, 0.8),
                   sections=(9, 8, 5, 3), wander=(0.06, 0.13, 0.12, 0.1), twist=(0.1, 0.1, 0, 0), start=(0, 0.72, 0.4, 0.15),
                   taper=(0.45, 0.6, 0.7, 0.75), pull=0.006, leaves=(12, 2.3, 50), leaf="fine", bark="bark", height=7.5,
                   color=(0.11, 0.18, 0.045), flat=0.42),
    "baobab": dict(levels=3, kids=(8, 3, 3), angle=(0, 52, 44, 40), length=(27, 12, 7, 4.5), radius=(4.2, 0.36, 0.55, 0.7),
                   sections=(12, 7, 4, 3), wander=(0.01, 0.13, 0.17, 0.12), twist=(0, 0.1, 0, 0), start=(0, 0.8, 0.35, 0.2),
                   taper=(0.42, 0.72, 0.72, 0.75), pull=0.01, leaves=(9, 2.1, 50), leaf="broad", bark="baobab", height=13.0,
                   color=(0.1, 0.19, 0.04), belly=0.16),
    "bush": dict(levels=2, kids=(11, 4), angle=(0, 40, 40), length=(1.2, 14, 7), radius=(0.55, 0.85, 0.7), sections=(3, 6, 4),
                 wander=(0.05, 0.12, 0.1), twist=(0.3, 0, 0), start=(0, 0.1, 0.25), taper=(0.5, 0.7, 0.7), pull=0.004,
                 leaves=(13, 2.3, 50), leaf="broad", bark="bark", height=1.4, color=(0.07, 0.17, 0.03)),
    "palm": dict(leaf="palm", bark="palm", height=9.0, color=(0.085, 0.19, 0.035)),
}
ARO_SEASONS = {"spring": None, "summer": None, "autumn": (0.42, 0.16, 0.012), "winter": "bare", "dry": (0.36, 0.27, 0.09)}

def _aro_leaf_shapes(kind, rnd, light=False):
    # One twig with its leaves, one unit long, growing along +Y: (points, faces). Real shapes, so no see-through
    # pictures are needed and every edge stays sharp close up.
    pts, faces = [], []
    def leaf(base, along, side, up, long, wide, fold=0.45):
        i = len(pts)
        tip = base + along * long
        if light:
            pts.extend([base, base + along * long * 0.45 + side * wide, tip, base + along * long * 0.45 - side * wide])
            faces.append((i, i + 1, i + 2, i + 3))
            return
        low, high = base + along * long * 0.3 + up * wide * fold, base + along * long * 0.68 + up * wide * fold
        pts.extend([base, low + side * wide, high + side * wide * 0.8, tip, high - side * wide * 0.8, low - side * wide])
        faces.extend([(i, i + 1, i + 2, i + 3), (i, i + 3, i + 4, i + 5)])  # two halves folded along the middle
    Y, X, Z = Vector((0, 1, 0)), Vector((1, 0, 0)), Vector((0, 0, 1))
    if kind == "needle":
        for k in range(8 if light else 15):
            t, turn = k / (8 if light else 15), k * 2.4
            out = (X * math.cos(turn) + Z * math.sin(turn))
            d = (out * 0.75 + Y * 0.9).normalized()
            s = d.cross(out).normalized() * (0.026 if light else 0.014)
            i, b = len(pts), Y * t * 0.8
            pts.extend([b - s, b + s, b + d * rnd.uniform(0.3, 0.42)])
            faces.append((i, i + 1, i + 2))
    else:
        n, long, wide = {"oak": (9, 0.36, 0.1), "broad": (9, 0.34, 0.095), "fine": (12, 0.2, 0.05)}[kind]
        if light:
            n, long, wide = n // 2 + 1, long * 1.2, wide * 1.3
        for k in range(n):
            t, turn = (k + 0.4) / n, k * 2.4 + rnd.uniform(-0.4, 0.4)
            out = (X * math.cos(turn) + Z * math.sin(turn))
            along = (out + Y * rnd.uniform(0.35, 0.9)).normalized()
            side = along.cross(Z if abs(along.z) < 0.9 else X).normalized()
            leaf(Y * t * 0.75, along, side, side.cross(along), long * rnd.uniform(0.8, 1.15), wide)
    return pts, faces

def _aro_grow(spec, rnd):
    # Grows the skeleton: every branch as [(origin, orientation, radius), ...] and where each twig of leaves sits.
    from mathutils import Quaternion
    up, right = Vector((0, 0, 1)), Vector((1, 0, 0))
    branches, twigs = [], []
    levels, cone, belly = spec["levels"], spec.get("cone"), spec.get("belly", 0)
    queue = [(Vector(), Quaternion(), spec["length"][0], spec["radius"][0], 0, None)]
    def along(sections, t):
        x = min(max(t, 0.0), 0.9999) * (len(sections) - 1)
        i = int(x)
        (p, q, r), (p2, q2, r2) = sections[i], sections[i + 1]
        return p.lerp(p2, x - i), q.slerp(q2, x - i), r + (r2 - r) * (x - i)
    def spread(count, start, angle):
        # Evenly along and around the parent, each a little off, with the order around it shuffled.
        turn0, order = rnd.random(), list(range(count))
        rnd.shuffle(order)
        for i in range(count):
            t = start + (i + rnd.random()) * (1 - start) / count
            turn = 2 * math.pi * (turn0 + (order[i] + rnd.uniform(-0.5, 0.5)) / count)
            yield t, Quaternion(up, turn) @ Quaternion(right, math.radians(angle))
    while queue:
        origin, q, length, radius, level, count = queue.pop(0)
        n = count or spec["sections"][level]
        p, sections = origin.copy(), []
        for i in range(n + 1):
            f = i / n
            r = radius * (1 - spec["taper"][level] * f)
            if cone:
                r = radius * (1 - f)
            if belly and level == 0:
                r *= 1 + belly * math.sin(math.pi * min(1, f * 1.6))
            if level == 0 and i == 0:
                r *= 1.12
            if level == levels and i == n:
                r = 0.02
            r = max(r, 0.02)
            sections.append((p.copy(), q.copy(), r))
            p = p + q @ up * (length / n)
            w = max(1.0, r ** -0.5) * spec["wander"][level]
            q = q @ Quaternion(right, rnd.uniform(-w, w)) @ Quaternion((0, 1, 0), rnd.uniform(-w, w))
            q = q @ Quaternion(up, spec["twist"][level])
            axis = (q @ up).cross(up)
            if axis.length > 1e-6:
                full = math.atan2(axis.length, (q @ up).dot(up))
                q = Quaternion(axis.normalized(), max(-full, min(full, spec["pull"] / r))) @ q
        branches.append((sections, level))
        if level < levels:
            for t, turn in spread(spec["kids"][level], spec["start"][level + 1], spec["angle"][level + 1]):
                o, pq, pr = along(sections, t)
                far = spec["length"][level + 1] * ((1.0 - t) * 1.05 + 0.08 if cone else rnd.uniform(0.8, 1.15))
                queue.append((o, pq @ turn, far, pr * spec["radius"][level + 1], level + 1, None))
            if not cone:  # the branch goes on as a thinner one from its end
                o, pq, pr = sections[-1]
                queue.append((o, pq, spec["length"][level + 1], pr, level + 1, n if level + 1 < levels else None))
        else:
            cnt, size, angle = spec["leaves"]
            for t, turn in spread(cnt, 0.08, angle):
                o, pq, _ = along(sections, t)
                twigs.append((o, pq @ turn, size * rnd.uniform(0.55, 1.35)))
            twigs.append((sections[-1][0], sections[-1][1], size))
    return branches, twigs

class _AroMesh:
    # Collects points, faces, material numbers, UVs, a shade per point and which way each point should catch the light.
    def __init__(self):
        self.co, self.faces, self.mat, self.uv, self.shade, self.no = [], [], [], [], [], []

    def tube(self, sections, segments, mat=0):
        # A round, tapering branch. The bark picture runs along it without stretching.
        base, girth, v = len(self.co), 2 * math.pi * sections[0][2], 0.0
        wraps = max(1, round(girth / 6.0))
        for i, (p, q, r) in enumerate(sections):
            if i:
                v += (p - sections[i - 1][0]).length / (girth / wraps)
            for j in range(segments + 1):
                c = 2 * math.pi * j / segments
                d = q @ Vector((math.cos(c), math.sin(c), 0))
                self.co.append(p + d * r)
                self.no.append(d)
                self.uv.append((wraps * j / segments, v))
                self.shade.append(0.5)
        row = segments + 1
        for i in range(len(sections) - 1):
            for j in range(segments):
                k = base + i * row + j
                self.faces.append((k, k + 1, k + row + 1, k + row))
                self.mat.append(mat)

    def add(self, pts, faces, shade, normal, mat=1):
        base = len(self.co)
        self.co.extend(pts)
        self.no.extend(normal)
        self.uv.extend((0.0, 0.0) for _ in pts)
        self.shade.extend(shade for _ in pts)
        self.faces.extend(tuple(base + i for i in f) for f in faces)
        self.mat.extend(mat for _ in faces)

    def build(self, name, scale):
        me = bpy.data.meshes.new(name)
        me.from_pydata([p * scale for p in self.co], [], self.faces)
        me.polygons.foreach_set("material_index", self.mat)
        me.polygons.foreach_set("use_smooth", [True] * len(self.faces))
        uv = me.uv_layers.new(name="UVMap")
        uv.data.foreach_set("uv", [c for l in me.loops for c in self.uv[l.vertex_index]])
        at = me.attributes.new("aro_shade", "FLOAT", "POINT")
        at.data.foreach_set("value", self.shade)
        me.normals_split_custom_set_from_vertices([tuple(n) for n in self.no])
        me.update()
        return me

def _aro_bark(name):
    key = f"ARO bark {name}"
    m = bpy.data.materials.get(key)
    if m is not None:
        return m
    m = bpy.data.materials.new(key)
    m.use_nodes = True
    n, l = m.node_tree.nodes, m.node_tree.links
    p, uv = n["Principled BSDF"], n.new("ShaderNodeUVMap")
    p.inputs["Roughness"].default_value = 0.9
    p.inputs["Specular IOR Level"].default_value = 0.2
    folder = os.path.join(ARO_ASSETS_DIR, "textures", {"baobab": "bark"}.get(name, name))
    if os.path.isdir(folder):
        def tex(kind, data):
            t = n.new("ShaderNodeTexImage")
            t.image = bpy.data.images.load(os.path.join(folder, f"{kind}.jpg"), check_existing=True)
            if data:
                t.image.colorspace_settings.name = "Non-Color"
            l.new(uv.outputs[0], t.inputs["Vector"])
            return t.outputs["Color"]
        nm, col = n.new("ShaderNodeNormalMap"), tex("color", False)
        nm.inputs["Strength"].default_value = 0.9
        l.new(tex("normal", True), nm.inputs["Color"])
        l.new(nm.outputs[0], p.inputs["Normal"])
        if name == "baobab":  # smooth, silvery bark
            nm.inputs["Strength"].default_value = 0.35
            mix = n.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.inputs["Factor"].default_value = 0.6
            mix.inputs[7].default_value = (0.32, 0.26, 0.23, 1)
            l.new(col, mix.inputs[6])
            col = mix.outputs[2]
        l.new(col, p.inputs["Base Color"])
        return m
    # Birch (white with dark flecks across), palm (rings) and any bark whose picture is missing are drawn by noise.
    mp, noise, ramp, bump = (n.new("ShaderNodeMapping"), n.new("ShaderNodeTexNoise"), n.new("ShaderNodeValToRGB"),
                             n.new("ShaderNodeBump"))
    dark, light, sx, sy, cut = {"birch": ((0.03, 0.026, 0.022), (0.72, 0.7, 0.65), 1.6, 9.0, (0.35, 0.42)),
                                "palm": ((0.07, 0.05, 0.035), (0.27, 0.21, 0.15), 1.2, 12.0, (0.35, 0.65))}.get(
        name, ((0.045, 0.032, 0.022), (0.2, 0.15, 0.11), 14.0, 2.2, (0.3, 0.7)))
    mp.inputs["Scale"].default_value = (sx, sy, 1)
    noise.inputs["Scale"].default_value, noise.inputs["Detail"].default_value = 1.6, 6.0
    e = ramp.color_ramp.elements
    e[0].position, e[0].color = cut[0], dark + (1,)
    e[1].position, e[1].color = cut[1], light + (1,)
    bump.inputs["Strength"].default_value, bump.inputs["Distance"].default_value = 0.4, 0.02
    l.new(uv.outputs[0], mp.inputs["Vector"])
    l.new(mp.outputs[0], noise.inputs["Vector"])
    l.new(noise.outputs["Fac"], ramp.inputs["Fac"])
    l.new(ramp.outputs[0], p.inputs["Base Color"])
    l.new(noise.outputs["Fac"], bump.inputs["Height"])
    l.new(bump.outputs[0], p.inputs["Normal"])
    return m

def _aro_foliage(color, wind, flutter=0.03, shine=0.25):
    # Leaves: no two the same green, light shining through them from behind, and a flutter in the wind.
    key = "ARO leaves %.3f %.3f %.3f %.2f %.3f %.2f" % (*color, wind, flutter, shine)
    m = bpy.data.materials.get(key)
    if m is not None:
        return m
    m = bpy.data.materials.new(key)
    m.use_nodes = True
    m.use_backface_culling = False
    n, l = m.node_tree.nodes, m.node_tree.links
    p, at, info, add, ramp = (n["Principled BSDF"], n.new("ShaderNodeAttribute"), n.new("ShaderNodeObjectInfo"),
                              n.new("ShaderNodeMath"), n.new("ShaderNodeValToRGB"))
    at.attribute_name = "aro_shade"
    add.operation = "MULTIPLY_ADD"
    add.inputs[1].default_value, add.inputs[2].default_value = 0.25, 0.0
    l.new(info.outputs["Random"], add.inputs[0])
    l.new(at.outputs["Fac"], add.inputs[2])
    e = ramp.color_ramp.elements
    r, g, b = color
    e[0].position, e[0].color = 0.0, (r * 0.45, g * 0.5, b * 0.5, 1)
    e[1].position, e[1].color = 1.15, (min(1, r * 1.9), min(1, g * 1.5), b * 1.2, 1)
    e.new(0.55).color = (r, g, b, 1)
    l.new(add.outputs[0], ramp.inputs["Fac"])
    l.new(ramp.outputs[0], p.inputs["Base Color"])
    p.inputs["Roughness"].default_value = 0.6
    p.inputs["Specular IOR Level"].default_value = shine
    tr, mix, bright = n.new("ShaderNodeBsdfTranslucent"), n.new("ShaderNodeMixShader"), n.new("ShaderNodeMix")
    bright.data_type, bright.blend_type = "RGBA", "MULTIPLY"
    bright.inputs["Factor"].default_value = 1.0
    bright.inputs[7].default_value = (1.9, 1.75, 0.9, 1)
    l.new(ramp.outputs[0], bright.inputs[6])
    l.new(bright.outputs[2], tr.inputs["Color"])
    mix.inputs["Fac"].default_value = 0.35
    out = n["Material Output"]
    l.new(p.outputs[0], mix.inputs[1])
    l.new(tr.outputs[0], mix.inputs[2])
    l.new(mix.outputs[0], out.inputs["Surface"])
    if wind > 0:
        geo, noise, shift, amount, t = (n.new("ShaderNodeNewGeometry"), n.new("ShaderNodeTexNoise"), n.new("ShaderNodeVectorMath"),
                                        n.new("ShaderNodeVectorMath"), n.new("ShaderNodeValue"))
        noise.noise_dimensions = "4D"
        noise.inputs["Scale"].default_value, noise.inputs["Detail"].default_value = 1.7, 1.0
        t.outputs[0].driver_add("default_value").driver.expression = "frame * %.5f" % (0.9 / ARO_FPS)
        shift.operation, amount.operation = "SUBTRACT", "SCALE"
        shift.inputs[1].default_value = (0.5, 0.5, 0.5)
        amount.inputs["Scale"].default_value = flutter * 4 * wind
        l.new(geo.outputs["Position"], noise.inputs["Vector"])
        l.new(t.outputs[0], noise.inputs["W"])
        l.new(noise.outputs["Color"], shift.inputs[0])
        l.new(shift.outputs[0], amount.inputs[0])
        l.new(amount.outputs[0], out.inputs["Displacement"])
        m.displacement_method = "DISPLACEMENT"
    return m

def _aro_palm(mesh, rnd, height):
    # A leaning, ringed trunk and a crown of long arching fronds with a leaflet every few centimetres.
    from mathutils import Quaternion
    lean, sections = rnd.uniform(0.06, 0.16) * height, []
    way = rnd.uniform(0, 2 * math.pi)
    for i in range(41):
        f = i / 40
        p = Vector((math.cos(way) * lean * f ** 1.8, math.sin(way) * lean * f ** 1.8, height * f))
        r = height * 0.018 * (1.45 - 0.5 * min(1, f * 5) - 0.25 * f) * (1.05 if i % 2 else 0.97)
        sections.append((p, Quaternion(), r))
    mesh.tube(sections, 12)
    top, long = sections[-1][0], height * 0.36
    for k in range(20):
        turn, lift = k * 2.399 + rnd.uniform(-0.15, 0.15), 1.25 - 1.65 * (k / 19) + rnd.uniform(-0.1, 0.1)
        out = Vector((math.cos(turn), math.sin(turn), 0))
        side, p, a, step = out.cross(Vector((0, 0, 1))), top.copy(), lift, long * rnd.uniform(0.9, 1.1) / 34
        shade, rachis = rnd.uniform(0.2, 0.8), []
        for i in range(35):
            f = i / 34
            along = out * math.cos(a) + Vector((0, 0, 1)) * math.sin(a)
            over = side.cross(along).normalized()
            rachis.append((p.copy(), along.to_track_quat("Z", "Y"), max(0.002, height * 0.0028 * (1 - f))))
            if i > 3:
                w = long * 0.24 * math.sin(math.pi * min(1, 0.18 + f * 0.84)) ** 0.7
                for s in (-1, 1):
                    d = (side * s + along * (0.45 + f * 0.8) - over * 0.28 - Vector((0, 0, 0.22))).normalized()
                    e = along * step * 0.42
                    tip = p + d * w * rnd.uniform(0.88, 1.06) - Vector((0, 0, w * 0.12))
                    mid = p + d * w * 0.5
                    lit = [(over * 0.8 + Vector((0, 0, 0.5)) + out * 0.2).normalized()] * 5
                    mesh.add([p - e, p + e, mid + e * 1.1, mid - e * 1.1, tip], [(0, 1, 2, 3), (3, 2, 4)],
                             min(1, max(0, shade + rnd.uniform(-0.15, 0.15))), lit)
            p = p + along * step
            a -= (0.018 + 0.05 * f) * (1.0 if lift > -0.2 else 0.6)
        mesh.tube(rachis[::4] + [rachis[-1]], 4, mat=1)
    return 1.0

def _aro_tree_mesh(kind, height, seed, season, wind, light=False):
    import random as _random
    spec = ARO_TREES[kind]
    key = f"ARO {kind} {height:.2f} {seed} {season} {wind:.2f}{' far' if light else ''}"
    me = bpy.data.meshes.get(key)
    if me is not None:
        return me
    rnd = _random.Random(f"{kind}-{seed}")  # its own dice: a tree never changes the rest of the scene
    tint, mesh, scale = ARO_SEASONS[season], _AroMesh(), 1.0
    if kind == "palm":
        _aro_palm(mesh, rnd, height)
    else:
        branches, twigs = _aro_grow(spec, rnd)
        if spec.get("flat"):  # an umbrella crown
            tops = sorted(t[0].z for t in twigs)
            low = tops[len(tops) // 8]
            press = lambda v: Vector((v.x, v.y, low + (v.z - low) * spec["flat"])) if v.z > low else v
            branches = [([(press(p), q, r) for p, q, r in s], lv) for s, lv in branches]
            twigs = [(press(p), q, z) for p, q, z in twigs]
        scale = height / max(max(t[0].z for t in twigs), branches[0][0][-1][0].z)
        for sections, level in branches:
            if light and level == spec["levels"] and level > 1:
                continue  # twigs too thin to see from far away
            mesh.tube(sections[::2] + ([sections[-1]] if len(sections) % 2 == 0 else []) if light else sections,
                      ((8, 4, 3, 3) if light else (14 if kind != "bush" else 6, 7, 5, 4))[level])
        if tint != "bare" or spec["leaf"] == "needle":
            twig = [_aro_leaf_shapes(spec["leaf"], rnd, light) for _ in range(4)]
            zs = [t[0].z for t in twigs]
            middle = Vector((0, 0, min(zs) + (max(zs) - min(zs)) * 0.35))
            for o, q, size in twigs[::2] if light else twigs:
                size *= 1.3 if light else 1.0
                pts, faces = twig[rnd.randrange(4)]
                turn = (q.to_matrix() @ Matrix.Rotation(rnd.uniform(0, 6.28), 3, "Z") @ Matrix.Rotation(-math.pi / 2, 3, "X").inverted()) * size
                out = (o - middle).normalized()
                moved = [o + turn @ v for v in pts]
                # Leaves catch the light as part of a round crown, not as thousands of separate mirrors.
                mesh.add(moved, faces, rnd.uniform(0.1, 0.9), [(out * 1.4 + (v - o).normalized() * 0.6 + Vector((0, 0, 0.25))).normalized() for v in moved])
    me = mesh.build(key, scale)
    color = spec["color"]
    if isinstance(tint, tuple) and (season == "dry" or spec["leaf"] not in ("needle", "palm")):
        color = tint
    elif season == "spring":
        color = tuple(c * k for c, k in zip(color, (1.6, 1.45, 1.3)))
    me.materials.append(_aro_bark(spec["bark"]))
    me.materials.append(_aro_foliage(color, wind, 0.02 if kind in ("palm", "pine") else 0.03))
    return me

def _aro_sway(obj, wind, seed):
    # The whole tree leans and comes back, slowly and never quite the same way twice.
    if wind <= 0:
        return
    for i in (0, 1):
        fc = obj.driver_add("rotation_euler", i).driver
        base, s, w = obj.rotation_euler[i], seed * 1.7 + i * 2.1, 0.0075 * wind
        fc.expression = "%.4f + %.5f * (sin(frame * %.5f + %.3f) + 0.6 * sin(frame * %.5f + %.3f))" % (
            base, w, 1.1 / ARO_FPS, s, 2.3 / ARO_FPS, s * 1.9)

def _aro_cartoon_tree(kind, height, seed, season):
    # A chunky cartoon tree: a tapering trunk and one soft, puffy crown (cones for a pine), with ink outlines.
    import random as _random
    rnd, made = _random.Random(f"toon-{kind}-{seed}"), []
    tint = ARO_SEASONS[season] if season == "dry" or kind not in ("pine", "palm") else None  # evergreens stay green
    leaf = tuple(min(1.0, c * k) for c, k in zip(tint, (1.5, 1.8, 1.5))) if isinstance(tint, tuple) else \
        {"pine": (0.1, 0.42, 0.2), "birch": (0.52, 0.78, 0.2), "acacia": (0.45, 0.62, 0.18)}.get(kind, (0.24, 0.64, 0.18))
    trunk = _AroMesh()
    if kind == "palm":
        _aro_palm(trunk, rnd, height)
        me = trunk.build(f"ARO toon {kind}", 1.0)
        me.materials.append(aro_toon(None, (0.62, 0.42, 0.24)))
        me.materials.append(aro_toon(None, leaf, 0.7))
        return me, None
    from mathutils import Quaternion
    h = {"pine": 0.3, "bush": 0.12, "acacia": 0.85, "baobab": 0.75}.get(kind, 0.6)
    fat = {"baobab": 0.11, "bush": 0.03, "birch": 0.028}.get(kind, 0.045) * height
    trunk.tube([(Vector((0, 0, height * h * i / 6)), Quaternion(), fat * (1.5 - 0.9 * (i / 6) ** 0.5)) for i in range(7)], 12)
    me = trunk.build(f"ARO toon trunk {kind}", 1.0)
    aro = aro_toon(None, (0.85, 0.82, 0.76) if kind == "birch" else (0.5, 0.31, 0.18))
    me.materials.append(aro)
    if tint == "bare":
        return me, None
    crown = bpy.data.meshes.new(f"ARO toon crown {kind}")
    import bmesh
    bm = bmesh.new()
    if kind == "pine":
        for i in range(4):
            f = i / 4
            bmesh.ops.create_cone(bm, cap_ends=True, segments=20, radius1=height * 0.24 * (1 - f * 0.72), radius2=0.0,
                                  depth=height * 0.36, matrix=Matrix.Translation((0, 0, height * (0.33 + f * 0.62))))
    else:
        flat, wide, mid, puffs = {"acacia": (0.3, 0.5, 0.86, 11), "bush": (0.75, 0.5, 0.42, 9), "birch": (1.35, 0.17, 0.66, 9),
                                  "baobab": (0.45, 0.36, 0.86, 10)}.get(kind, (0.85, 0.27, 0.7, 11))
        for i in range(puffs):
            turn, out = i * 2.399, (0.0 if i == 0 else rnd.uniform(0.55, 0.8)) * wide * height
            r = height * wide * (0.72 if i == 0 else rnd.uniform(0.42, 0.56))
            z = height * mid + (0 if i == 0 else rnd.uniform(-0.45, 0.65) * wide * flat * height)
            bmesh.ops.create_icosphere(bm, subdivisions=3, radius=r, matrix=Matrix.Translation((math.cos(turn) * out, math.sin(turn) * out, z))
                                       @ Matrix.Diagonal((1, 1, max(0.45, min(1.1, flat)), 1)))
    bm.to_mesh(crown)
    bm.free()
    for p in crown.polygons:
        p.use_smooth = True
    crown.materials.append(aro_toon(None, leaf, 0.62))
    return me, crown

def _aro_put(name, me, spot, turn, size, parent=None):
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    if parent is None:
        o.location, o.rotation_euler, o.scale = spot, (0, 0, turn), (size,) * 3
    else:
        o.parent = parent
    return o

def _aro_is_cartoon(style):
    return style == "cartoon" if style else bpy.context.scene.view_settings.view_transform == "Standard"

def aro_tree(kind="oak", height=None, location=(0.0, 0.0, 0.0), seed=1, season="summer", wind=1.0, style=None):
    # One tree with its foot at location. kind: oak, ash, birch, pine, acacia, baobab, palm or bush; seed gives another
    # tree of the same kind; season: spring, summer, autumn, winter (bare) or dry (pines and palms stay green); wind 0 (still) to 3 (storm).
    if kind not in ARO_TREES:
        raise ValueError(f"No tree named {kind!r}. Choose from: {', '.join(ARO_TREES)}.")
    if season not in ARO_SEASONS:
        raise ValueError(f"No season named {season!r}. Choose from: {', '.join(ARO_SEASONS)}.")
    height, wind = float(height or ARO_TREES[kind]["height"]), max(0.0, min(3.0, float(wind)))
    if _aro_is_cartoon(style):
        me, crown = _aro_cartoon_tree(kind, height, seed, season)
        tree = _aro_put(f"ARO {kind}", me, location, seed * 2.399, 1.0)
        if crown is not None:
            puff = _aro_put(f"ARO {kind} crown", crown, None, 0, 1, tree)
            aro_outline(puff, height * 0.006)
        if kind != "palm":
            aro_outline(tree, height * 0.006)
    else:
        tree = _aro_put(f"ARO {kind}", _aro_tree_mesh(kind, height, seed, season, wind), location, seed * 2.399, 1.0)
    _aro_sway(tree, wind, seed)
    return tree

def _aro_spots(area, count, apart, keep_clear, rnd):
    # Random places in area (x0, y0, x1, y1), not too close to each other and never inside keep_clear circles (x, y, r).
    x0, y0, x1, y1 = area
    spots = []
    for _ in range(count * 40):
        if len(spots) >= count:
            break
        x, y = rnd.uniform(min(x0, x1), max(x0, x1)), rnd.uniform(min(y0, y1), max(y0, y1))
        if all((x - c[0]) ** 2 + (y - c[1]) ** 2 > c[2] ** 2 for c in keep_clear) and \
                all((x - s[0]) ** 2 + (y - s[1]) ** 2 > apart ** 2 for s in spots):
            spots.append((x, y))
    return spots

def _aro_floor(ground, x, y):
    # The height of the ground object under (x, y), so trees and grass stand on hills too.
    if ground is None:
        return 0.0
    bpy.context.view_layer.update()
    inv = ground.matrix_world.inverted()
    a, b = inv @ Vector((x, y, 1000.0)), inv @ Vector((x, y, -1000.0))
    ev = ground.evaluated_get(bpy.context.evaluated_depsgraph_get())
    hit, p, _, _ = ev.ray_cast(a, (b - a).normalized())
    return (ground.matrix_world @ p).z if hit else 0.0

def aro_trees(kinds=("oak", "ash"), count=12, area=(-20, 5, 20, 40), height=None, apart=3.0, keep_clear=(), seed=1,
              season="summer", wind=1.0, ground=None, style=None):
    # A wood or a row of trees: count trees of the given kinds inside area (x0, y0, x1, y1), standing on the ground
    # object if one is given. keep_clear is a list of circles (x, y, radius) that stay empty: the subject, a road, the
    # camera. They are drawn with less detail than aro_tree and share a few meshes, so a wood stays quick to render:
    # put aro_tree where the camera comes close.
    import random as _random
    kinds, rnd, made, first = [kinds] if isinstance(kinds, str) else list(kinds), _random.Random(f"wood-{seed}"), [], {}
    for i, (x, y) in enumerate(_aro_spots(area, min(int(count), 200), apart, keep_clear, rnd)):
        kind, look = rnd.choice(kinds), rnd.randrange(3)
        turn, size, spot = rnd.uniform(0, 6.28), rnd.uniform(0.78, 1.18), (x, y, _aro_floor(ground, x, y) - 0.03)
        mould = first.get((kind, look))
        if mould is None:
            o = aro_tree(kind, height, spot, seed * 10 + look, season, 0, style) if _aro_is_cartoon(style) else \
                _aro_put(f"ARO {kind}", _aro_tree_mesh(kind, float(height or ARO_TREES[kind]["height"]), seed * 10 + look, season,
                                                      max(0.0, min(3.0, float(wind))), True), spot, 0, 1.0)
            first[(kind, look)] = o
        else:
            o = mould.copy()
            bpy.context.scene.collection.objects.link(o)
            for child in mould.children:
                c = child.copy()
                c.parent = o
                bpy.context.scene.collection.objects.link(c)
        o.location, o.rotation_euler, o.scale = spot, (0, 0, turn), (size,) * 3
        made.append(o)
    for i, o in enumerate(made):
        _aro_sway(o, max(0.0, min(3.0, float(wind))), i + seed)
    return made

def aro_grass(area=(-5, -5, 5, 5), height=0.12, color=(0.07, 0.17, 0.025), density=1.0, keep_clear=(), wind=1.0, seed=1, ground=None):
    # Real blades of grass over area (x0, y0, x1, y1): for the part of the ground near the camera (up to about 20 x 20 m;
    # farther away use aro_pbr(ground, "grass")). Patches share their mesh.
    import random as _random
    rnd, x0, y0, x1, y1 = _random.Random(f"grass-{seed}"), *area
    side = max(0.5, ((abs(x1 - x0) * abs(y1 - y0)) / 160) ** 0.5)
    blades, moulds, made = int(min(2600, 520 * density * side * side * (0.12 / max(0.03, height)) ** 0.5)), [], []
    leaf = _aro_foliage(tuple(color)[:3], wind, height * 0.25, 0.03)
    for k in range(3):
        mesh = _AroMesh()
        for _ in range(max(40, blades)):
            p = Vector((rnd.uniform(-0.55, 0.55) * side, rnd.uniform(-0.55, 0.55) * side, 0))
            turn, tall = rnd.uniform(0, 6.28), height * rnd.uniform(0.45, 1.3)
            out, w = Vector((math.cos(turn), math.sin(turn), 0)), max(0.0022, height * 0.022) * max(1.0, side * 0.8)
            s, bend = Vector((-out.y, out.x, 0)) * w, tall * rnd.uniform(0.1, 0.65)
            mesh.add([p - s, p + s, p + out * bend * 0.3 + s * 0.8 + Vector((0, 0, tall * 0.55)),
                      p + out * bend * 0.3 - s * 0.8 + Vector((0, 0, tall * 0.55)), p + out * bend + Vector((0, 0, tall))],
                     [(0, 1, 2, 3), (3, 2, 4)], rnd.uniform(0.05, 0.95), [(Vector((0, 0, 1)) + out * 0.35).normalized()] * 5)
        me = mesh.build(f"ARO grass {k}", 1.0)
        me.materials.append(leaf)
        me.materials.append(leaf)
        moulds.append(me)
    nx, ny = max(1, round(abs(x1 - x0) / side)), max(1, round(abs(y1 - y0) / side))
    for i in range(nx):
        for j in range(ny):
            x, y = min(x0, x1) + (i + 0.5) * abs(x1 - x0) / nx, min(y0, y1) + (j + 0.5) * abs(y1 - y0) / ny
            if any((x - c[0]) ** 2 + (y - c[1]) ** 2 < (c[2] + side * 0.6) ** 2 for c in keep_clear):
                continue
            made.append(_aro_put("ARO grass", rnd.choice(moulds), (x, y, _aro_floor(ground, x, y)), rnd.randrange(4) * math.pi / 2, 1.0))
    return made

# ---- Physics (simulated by Blender on the CPU; ARO steps every frame from 1, so every render chunk agrees) ----
ARO_CLOTH = {  # mass (kg), stiffness (tension/compression, shear, bending), air damping
    "silk": (0.15, 5, 2, 0.05, 1.0), "cotton": (0.3, 15, 5, 0.5, 1.0), "linen": (0.4, 20, 8, 1.5, 1.0),
    "denim": (1.0, 40, 40, 10, 1.0), "leather": (0.4, 80, 80, 150, 1.0), "rubber": (3.0, 15, 15, 25, 1.0),
    "flag": (0.2, 15, 5, 0.3, 2.0), "canvas": (0.6, 30, 20, 5, 1.0)}

def _aro_detail(obj, cuts):
    # Cloth needs vertices to bend: a 4-corner plane would stay flat. Subdivides a simple mesh to about cuts x cuts.
    import bmesh
    if obj.type != "MESH" or len(obj.data.vertices) >= 200:
        return
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.subdivide_edges(bm, edges=bm.edges[:], cuts=max(1, int(cuts)), use_grid_fill=True)
    bm.to_mesh(obj.data)
    bm.free()

def _aro_side_group(obj, side):
    # A vertex group with the vertices on one side of the object, in its own axes: "top", "bottom", "left", "right"
    # or "corners". For a plane lying flat, "top" is its far edge (+Y), so a flat banner can hang from it.
    vs = obj.data.vertices
    if not vs or side not in ("top", "bottom", "left", "right", "corners"):
        return None
    lo = [min(v.co[i] for v in vs) for i in range(3)]
    hi = [max(v.co[i] for v in vs) for i in range(3)]
    tol = [max((hi[i] - lo[i]) * 0.01, 1e-5) for i in range(3)]
    up = 1 if hi[2] - lo[2] < 1e-4 else 2
    near = lambda c, i, end: c[i] >= hi[i] - tol[i] if end else c[i] <= lo[i] + tol[i]
    test = {"top": lambda c: near(c, up, True), "bottom": lambda c: near(c, up, False),
            "left": lambda c: near(c, 0, False), "right": lambda c: near(c, 0, True),
            "corners": lambda c: (near(c, 0, False) or near(c, 0, True)) and (near(c, 1, False) or near(c, 1, True))}[side]
    g = obj.vertex_groups.new(name=f"ARO pin {side}")
    g.add([v.index for v in vs if test(v.co)], 1.0, "REPLACE")
    return g

def aro_cloth(obj, kind="cotton", pin=None, cuts=24, smooth=True, self_collision=False):
    # Makes obj a cloth: kind is silk, cotton, linen, denim, leather, rubber, flag or canvas. pin holds one side still
    # ("top" for a curtain or banner, "left" for a flag on its pole, "corners" for a hammock). It falls, drapes and
    # flutters by itself; give it something to land on (aro_collider) and wind (aro_wind). Keep it under ~3000 vertices.
    _aro_detail(obj, cuts)
    m = obj.modifiers.new("ARO cloth", "CLOTH")
    st = m.settings
    mass, stretch, shear, bend, air = ARO_CLOTH.get(kind, ARO_CLOTH["cotton"])
    st.quality, st.mass, st.air_damping = 6, mass, air
    st.tension_stiffness = st.compression_stiffness = stretch
    st.shear_stiffness, st.bending_stiffness = shear, bend
    m.collision_settings.use_collision = True
    m.collision_settings.distance_min = 0.006
    m.collision_settings.use_self_collision = bool(self_collision)
    st.effector_weights.wind = 40.0  # cloth catches the wind strongly; see aro_wind
    g = _aro_side_group(obj, pin)
    if g is not None:
        st.vertex_group_mass = g.name
    if smooth:
        sub = obj.modifiers.new("ARO smooth", "SUBSURF")
        sub.levels = sub.render_levels = 1
        for p in obj.data.polygons:
            p.use_smooth = True
    return m

def aro_collider(obj, friction=5.0, thickness=0.01):
    # Cloth and soft bodies bump into obj instead of passing through it (floors, tables, furniture, rocks).
    m = obj.modifiers.new("ARO collision", "COLLISION")
    obj.collision.cloth_friction = friction
    obj.collision.thickness_outer = thickness
    return m

def _aro_rigid_world():
    sc = bpy.context.scene
    if sc.rigidbody_world is None:
        with bpy.context.temp_override(scene=sc):
            bpy.ops.rigidbody.world_add()
    w = sc.rigidbody_world
    if w.collection is None:
        w.collection = bpy.data.collections.new("ARO rigid bodies")
    w.substeps_per_frame, w.solver_iterations = 10, 10
    w.effector_weights.wind = 0.02  # wind nudges solid objects a little; it is mostly for cloth
    return w

def aro_rigid(obj, kind="active", mass=1.0, bounce=0.3, friction=0.5, shape="CONVEX_HULL"):
    # Real gravity and collisions: "active" objects fall, bounce, tumble and knock each other over; "passive" ones
    # (floor, ramp, table) stay put but are solid. shape: BOX, SPHERE, CYLINDER, CONVEX_HULL, or MESH (exact, slower).
    # An active object can also be keyframed first (set obj.rigid_body.kinematic = True while it is held).
    w = _aro_rigid_world()
    if obj.name not in w.collection.objects:
        w.collection.objects.link(obj)
    rb = obj.rigid_body
    rb.type = "PASSIVE" if kind == "passive" else "ACTIVE"
    rb.mass, rb.restitution, rb.friction, rb.collision_shape = mass, bounce, friction, shape
    rb.collision_margin = 0.002
    rb.use_margin = True
    return rb

ARO_SOFT = {  # mass, stretch, bending, inner air pressure, internal springs (jelly stays filled), how much wind moves it
    "squishy": (0.4, 15, 2, 6.0, False, 0.3), "balloon": (0.05, 8, 0.2, 3.0, False, 2.0),
    "jelly": (0.8, 4, 0.5, 2.0, True, 0.2)}

def aro_soft(obj, kind="squishy", cuts=0):
    # A soft object that keeps its volume: a closed cloth skin filled with air (Blender's pressure cloth). "squishy" is
    # a rubber ball that lands, squashes and bounces; "balloon" is light and floppy; "jelly" wobbles and sags. obj must
    # be a closed mesh (a sphere, a cube, a blob), ideally 300 to 2000 vertices. Pair it with aro_collider surfaces.
    if cuts:
        _aro_detail(obj, cuts)
    m = obj.modifiers.new("ARO soft body", "CLOTH")
    st = m.settings
    mass, stretch, bend, pressure, inner, wind = ARO_SOFT.get(kind, ARO_SOFT["squishy"])
    st.quality, st.mass, st.air_damping = 6, mass, 1.0
    st.tension_stiffness = st.compression_stiffness = st.shear_stiffness = stretch
    st.bending_stiffness = bend
    st.use_pressure, st.uniform_pressure_force = True, pressure
    st.use_internal_springs = inner
    st.effector_weights.wind = wind  # a balloon drifts in the wind; a rubber ball or a jelly barely moves
    m.collision_settings.use_collision = True
    m.collision_settings.distance_min = 0.008
    for p in getattr(obj.data, "polygons", []):
        p.use_smooth = True
    return m

def aro_wind(strength=5.0, direction=(1.0, 0.3, 0.0), noise=0.6, location=(0.0, 0.0, 1.0)):
    # Wind with gusts along direction, strength 1 (light breeze) to 10 (storm): flags wave, curtains billow, cloth
    # flutters as it falls. Cloth only feels the part of the wind that hits its face, so for a flag aim the wind along
    # the flag with a slight angle across it (the default direction does that for a flag in the XZ plane).
    sc = bpy.context.scene
    with bpy.context.temp_override(scene=sc, view_layer=bpy.context.view_layer):
        bpy.ops.object.effector_add(type="WIND", location=location)
    o = bpy.context.view_layer.objects.active
    o.name = "ARO wind"
    o.rotation_euler = Vector(direction).to_track_quat("Z", "Y").to_euler()
    o.field.strength, o.field.noise, o.field.flow = max(0.0, min(float(strength), 10.0)) * 40.0, noise, 0.0
    o.field.seed = 7  # Blender seeds the gusts from the clock: a fixed seed makes every render chunk see the same wind
    return o
"""

BLENDER_WRAPPER = r"""
import bpy, json, os, sys, traceback
from mathutils import Vector

a = json.loads(sys.argv[sys.argv.index("--") + 1])
bpy.ops.wm.read_factory_settings(use_empty=True)
if a.get("source"):
    # Converting an existing model (e.g. an ARO 3D GLB) to other formats.
    try:
        bpy.ops.import_scene.gltf(filepath=a["source"])
    except Exception:
        traceback.print_exc()
        print("ARO: the model could not be opened.")
        sys.exit(5)
if a.get("sim_blend"):
    # A render chunk of a scene with physics: the preview's baked scene (same objects, the simulation already in it),
    # so every chunk shows exactly the same motion and nothing is simulated again.
    try:
        bpy.ops.wm.open_mainfile(filepath=a["sim_blend"], load_ui=False)
    except Exception:
        traceback.print_exc()
        print("ARO: the baked scene could not be opened.")
        sys.exit(5)
elif a.get("script"):
    import random
    random.seed(0)  # an animation is rendered in chunks, each in its own Blender: every chunk must build the same scene
    anim = a.get("anim") or {}
    g = {"__name__": "__main__", "bpy": bpy, "ARO_FRAMES": int(anim.get("frames", 250)), "ARO_FPS": int(anim.get("fps", 24)),
         "ARO_ASSETS_DIR": a.get("assets") or ""}
    try:
        if a.get("kit"):
            with open(a["kit"], encoding="utf-8") as f:
                exec(compile(f.read(), "aro_kit.py", "exec"), g)  # aro_look, aro_hdri, aro_pbr, aro_toon, ...
        with open(a["script"], encoding="utf-8") as f:
            exec(compile(f.read(), "scene.py", "exec"), g)
    except SystemExit:
        raise
    except Exception:
        traceback.print_exc()
        sys.exit(2)

scene = bpy.context.scene
solids = [o for o in scene.objects if o.type in ("MESH", "CURVE", "SURFACE", "META", "FONT") and not o.hide_render]
if not solids:
    print("ARO: the script made no objects to export.")
    sys.exit(3)
if a.get("anim"):
    with open(a["anim_script"], encoding="utf-8") as f:
        exec(compile(f.read(), "aro_animation.py", "exec"))
    sys.exit(0)
if a.get("glb"):
    bpy.ops.export_scene.gltf(filepath=a["glb"], export_format="GLB", export_apply=True)

# Other formats, before ARO's own camera and light are added. Units: metres (FBX, OBJ), millimetres (STL, for printers).
# ARO 3D's GLBs also hold lower detail levels (extras aro_lod.level > 0) and a collision hull (aro_collider /
# aro_collision_group) that would sit on top of the model. FBX keeps the detail levels (named *_LOD0.._LOD3, so Unity
# makes an LOD Group) but not the hull; OBJ and STL get only the full-detail model.
def _marked(o, test):
    while o is not None:
        if test(o):
            return True
        o = o.parent
    return False

def _is_hull(o):
    return bool(o.get("aro_collider") or o.get("aro_collision_group"))

def _is_lower_lod(o):
    lod = o.get("aro_lod")
    try:
        return int(lod.get("level", 0)) > 0
    except Exception:
        return False

def _select(keep):
    for o in scene.objects:
        o.select_set(bool(keep(o)))

exported = []
for fmt, path in (a.get("exports") or {}).items():
    try:
        if fmt == "fbx":
            # Unity / Unreal: Y up, -Z forward, scale applied, textures embedded.
            _select(lambda o: not _marked(o, _is_hull))
            bpy.ops.export_scene.fbx(filepath=path, use_selection=True, object_types={"MESH", "ARMATURE", "EMPTY", "OTHER"},
                                     apply_scale_options="FBX_SCALE_ALL", axis_forward="-Z", axis_up="Y", bake_space_transform=True,
                                     mesh_smooth_type="FACE", add_leaf_bones=False, path_mode="COPY", embed_textures=True)
        elif fmt == "obj":
            folder = os.path.dirname(path)
            for img in bpy.data.images:  # textures packed inside a GLB are written next to the OBJ
                if img.packed_file is not None and img.source == "FILE":
                    name = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in img.name)[:60] or "texture"
                    ext = ".jpg" if img.file_format == "JPEG" else ".png"
                    img.filepath_raw = os.path.join(folder, name + ext)
                    img.save()
            _select(lambda o: not _marked(o, _is_hull) and not _marked(o, _is_lower_lod))
            bpy.ops.wm.obj_export(filepath=path, export_selected_objects=True, apply_modifiers=True, export_materials=True,
                                  forward_axis="NEGATIVE_Z", up_axis="Y", path_mode="COPY")
        elif fmt == "stl":
            _select(lambda o: not _marked(o, _is_hull) and not _marked(o, _is_lower_lod))
            bpy.ops.wm.stl_export(filepath=path, export_selected_objects=True, apply_modifiers=True, global_scale=1000.0)
        else:
            continue
        if os.path.isfile(path):
            exported.append(fmt)
    except Exception:
        traceback.print_exc()
        print(f"ARO: the {fmt} export failed.")

pts = [o.matrix_world @ Vector(c) for o in solids for c in o.bound_box]
lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
center, size = (lo + hi) / 2, max((hi - lo).length, 0.01)
meshes = [o for o in solids if o.type == "MESH"]
facts = {
    "objects": len(solids),
    "vertices": sum(len(o.data.vertices) for o in meshes),
    "faces": sum(len(o.data.polygons) for o in meshes),
    "size_m": [round(v, 3) for v in (hi - lo)],
    "formats": exported,
}
if not a.get("png"):  # a conversion: no pictures
    with open(a["facts"], "w") as f:
        json.dump(facts, f)
    print("ARO: exported", json.dumps(facts))
    sys.exit(0)
if scene.camera is None:
    cam = bpy.data.objects.new("ARO camera", bpy.data.cameras.new("ARO camera"))
    scene.collection.objects.link(cam)
    cam.location = center + Vector((1.0, -1.25, 0.8)).normalized() * size * 1.9
    cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()
    cam.data.clip_end = size * 20
    scene.camera = cam
if not any(o.type == "LIGHT" for o in scene.objects):
    sun = bpy.data.objects.new("ARO sun", bpy.data.lights.new("ARO sun", "SUN"))
    sun.data.energy = 3.0
    sun.rotation_euler = (0.75, 0.15, 0.6)
    scene.collection.objects.link(sun)
if scene.world is None:
    scene.world = bpy.data.worlds.new("World")
scene.world.use_nodes = True
bg = scene.world.node_tree.nodes.get("Background")
if bg is not None and not a.get("keep_world"):
    bg.inputs[0].default_value = (0.32, 0.34, 0.38, 1.0)
    bg.inputs[1].default_value = 0.8
scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = int(a.get("samples", 24))
scene.cycles.use_denoising = True
scene.render.resolution_x = scene.render.resolution_y = 640
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.filepath = a["png"]
try:
    bpy.ops.render.render(write_still=True)
except Exception:
    traceback.print_exc()
views = False
if a.get("views"):
    # A 2x2 sheet like ARO 3D's: front, right (top row), back, left (bottom row), so problems on any side show up.
    try:
        import numpy as np
        hero = scene.camera
        vc = bpy.data.objects.new("ARO views", bpy.data.cameras.new("ARO views"))
        scene.collection.objects.link(vc)
        vc.data.clip_end = size * 20
        scene.camera = vc
        scene.cycles.samples = 16
        scene.cycles.use_denoising = False  # four small renders: denoising costs more than it gives here
        scene.render.resolution_x = scene.render.resolution_y = 320
        tiles = {}
        for name, (dx, dy) in (("front", (0, -1)), ("right", (1, 0)), ("back", (0, 1)), ("left", (-1, 0))):
            vc.location = center + Vector((dx, dy, 0.45)).normalized() * size * 1.45
            vc.rotation_euler = (center - vc.location).to_track_quat("-Z", "Y").to_euler()
            scene.render.filepath = f"{a['views']}.{name}.png"
            bpy.ops.render.render(write_still=True)
            img = bpy.data.images.load(scene.render.filepath)
            px = np.empty(320 * 320 * 4, dtype=np.float32)
            img.pixels.foreach_get(px)
            tiles[name] = px.reshape(320, 320, 4)
        # Blender stores rows bottom-up, so the bottom row of the sheet comes first.
        sheet = np.vstack([np.hstack([tiles["back"], tiles["left"]]), np.hstack([tiles["front"], tiles["right"]])])
        out = bpy.data.images.new("ARO views sheet", 640, 640, alpha=True)
        out.pixels.foreach_set(sheet.ravel())
        out.filepath_raw, out.file_format = a["views"], "PNG"
        out.save()
        views = True
        scene.camera = hero
    except Exception:
        traceback.print_exc()
facts["views"] = views
with open(a["facts"], "w") as f:
    json.dump(facts, f)
print("ARO: exported", json.dumps(facts))
"""


# Animations (ARO Animation): renders with EEVEE (software OpenGL through Xvfb on the CPU worker). Either a preview (four
# frames at the start, a third, two thirds and the end, as one 2x2 sheet) or a range of frames, stopping before
# `deadline` so the frames done so far can still be encoded and uploaded; the caller asks for the rest in another job.
ANIMATION_SCRIPT = r"""
import sys, time, traceback
import numpy as np
an = a["anim"]
SIM_BUDGET = float(an.get("sim_budget", 150))  # seconds of simulation allowed for the whole video
total, fps = max(1, int(an["frames"])), int(an.get("fps", 24))
scene.render.fps, scene.render.fps_base = fps, 1.0
scene.frame_start, scene.frame_end = 1, total
pts = [o.matrix_world @ Vector(c) for o in solids for c in o.bound_box]
lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
center, size = (lo + hi) / 2, max((hi - lo).length, 0.01)
made_camera = scene.camera is None
if made_camera:
    # No camera in the script: a slow quarter turn around the scene, so a still scene still makes a video.
    import math
    rig = bpy.data.objects.new("ARO orbit", None)
    scene.collection.objects.link(rig)
    rig.location = center
    cam = bpy.data.objects.new("ARO camera", bpy.data.cameras.new("ARO camera"))
    scene.collection.objects.link(cam)
    cam.parent = rig
    cam.location = Vector((1.0, -1.25, 0.6)).normalized() * size * 1.6
    cam.rotation_euler = (-cam.location).to_track_quat("-Z", "Y").to_euler()
    cam.data.clip_end = size * 20
    scene.camera = cam
    rig.rotation_euler = (0, 0, 0)
    rig.keyframe_insert("rotation_euler", frame=1)
    rig.rotation_euler = (0, 0, math.radians(90))
    rig.keyframe_insert("rotation_euler", frame=total)
    for fc in rig.animation_data.action.fcurves:
        for k in fc.keyframe_points:
            k.interpolation = "BEZIER"
if not any(o.type == "LIGHT" for o in scene.objects):
    sun = bpy.data.objects.new("ARO sun", bpy.data.lights.new("ARO sun", "SUN"))
    sun.data.energy = 3.0
    sun.rotation_euler = (0.75, 0.15, 0.6)
    scene.collection.objects.link(sun)
if scene.world is None:
    scene.world = bpy.data.worlds.new("World")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (0.32, 0.34, 0.38, 1.0)

# Physics (cloth, soft bodies, rigid bodies, particles). Blender simulates a frame only right after the one before it,
# and rendering (motion blur samples in-between moments) would disturb a live simulation. So ARO bakes every simulation
# into Blender's cache from frame 1 before it renders anything: the preview bakes the whole video, a chunk bakes up to
# its last frame. Baking is deterministic (same image, same script, same frames), so all chunks agree where they meet.
SIM_TYPES = ("CLOTH", "SOFT_BODY", "PARTICLE_SYSTEM", "DYNAMIC_PAINT")
if any(m.type == "FLUID" for o in scene.objects for m in getattr(o, "modifiers", [])):
    print("ARO: fluid, smoke and fire simulations are not supported (they need hours of baking). Use cloth "
          "(aro_cloth), rigid bodies (aro_rigid), soft bodies (aro_soft) or wind (aro_wind), or fake the effect "
          "with animated shapes and materials.")
    sys.exit(2)
rbw = scene.rigidbody_world
rigid = rbw is not None and rbw.enabled and rbw.collection is not None and len(rbw.collection.objects) > 0
caches = [m.point_cache for o in scene.objects for m in getattr(o, "modifiers", [])
          if m.type in ("CLOTH", "SOFT_BODY") and getattr(m, "point_cache", None) is not None]
caches += [p.point_cache for o in scene.objects for p in getattr(o, "particle_systems", [])]
if rigid:
    caches.append(rbw.point_cache)
physics = rigid or any(m.type in SIM_TYPES for o in scene.objects for m in getattr(o, "modifiers", []))
sim_seconds, sim_saved = 0.0, False
from_preview = physics and bool(caches) and all(pc.is_baked for pc in caches)  # opened from the preview's sim.blend
if physics and not from_preview:
    upto = total if an.get("preview") else min(total, int(an["end"]))
    if an.get("preview"):
        # A quick trial on the first second, so a far too heavy scene is sent back with advice instead of timing out.
        trial = min(total, 12)
        for pc in caches:
            pc.frame_start, pc.frame_end = 1, trial
        t0 = time.time()
        with bpy.context.temp_override(scene=scene):
            bpy.ops.ptcache.bake_all(bake=True)
        per = (time.time() - t0) / trial
        if per * total > SIM_BUDGET:
            print(f"ARO: the simulation is too slow: about {per:.2f} s a frame, {per * total:.0f} s for {total} "
                  f"frames (the limit is {SIM_BUDGET:.0f} s). Use fewer cloth vertices (cuts=16 or less, under about "
                  "2000 vertices), fewer rigid bodies (under about 60), simple collision shapes (BOX, SPHERE, "
                  "CONVEX_HULL, not MESH) and no self-collision.")
            sys.exit(2)
        with bpy.context.temp_override(scene=scene):
            bpy.ops.ptcache.free_bake_all()
    for pc in caches:
        pc.frame_start, pc.frame_end = 1, upto
    t0 = time.time()
    with bpy.context.temp_override(scene=scene):
        bpy.ops.ptcache.bake_all(bake=True)
    sim_seconds = time.time() - t0
    if an.get("preview") and a.get("sim_out"):
        # The baked scene (simulation kept inside the file) for the render chunks; ARO's camera and light are in it.
        try:
            bpy.ops.wm.save_as_mainfile(filepath=a["sim_out"], compress=True, copy=True)
            sim_saved = True
        except Exception:
            traceback.print_exc()

def poses(frame):
    scene.frame_set(frame)
    return [tuple(round(v, 4) for row in o.matrix_world for v in row) for o in scene.objects]
keyframes = [1, max(1, round(total / 3)), max(1, round(2 * total / 3)), total]
# With physics, things move by themselves (and jumping to the check frames would undo the simulation in a chunk).
moving = physics or len({tuple(poses(f)) for f in keyframes}) > 1 or any(
    getattr(d, "animation_data", None) is not None and d.animation_data.action is not None
    for d in [*bpy.data.materials, *bpy.data.lights, *bpy.data.worlds, *bpy.data.shape_keys, *bpy.data.node_groups]) or any(
    m.type in ("WAVE", "OCEAN") for o in scene.objects for m in getattr(o, "modifiers", []))

scene.render.engine = "BLENDER_EEVEE_NEXT"
scene.eevee.taa_render_samples = int(an.get("samples", 8))
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGB"
w, h = int(an["width"]), int(an["height"])
facts = {"frames": total, "fps": fps, "moving": bool(moving), "camera": not made_camera, "objects": len(solids),
         "physics": bool(physics), "simulation_seconds": round(sim_seconds, 1), "sim_saved": sim_saved,
         "sim_from_preview": bool(from_preview)}
if an.get("preview"):
    # Four small frames as a 2x2 sheet: start and a third (top row), two thirds and the end (bottom row).
    tw = 480
    th = max(2, round(tw * h / w / 2) * 2)
    scene.render.resolution_x, scene.render.resolution_y = tw, th
    tiles, times = [], []
    for f in keyframes:
        scene.frame_set(f)
        scene.render.filepath = f"{a['png']}.{f}.png"
        t = time.time()
        bpy.ops.render.render(write_still=True)
        times.append(time.time() - t)
        img = bpy.data.images.load(scene.render.filepath)
        px = np.empty(tw * th * 4, dtype=np.float32)
        img.pixels.foreach_get(px)
        tiles.append(px.reshape(th, tw, 4))
    sheet = np.vstack([np.hstack([tiles[2], tiles[3]]), np.hstack([tiles[0], tiles[1]])])  # rows are stored bottom-up
    out = bpy.data.images.new("ARO preview sheet", tw * 2, th * 2, alpha=True)
    out.pixels.foreach_set(sheet.ravel())
    out.filepath_raw, out.file_format = a["png"], "PNG"
    out.save()
    facts.update({"preview_frames": keyframes, "seconds_per_small_frame": round(sum(times[1:]) / max(1, len(times) - 1), 2)})
else:
    scene.render.resolution_x, scene.render.resolution_y = w, h
    first, last = max(1, int(an["start"])), min(total, int(an["end"]))
    deadline, took, done = float(an["deadline"]), 0.0, first - 1
    for f in range(first, last + 1):
        if f > first and time.time() + took * 1.15 > deadline:
            break
        t = time.time()
        scene.frame_set(f)
        scene.render.filepath = os.path.join(a["frames_dir"], f"{f:05d}.png")
        bpy.ops.render.render(write_still=True)
        took = time.time() - t
        done = f
        print(f"ARO frame {f} {took:.1f}s", flush=True)
    facts.update({"first": first, "last": done, "seconds_per_frame": round(took, 2)})
with open(a["facts"], "w") as fh:
    json.dump(facts, fh)
print("ARO: animation", json.dumps(facts))
"""

# Extra formats a Blender job can deliver: file in the job folder → (what is uploaded, content type).
MODEL_FORMATS = {
    "fbx": ("out/model.fbx", "application/octet-stream"),  # Unity, Unreal, most game engines
    "obj": ("out/obj/model.obj", "application/zip"),        # uploaded as a zip with its .mtl and textures
    "stl": ("out/model.stl", "model/stl"),                  # 3D printing, millimetres
}


def render_blender(inp: dict, work: str, timeout: int, progress=None) -> dict:
    """Builds a model from a bpy script (or opens `source_url`, a GLB, to convert it), exports a GLB and the requested
    `formats`, renders the preview and views when asked, and uploads everything to its one-time link."""
    code = str(inp.get("code") or "")
    source_url = str(inp.get("source_url") or "")
    if len(code.encode("utf-8")) > MAX_SCRIPT_BYTES:
        return {"error": "The Blender script is too large."}
    if not code.strip() and not source_url.startswith("https://"):
        return {"error": "The Blender script is missing."}
    uploads = inp.get("format_upload_urls") if isinstance(inp.get("format_upload_urls"), dict) else {}
    formats = [f for f in (inp.get("formats") or []) if f in MODEL_FORMATS and str(uploads.get(f) or "").startswith("https://")]
    glb_url = str(inp.get("upload_url") or "")
    if not glb_url.startswith("https://") and not formats:
        return {"error": "No upload link for the model."}
    project = f"{work}/blender"
    os.makedirs(f"{project}/out/obj")
    if code.strip():
        with open(f"{project}/scene.py", "w", encoding="utf-8") as f:
            f.write(code)
    with open(f"{project}/aro_wrapper.py", "w", encoding="utf-8") as f:
        f.write(BLENDER_WRAPPER)
    with open(f"{project}/aro_kit.py", "w", encoding="utf-8") as f:
        f.write(KIT_SCRIPT)
    if source_url.startswith("https://"):
        _stage(progress, "downloading")
        try:
            _download(source_url, f"{project}/source.glb", limit=MAX_GLB_BYTES)
        except Exception as e:  # noqa: BLE001
            return {"error": f"The model could not be downloaded ({type(e).__name__})."}
    render = str(inp.get("poster_upload_url") or "").startswith("https://")
    args = {"script": f"{project}/scene.py" if code.strip() else "", "source": f"{project}/source.glb" if source_url else "",
            "glb": f"{project}/model.glb" if glb_url.startswith("https://") else "",
            "png": f"{project}/preview.png" if render else "", "facts": f"{project}/facts.json", "samples": 24,
            "views": f"{project}/views.png" if render and str(inp.get("views_upload_url") or "").startswith("https://") else "",
            "exports": {f: f"{project}/{MODEL_FORMATS[f][0]}" for f in formats},
            "kit": f"{project}/aro_kit.py", "assets": ASSETS_DIR}
    subprocess.run(["chown", "-R", f"{USER}:{USER}", work], check=True)
    _stage(progress, "building" if code.strip() else "converting")
    r = _run([f"{BLENDER_DIR}/blender", "-b", "--factory-startup", "-noaudio", "--python-exit-code", "4",
              "--python", f"{project}/aro_wrapper.py", "--", json.dumps(args)], project, timeout,
             {"BLENDER_USER_CONFIG": f"{project}/.config", "BLENDER_USER_SCRIPTS": f"{project}/.scripts"})
    glb = args["glb"]
    if r["exit_code"] != 0 or (glb and not os.path.isfile(glb)):
        why = {2: "The script stopped with an error.", 3: "The script made no objects.", 5: "The model could not be opened.",
               124: "Blender took too long."}.get(r["exit_code"], "Blender did not finish.")
        return {**r, "exit_code": r["exit_code"] or 1, "output": f"{why}\n{r['output']}"}
    try:
        with open(args["facts"], encoding="utf-8") as f:
            facts = json.load(f)
    except (OSError, ValueError):
        facts = {}
    # The files to upload: [(format, local file, link, content type)]
    files = []
    if glb:
        files.append(("glb", glb, glb_url, "model/gltf-binary"))
    for fmt in formats:
        if fmt not in (facts.get("formats") or []):
            continue
        local = args["exports"][fmt]
        if fmt == "obj":  # the .obj, its .mtl and textures, in one zip
            local = shutil.make_archive(f"{project}/out/model-obj", "zip", f"{project}/out/obj")
        files.append((fmt, local, uploads[fmt], MODEL_FORMATS[fmt][1]))
    for fmt, local, _, _ in files:
        if os.path.getsize(local) > MAX_GLB_BYTES:
            return {**r, "exit_code": 1, "output": f"The {fmt.upper()} file is larger than 50 MB."}
    _stage(progress, "uploading")
    for _, local, url, mime in files:
        _put(url, local, mime)
    poster = False
    if render and os.path.isfile(args["png"]):
        _put(inp["poster_upload_url"], args["png"], "image/png")
        poster = True
    views = bool(args["views"]) and facts.get("views") is True and os.path.isfile(args["views"])
    if views:
        _put(inp["views_upload_url"], args["views"], "image/png")
    sizes = {fmt: os.path.getsize(local) for fmt, local, _, _ in files}
    missing = [f for f in formats if f not in sizes]
    note = f"\nNot exported: {', '.join(missing)} (see the output)." if missing else ""
    return {**r, "output": _clip(f"Built and uploaded {', '.join(sizes) or 'nothing'}.{note}\n{r['output']}"),
            "blender": {**{k: v for k, v in facts.items() if k != "formats"}, "bytes": sizes.get("glb", 0),
                        "files": {f: n for f, n in sizes.items() if f != "glb"}, "poster": poster, "views": views,
                        "version": BLENDER_VERSION}}


ANIMATION_SIZES = {(1920, 1080), (1080, 1920), (1080, 1080), (1280, 720), (720, 1280), (720, 720)}
MAX_ANIMATION_FRAMES = 60 * 30
MAX_SIM_BYTES = 45 * 1024 * 1024  # a baked physics scene handed from the preview to the chunks (Storage allows 50 MB)


def _blender_cmd(project: str, args: dict, display: bool) -> list:
    cmd = [f"{BLENDER_DIR}/blender", "-b", "--factory-startup", "-noaudio", "--python-exit-code", "4",
           "--python", f"{project}/aro_wrapper.py", "--", json.dumps(args)]
    # EEVEE draws with OpenGL: on the CPU worker that is Mesa's llvmpipe on a virtual display.
    if display and shutil.which("xvfb-run"):
        return ["xvfb-run", "-a", "-s", "-screen 0 1280x720x24 -nolisten tcp", *cmd]
    return cmd


def render_animation(inp: dict, work: str, timeout: int, progress=None) -> dict:
    """A bpy scene rendered with EEVEE: `animation.preview` gives a 2x2 sheet of four frames (poster_upload_url);
    otherwise frames start..end are rendered until the time runs out and encoded to an MP4 segment (upload_url).
    The result says which frames were done, so the caller can ask for the rest in another job."""
    started = time.time()
    code = str(inp.get("code") or "")
    an = inp.get("animation") if isinstance(inp.get("animation"), dict) else {}
    if not code.strip() or len(code.encode("utf-8")) > MAX_SCRIPT_BYTES:
        return {"error": "The Blender script is missing or too large."}
    try:
        frames, fps = int(an.get("frames")), int(an.get("fps", 24))
        width, height, samples = int(an.get("width", 1920)), int(an.get("height", 1080)), int(an.get("samples", 8))
    except (TypeError, ValueError):
        return {"error": "The animation settings are not valid."}
    if not (1 <= frames <= MAX_ANIMATION_FRAMES) or fps not in (24, 25, 30) or (width, height) not in ANIMATION_SIZES \
            or not (1 <= samples <= 64):
        return {"error": "The animation settings are not valid."}
    preview = bool(an.get("preview"))
    link = str(inp.get("poster_upload_url" if preview else "upload_url") or "")
    if not link.startswith("https://"):
        return {"error": "No upload link for the animation."}
    project = f"{work}/blender"
    os.makedirs(f"{project}/frames")
    with open(f"{project}/scene.py", "w", encoding="utf-8") as f:
        f.write(code)
    with open(f"{project}/aro_wrapper.py", "w", encoding="utf-8") as f:
        f.write(BLENDER_WRAPPER)
    with open(f"{project}/aro_animation.py", "w", encoding="utf-8") as f:
        f.write(ANIMATION_SCRIPT)
    with open(f"{project}/aro_kit.py", "w", encoding="utf-8") as f:
        f.write(KIT_SCRIPT)
    first = max(1, int(an.get("start") or 1))
    last = min(frames, int(an.get("end") or frames))
    # Stop rendering early enough to encode and upload what was done.
    reserve = 25 + (last - first + 1) * 0.15
    anim = {"frames": frames, "fps": fps, "width": width, "height": height, "samples": samples, "preview": preview,
            "start": first, "end": last, "deadline": started + timeout - reserve}
    sim_link = str(inp.get("sim_upload_url") or "") if preview else ""
    sim_url = "" if preview else str(an.get("sim_url") or "")
    if sim_url.startswith("https://"):
        try:
            _download(sim_url, f"{project}/sim.blend", limit=MAX_SIM_BYTES)
        except Exception as e:  # noqa: BLE001  (the chunk simulates again instead)
            print(f"ARO: the baked scene could not be downloaded ({type(e).__name__}); simulating again.")
    args = {"script": f"{project}/scene.py", "facts": f"{project}/facts.json", "anim": anim,
            "png": f"{project}/preview.png", "frames_dir": f"{project}/frames", "anim_script": f"{project}/aro_animation.py",
            "kit": f"{project}/aro_kit.py", "assets": ASSETS_DIR}
    if sim_link.startswith("https://"):
        args["sim_out"] = f"{project}/sim.blend"
    elif os.path.isfile(f"{project}/sim.blend"):
        args["sim_blend"] = f"{project}/sim.blend"
    subprocess.run(["chown", "-R", f"{USER}:{USER}", work], check=True)
    _stage(progress, "building" if preview else "rendering")
    r = _run(_blender_cmd(project, args, True), project, max(30, int(timeout - (time.time() - started) - 10)),
             {"BLENDER_USER_CONFIG": f"{project}/.config", "BLENDER_USER_SCRIPTS": f"{project}/.scripts"})
    try:
        with open(args["facts"], encoding="utf-8") as f:
            facts = json.load(f)
    except (OSError, ValueError):
        facts = {}
    if preview:
        if r["exit_code"] != 0 or not os.path.isfile(args["png"]):
            why = {2: "The script stopped with an error.", 3: "The script made no objects.", 124: "Blender took too long."}
            return {**r, "exit_code": r["exit_code"] or 1, "output": f"{why.get(r['exit_code'], 'Blender did not finish.')}\n{r['output']}"}
        _stage(progress, "uploading")
        _put(link, args["png"], "image/png")
        sim = args.get("sim_out")
        if facts.get("sim_saved") and sim and os.path.isfile(sim):
            if os.path.getsize(sim) <= MAX_SIM_BYTES:
                try:
                    _put(sim_link, sim, "application/octet-stream")
                    facts["sim_file"] = True
                except Exception as e:  # noqa: BLE001  (the chunks simulate again instead)
                    facts["sim_file"], facts["sim_error"] = False, type(e).__name__
                facts["sim_bytes"] = os.path.getsize(sim)
            else:
                facts["sim_file"] = False  # too large to store: each chunk simulates again (may not match exactly)
                facts["sim_bytes"] = os.path.getsize(sim)
        return {**r, "output": _clip(f"Previewed frames {facts.get('preview_frames')}.\n{r['output']}"),
                "animation": {**facts, "preview": True, "width": width, "height": height, "version": BLENDER_VERSION}}
    if r["exit_code"] in (2, 3, 5):
        why = {2: "The script stopped with an error.", 3: "The script made no objects.", 5: "The baked scene could not be opened."}[r["exit_code"]]
        return {**r, "output": f"{why}\n{r['output']}"}
    # The frames on disk in order from `first` (Blender may have been stopped by the time limit after some frames).
    done = first - 1
    while os.path.isfile(f"{project}/frames/{done + 1:05d}.png") and done < last:
        done += 1
    if done < first:
        return {**r, "exit_code": r["exit_code"] or 1, "output": f"No frames were rendered.\n{r['output']}"}
    _stage(progress, "encoding")
    # Segments are near-lossless masters (CRF 16): join_video compresses the whole video once at the end, so quality
    # is lost only once and the encoder sees every frame.
    seg = f"{project}/segment.mp4"
    enc = _run(["ffmpeg", "-v", "error", "-y", "-framerate", str(fps), "-start_number", str(first),
                "-i", f"{project}/frames/%05d.png", "-frames:v", str(done - first + 1), "-c:v", "libx264", "-preset", "medium",
                "-crf", "16", "-maxrate", "40M", "-bufsize", "80M", "-pix_fmt", "yuv420p", "-g", str(fps * 2), "-r", str(fps),
                "-movflags", "+faststart", seg], project, 120)
    if enc["exit_code"] != 0 or not os.path.isfile(seg):
        return {**enc, "exit_code": enc["exit_code"] or 1, "output": f"The frames could not be encoded.\n{enc['output']}"}
    size = os.path.getsize(seg)
    if size > MAX_VIDEO_BYTES:
        return {**r, "exit_code": 1, "output": "The video segment is larger than 50 MB."}
    _stage(progress, "uploading")
    _put(link, seg, "video/mp4")
    return {**r, "exit_code": 0, "output": _clip(f"Rendered frames {first}-{done} of {frames} ({size} bytes).\n{r['output']}"),
            "animation": {"first": first, "last": done, "frames": frames, "fps": fps, "width": width, "height": height,
                          "bytes": size, "seconds_per_frame": facts.get("seconds_per_frame"), "moving": facts.get("moving"),
                          "physics": facts.get("physics"), "simulation_seconds": facts.get("simulation_seconds"),
                          "sim_from_preview": facts.get("sim_from_preview"),
                          "version": BLENDER_VERSION}}


def _loudest_start(path: str, seconds: float, cwd: str) -> float:
    """Where the most energetic `seconds` of a song begin (usually the chorus or the drop), from the sound's loudness in
    half-second steps. Starts on a whole half second, skips the first 5% (count-ins and silence)."""
    import numpy as np
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], cwd=cwd,
                       capture_output=True, timeout=120)
    pcm = np.frombuffer(r.stdout, dtype=np.int16).astype(np.float32)
    step = 4000                                           # half a second at 8 kHz
    n = len(pcm) // step
    win = max(1, int(round(seconds * 2)))
    if n <= win:
        return 0.0
    rms = np.sqrt((pcm[: n * step].reshape(n, step) ** 2).mean(axis=1) + 1e-9)
    sums = np.convolve(rms, np.ones(win), "valid")
    skip = int(n * 0.05)
    best = skip + int(np.argmax(sums[skip:])) if len(sums) > skip else int(np.argmax(sums))
    return best / 2.0


def _add_music(inp: dict, project: str, name: str, deadline: float) -> dict:
    """Lays the user's song (`music_url`) under the video as its sound: from `music_start` seconds, or from its most
    energetic part when that is "auto", faded in and out, cut to the video's length. The picture is copied untouched.
    Never fails the render: a problem is reported as `error` and the video keeps no sound."""
    if deadline - time.time() < 30:
        return {"error": "There was not enough time left to add the music."}
    try:
        _download(inp["music_url"], f"{project}/music.bin", limit=MAX_AUDIO_BYTES)
        seconds = _probe(f"{project}/{name}")["seconds"]
        start = inp.get("music_start", "auto")
        start = _loudest_start("music.bin", seconds, project) if start in (None, "auto") else max(0.0, float(start))
        fade = min(1.5, seconds / 4)
        r = _run(["ffmpeg", "-v", "error", "-y", "-i", name, "-ss", f"{start:.2f}", "-i", "music.bin", "-filter_complex",
                  f"[1:a]atrim=0:{seconds},asetpts=PTS-STARTPTS,afade=t=in:d=0.25,afade=t=out:st={max(0.0, seconds - fade):.2f}:d={fade:.2f},"
                  f"apad=whole_dur={seconds},atrim=0:{seconds}[a]",
                  "-map", "0:v:0", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-t", str(seconds),
                  "-movflags", "+faststart", "with-music.mp4"], project, max(20, int(deadline - time.time() - 20)))
        if r["exit_code"] != 0 or not os.path.isfile(f"{project}/with-music.mp4"):
            return {"error": f"The music could not be added: {r['output'][-300:]}"}
        os.replace(f"{project}/with-music.mp4", f"{project}/{name}")
        return {"start": round(start, 2), "seconds": seconds}
    except Exception as err:  # noqa: BLE001 - the video is still delivered, without sound
        return {"error": f"The music failed: {type(err).__name__}: {str(err)[:300]}"}


def join_video(inp: dict, work: str, timeout: int, progress=None) -> dict:
    """Joins MP4 segments made with the same settings (no re-encoding) into one video, compresses it (_compress: as
    small as it can be while it looks the same), and makes a poster. `style` "cartoon" tunes the encoder for flat
    colour and outlines, otherwise for film."""
    started = time.time()
    urls = inp.get("segment_urls") if isinstance(inp.get("segment_urls"), list) else []
    if not urls or len(urls) > 200 or not all(isinstance(u, str) and u.startswith("https://") for u in urls):
        return {"error": "No video segments to join."}
    if not str(inp.get("upload_url") or "").startswith("https://"):
        return {"error": "No upload link for the video."}
    project = f"{work}/join"
    os.makedirs(project)
    _stage(progress, "downloading")
    for i, url in enumerate(urls):
        try:
            _download(url, f"{project}/{i:04d}.mp4", limit=MAX_VIDEO_BYTES)
        except Exception as e:  # noqa: BLE001
            return {"error": f"Segment {i + 1} could not be downloaded ({type(e).__name__})."}
    with open(f"{project}/list.txt", "w") as f:
        f.write("".join(f"file '{i:04d}.mp4'\n" for i in range(len(urls))))
    subprocess.run(["chown", "-R", f"{USER}:{USER}", work], check=True)
    _stage(progress, "joining")
    out = f"{project}/out.mp4"
    r = _run(["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy",
              "-movflags", "+faststart", "out.mp4"], project, max(30, timeout - 30))
    if r["exit_code"] != 0 or not os.path.isfile(out):
        return {**r, "exit_code": r["exit_code"] or 1, "output": f"The segments could not be joined.\n{r['output']}"}
    voiceover = music = None
    if inp.get("voiceover"):
        _stage(progress, "voice-over")
        voiceover = _add_voiceover(inp, project, "out.mp4", started + timeout - 60)
    elif str(inp.get("music_url") or "").startswith("https://"):
        _stage(progress, "music")
        music = _add_music(inp, project, "out.mp4", started + timeout - 60)
    fps = int(inp.get("fps") or 0) or 24
    compression, tape = _finish_look(inp, project, fps, "animation" if inp.get("style") == "cartoon" else "film",
                                     started + timeout - 30, progress)
    size = os.path.getsize(out)
    if size > MAX_VIDEO_BYTES:
        return {**r, "exit_code": 1, "output": "The video is larger than 50 MB."}
    facts = _probe(out)
    _stage(progress, "uploading")
    _put(inp["upload_url"], out, "video/mp4")
    poster = False
    if str(inp.get("poster_upload_url") or "").startswith("https://"):
        at = min(max(0.5, facts["seconds"] * 0.15), max(0.0, facts["seconds"] - 0.1))
        p = _run(["ffmpeg", "-v", "error", "-y", "-ss", str(at), "-i", "out.mp4", "-frames:v", "1", "-q:v", "3", "poster.jpg"], project, 60)
        if p["exit_code"] == 0 and os.path.isfile(f"{project}/poster.jpg"):
            _put(inp["poster_upload_url"], f"{project}/poster.jpg", "image/jpeg")
            poster = True
    return {**r, "output": f"Joined {len(urls)} segments: {facts['seconds']}s at {facts['width']}x{facts['height']} ({size} bytes).",
            "video": {**facts, "bytes": size, "fps": int(inp.get("fps") or 0) or None, "poster": poster, "compression": compression,
                      **({"tape": tape} if tape is not None else {}),
                      **({"voiceover": voiceover} if voiceover is not None else {}),
                      **({"music": music} if music is not None else {})}}


# ---- ARO Clips: a long video the user uploaded becomes vertical shorts ---------------------------------------------
# Two modes. "clips_scan" reads one window (up to 5 minutes) of the source: what is said, word by word, with times
# (faster-whisper, MIT, running OpenAI's Whisper small, MIT), where the shots change (FFmpeg's scene score) and where
# the faces are twice a second (OpenCV's YuNet, MIT). "clips_cut" makes one short: the chosen part of the source is
# reframed to 1080x1920 (each shot either cropped around its faces or, when that would cut someone off, shown whole on
# a blurred copy of itself), the words are burned in as captions that light up as they are spoken, and the sound is
# mastered to -14 LUFS. The engine (supabase/functions/aro-jobs/clips_engine.ts) picks the parts in between.
#
# The source is the user's own upload, so it is untrusted: FFmpeg reads it straight from its signed link (HTTPS only)
# and the analysis runs as the unprivileged user, never in this root process.
CLIPS_DIR = os.environ.get("ARO_CLIPS_DIR", "/opt/aro-clips")  # baked into the sandbox image (image/fetch_clips.py)
CLIPS_PIP = ("faster-whisper==1.2.1", "opencv-python-headless==4.14.0.94")
_HF = "https://huggingface.co"
WHISPER_REV = "536b0662742c02347bc0e980a01041f333bce120"   # Systran/faster-whisper-small (MIT)
YUNET_REV = "3cc26e7f1014a5ee5d74a42acee58bafc9d0a310"     # opencv/face_detection_yunet (MIT)
CLIPS_FILES = {  # destination under CLIPS_DIR: (url, sha256); keep in step with image/fetch_clips.py
    "whisper-small/config.json": (f"{_HF}/Systran/faster-whisper-small/resolve/{WHISPER_REV}/config.json",
                                  "b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828"),
    "whisper-small/model.bin": (f"{_HF}/Systran/faster-whisper-small/resolve/{WHISPER_REV}/model.bin",
                                "3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671"),
    "whisper-small/tokenizer.json": (f"{_HF}/Systran/faster-whisper-small/resolve/{WHISPER_REV}/tokenizer.json",
                                     "fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab"),
    "whisper-small/vocabulary.txt": (f"{_HF}/Systran/faster-whisper-small/resolve/{WHISPER_REV}/vocabulary.txt",
                                     "34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913"),
    "yunet.onnx": (f"{_HF}/opencv/face_detection_yunet/resolve/{YUNET_REV}/face_detection_yunet_2023mar.onnx",
                   "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"),
}
CLIP_W, CLIP_H = 1080, 1920
MAX_SCAN_SECONDS = 300          # one scan window; the engine scans a long video in several windows
MAX_CLIP_SECONDS = 90
MAX_SOURCE_SECONDS = 3 * 3600
FACE_STEP = 0.5                 # faces are looked for twice a second
SCENE_THRESHOLD = 0.32          # FFmpeg scene score that counts as a cut
FFMPEG_NET = ["-protocol_whitelist", "https,tls,tcp,crypto"]
NO_SPACE_LANGS = {"zh", "ja", "th", "lo", "km", "my", "yue", "bo"}  # written without spaces between words
ACCENT_ASS = "&H0014FF39&"     # ARO green (57, 255, 20) in ASS's blue-green-red order


def _clips_ready() -> bool:
    try:
        import importlib.util
        return all(os.path.isfile(f"{CLIPS_DIR}/{k}") for k in CLIPS_FILES) and \
            importlib.util.find_spec("faster_whisper") is not None and importlib.util.find_spec("cv2") is not None
    except Exception:  # noqa: BLE001
        return False


def _install_clips() -> str:
    """faster-whisper, OpenCV and the two models, on an image built before ARO Clips (each file checked by SHA-256)."""
    if _clips_ready():
        return ""
    subprocess.run([sys.executable, "-m", "pip", "install", "-q", "--no-cache-dir", "--root-user-action=ignore", *CLIPS_PIP],
                   check=True, stdout=subprocess.DEVNULL)
    for rel, (url, sha) in CLIPS_FILES.items():
        dest = f"{CLIPS_DIR}/{rel}"
        if os.path.isfile(dest) and _sha256_of(dest) == sha:
            continue
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        _download(url, dest + ".part", limit=600 * 1024 * 1024)
        if _sha256_of(dest + ".part") != sha:
            os.remove(dest + ".part")
            raise ValueError(f"{rel} did not match its checksum")
        os.replace(dest + ".part", dest)
    subprocess.run(["chmod", "-R", "a+rX", CLIPS_DIR], check=True)
    return "aro-clips models"


def _https(url) -> bool:
    return isinstance(url, str) and url.startswith("https://") and len(url) < 4000


def probe_source(url: str, cwd: str) -> dict:
    """The source's length, picture size as shown (phone videos stored sideways are turned upright), frame rate and
    whether it has sound. Run as the unprivileged user."""
    r = _run(["ffprobe", "-v", "error", *FFMPEG_NET, "-show_entries",
              "format=duration:stream=codec_type,width,height,avg_frame_rate:stream_tags=rotate:stream_side_data=rotation",
              "-of", "json", url], cwd, 60)
    try:
        data = json.loads(r["output"][r["output"].find("{"):])
    except ValueError:
        raise ValueError("The video could not be read.") from None
    streams = data.get("streams") or []
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    if not video:
        raise ValueError("This file has no picture.")
    rot = 0
    for side in video.get("side_data_list") or []:
        if "rotation" in side:
            rot = int(float(side["rotation"]))
    rot = rot or int(float((video.get("tags") or {}).get("rotate") or 0))
    w, h = int(video.get("width") or 0), int(video.get("height") or 0)
    if abs(rot) % 180 == 90:
        w, h = h, w
    num, _, den = str(video.get("avg_frame_rate") or "0/1").partition("/")
    fps = float(num or 0) / float(den or 1) if float(den or 1) else 0.0
    return {"seconds": round(float((data.get("format") or {}).get("duration") or 0), 2), "width": w, "height": h,
            "fps": round(fps, 3), "audio": any(s.get("codec_type") == "audio" for s in streams)}


def parse_cuts(text: str, offset: float = 0.0) -> list:
    """Cut times from FFmpeg's metadata=print output (one 'pts_time:' line per frame that passed the scene test)."""
    return [round(float(m) + offset, 3) for m in re.findall(r"pts_time:([0-9.]+)", text)]


def analyse_window(folder: str, language: str = "", threads: int = 4) -> dict:
    """Runs in a separate process as the unprivileged user (scan_cli): Whisper on audio.wav, YuNet on frames/*.jpg,
    loudness per second. Times are from the window's start."""
    import glob
    import numpy as np
    out = {"language": None, "language_probability": None, "words": [], "segments": [], "faces": [], "loudness": []}
    wav = f"{folder}/audio.wav"
    if os.path.isfile(wav) and os.path.getsize(wav) > 1000:
        pcm = np.frombuffer(open(wav, "rb").read()[44:], dtype=np.int16).astype(np.float32) / 32768.0
        n = len(pcm) // 16000
        if n:
            rms = np.sqrt((pcm[: n * 16000].reshape(n, 16000) ** 2).mean(axis=1) + 1e-10)
            out["loudness"] = [round(float(v), 1) for v in 20 * np.log10(rms)]
        from faster_whisper import WhisperModel
        model = WhisperModel(f"{CLIPS_DIR}/whisper-small", device="cpu", compute_type="int8", cpu_threads=threads)
        segments, info = model.transcribe(pcm, language=language or None, word_timestamps=True, vad_filter=True,
                                          beam_size=5, condition_on_previous_text=False)
        for seg in segments:
            text = seg.text.strip()
            if not text:
                continue
            out["segments"].append([round(seg.start, 2), round(seg.end, 2), text])
            for w in seg.words or []:
                if w.word.strip():
                    out["words"].append([w.word.strip(), round(w.start, 2), round(w.end, 2), round(w.probability, 2)])
        out["language"], out["language_probability"] = info.language, round(float(info.language_probability), 2)
    frames = sorted(glob.glob(f"{folder}/frames/*.jpg"))
    if frames:
        import cv2
        cv2.setNumThreads(threads)
        det = None
        for i, path in enumerate(frames):
            img = cv2.imread(path)
            if img is None:
                continue
            h, w = img.shape[:2]
            if det is None:
                det = cv2.FaceDetectorYN.create(f"{CLIPS_DIR}/yunet.onnx", "", (w, h), 0.6, 0.3, 50)
            det.setInputSize((w, h))
            _, found = det.detect(img)
            faces = []
            for f in (found if found is not None else []):
                fx, fy, fw, fh = (float(v) for v in f[:4])
                if fw * fh < 0.0004 * w * h:
                    continue  # tiny faces in a crowd don't steer the frame
                faces.append([round((fx + fw / 2) / w, 3), round((fy + fh / 2) / h, 3), round(fw / w, 3), round(float(f[-1]), 2)])
            faces.sort(key=lambda f: -f[2])
            out["faces"].append([round(i * FACE_STEP, 2), faces[:3]])
    return out


def scan_cli() -> None:
    """Entry point of the analysis process: python3 -I -c 'import aro_clips; aro_clips.scan_cli()' <folder> <lang> <threads>."""
    folder, language, threads = sys.argv[1], sys.argv[2], int(sys.argv[3])
    with open(f"{folder}/analysis.json", "w") as f:
        json.dump(analyse_window(folder, language, threads), f)


def clips_scan_job(inp: dict, work: str, timeout: int, progress=None) -> dict:
    """Reads one window [start, start + seconds) of the source at `source_url`: words, sentences, shot changes, faces
    and loudness, all with times from the start of the source. The first window also returns the source's facts."""
    started = time.time()
    url = inp.get("source_url")
    if not _https(url):
        return {"error": "No link to the video."}
    start = max(0.0, float(inp.get("start") or 0))
    seconds = float(inp.get("seconds") or MAX_SCAN_SECONDS)
    if not 1 <= seconds <= MAX_SCAN_SECONDS + 5:
        return {"error": f"A scan window is 1 to {MAX_SCAN_SECONDS} seconds."}
    language = str(inp.get("language") or "")
    if language and not re.fullmatch(r"[a-z]{2,3}", language):
        return {"error": "The language must be a code like en or ha."}
    folder = f"{work}/scan"
    os.makedirs(f"{folder}/frames")
    subprocess.run(["chown", "-R", f"{USER}:{USER}", work], check=True)
    _stage(progress, "reading the video")
    try:
        facts = probe_source(url, folder)
    except ValueError as err:
        return {"error": str(err)}
    if facts["seconds"] > MAX_SOURCE_SECONDS:
        return {"error": "The video is longer than 3 hours."}
    if start >= facts["seconds"]:
        return {"error": "The window starts after the end of the video."}
    seconds = min(seconds, facts["seconds"] - start)
    # One pass over the window: a small copy for the scene score, two frames a second for faces, 16 kHz mono sound.
    graph = (f"[0:v:0]split=2[s][f];[s]scale=192:-2,select='gt(scene,{SCENE_THRESHOLD})',metadata=print:file=cuts.txt[sv];"
             f"[f]fps={1 / FACE_STEP:g},scale=480:-2[fv]")
    args = ["ffmpeg", "-v", "error", "-nostdin", "-y", *FFMPEG_NET, "-ss", f"{start:.3f}", "-t", f"{seconds:.3f}", "-i", url,
            "-filter_complex", graph, "-map", "[sv]", "-f", "null", "-", "-map", "[fv]", "-q:v", "5", "frames/%05d.jpg"]
    if facts["audio"]:
        args += ["-map", "0:a:0", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "audio.wav"]
    r = _run(args, folder, max(30, int(timeout * 0.35)))
    if r["exit_code"] != 0:
        return {**r, "exit_code": r["exit_code"] or 1, "output": f"The video could not be read.\n{r['output'][-600:]}"}
    cuts = parse_cuts(open(f"{folder}/cuts.txt").read() if os.path.isfile(f"{folder}/cuts.txt") else "", start)
    _stage(progress, "listening and looking")
    shutil.copy(os.path.abspath(__file__), f"{folder}/aro_clips.py")
    subprocess.run(["chown", "-R", f"{USER}:{USER}", folder], check=True)
    left = max(30, int(timeout - (time.time() - started) - 10))
    a = _run(["python3", "-I", "-c", "import sys, types; sys.modules.setdefault('runpod', types.ModuleType('runpod')); sys.path.insert(0, '.'); "
              "import aro_clips; aro_clips.scan_cli()",
              folder, language, str(max(1, min(8, int(_cpus() or 2))))], folder, left,
             {"HF_HUB_OFFLINE": "1", "OMP_NUM_THREADS": str(max(1, min(8, int(_cpus() or 2))))})
    if a["exit_code"] != 0 or not os.path.isfile(f"{folder}/analysis.json"):
        return {**a, "exit_code": a["exit_code"] or 1, "output": f"The video could not be analysed.\n{a['output'][-800:]}"}
    found = json.load(open(f"{folder}/analysis.json"))
    shift = lambda t: round(t + start, 2)  # noqa: E731
    words = [[w, shift(s), shift(e), p] for w, s, e, p in found["words"] if s < seconds]
    scan = {
        "start": round(start, 2), "end": round(start + seconds, 2),
        "language": found["language"], "language_probability": found["language_probability"],
        "words": words, "segments": [[shift(s), shift(e), t] for s, e, t in found["segments"] if s < seconds],
        "cuts": [c for c in cuts if c > start + 0.05], "faces": [[shift(t), f] for t, f in found["faces"]],
        "loudness": found["loudness"], "source": facts,
    }
    return {"exit_code": 0, "timed_out": False, "duration_ms": int((time.time() - started) * 1000),
            "output": f"Read {seconds:.0f}s from {start:.0f}s: {len(words)} words, {len(scan['cuts'])} shot changes.", "scan": scan}


def _even(n: float) -> int:
    return max(2, int(round(n / 2)) * 2)


def plan_reframe(start: float, end: float, cuts: list, faces: list, width: int, height: int) -> list:
    """How each shot of the clip [start, end) fills a 9:16 frame. Returns [{from, to, mode, x}] with times from the
    clip's start: "crop" takes a full-height 9:16 window whose left edge is `x` pixels into the source, centred on the
    shot's main face; "fit" shows the whole picture on a blurred copy of itself. A shot is fitted when it has no face
    most of the time, when two people far apart would not both fit, or when the face moves out of any fixed window.
    One window per shot (never a moving camera inside a shot), so the result looks edited, not tracked."""
    length = end - start
    edges = [0.0] + [round(c - start, 3) for c in sorted(cuts) if 0.25 < c - start < length - 0.25] + [round(length, 3)]
    crop_w = _even(height * 9 / 16)
    vertical = width <= crop_w * 1.12   # already about 9:16 (or taller): show it whole
    shots = []
    for a, b in zip(edges, edges[1:]):
        if b - a < 0.05:
            continue
        mode, x = "fit", 0
        inside = [f for t, f in faces if start + a <= t < start + b]
        if not vertical and inside:
            main = [f[0] for f in inside if f]   # the biggest face in each sample
            seen = len(main) / len(inside)
            if seen >= 0.4:
                xs = sorted(f[0] for f in main)
                cx = xs[len(xs) // 2] * width
                x = int(min(max(0, cx - crop_w / 2), width - crop_w)) // 2 * 2
                # A face must sit inside the window with a small margin, except at the picture's own edges.
                lo = x / width + 0.02 if x > 0 else -1.0
                hi = (x + crop_w) / width - 0.02 if x < width - crop_w else 2.0
                outside = sum(1 for f in main if not lo <= f[0] <= hi) / len(main)
                # Two faces of similar size that can't share the window: an interview two-shot.
                pair = sum(1 for f in inside if len(f) > 1 and f[1][2] >= 0.6 * f[0][2] and abs(f[1][0] - f[0][0]) * width > crop_w * 0.8)
                if outside <= 0.25 and pair / len(inside) < 0.5:
                    mode = "crop"
        shots.append({"from": round(a, 3), "to": round(b, 3), "mode": mode, "x": x if mode == "crop" else 0})
    merged = []
    for s in shots:  # neighbouring shots with the same framing become one
        if merged and merged[-1]["mode"] == s["mode"] and merged[-1]["x"] == s["x"]:
            merged[-1]["to"] = s["to"]
        else:
            merged.append(dict(s))
    return merged


def reframe_filter(shots: list, width: int, height: int, fps: float, ass: str = "") -> str:
    """The FFmpeg filter graph for plan_reframe's shots: input [0:v], output [v] at 1080x1920."""
    fps = min(30.0, fps) if fps and fps > 1 else 30.0
    crop_w = min(width - width % 2, _even(height * 9 / 16))
    crops = [s for s in shots if s["mode"] == "crop"]
    fits = [s for s in shots if s["mode"] == "fit"]
    parts = []
    head = f"[0:v]fps={fps:g},setsar=1"
    if crops and fits:
        parts.append(f"{head},split=2[c0][f0]")
        cin, fin = "[c0]", "[f0]"
    else:
        parts.append(f"{head}[src]")
        cin = fin = "[src]"
    if fits:
        parts.append(f"{fin}split=2[fb][ff]")
        parts.append(f"[fb]scale={CLIP_W // 4}:{CLIP_H // 4}:force_original_aspect_ratio=increase,crop={CLIP_W // 4}:{CLIP_H // 4},"
                     f"boxblur=12:2,eq=brightness=-0.06,scale={CLIP_W}:{CLIP_H}[bg]")
        parts.append(f"[ff]scale={CLIP_W}:{CLIP_H}:force_original_aspect_ratio=decrease,setsar=1[fg]")
        parts.append("[bg][fg]overlay=(W-w)/2:(H-h)/2[fit]")
    if crops:
        expr = _x_expr(shots)   # piecewise constant: the window of the shot that contains t
        parts.append(f"{cin}crop={crop_w}:{height - height % 2}:'{expr}':0,scale={CLIP_W}:{CLIP_H}:flags=lanczos,setsar=1[crop]")
    if crops and fits:
        on = "+".join(f"between(t,{s['from']:.3f},{s['to'] - 0.001:.3f})" for s in crops)
        parts.append(f"[fit][crop]overlay=0:0:enable='{on}'[framed]")
    else:
        parts.append(f"{'[crop]' if crops else '[fit]'}null[framed]")
    parts.append(f"[framed]{'ass=' + ass + ':fontsdir=/usr/share/fonts,' if ass else ''}format=yuv420p[v]")
    return ";".join(parts)


def _x_expr(shots: list) -> str:
    """crop's x as a function of t: each crop shot's x until it ends (fit shots keep the last x; they are hidden)."""
    crops = [s for s in shots if s["mode"] == "crop"]
    expr = str(crops[-1]["x"])
    for s in reversed(crops[:-1]):
        expr = f"if(lt(t,{s['to']:.3f}),{s['x']},{expr})"
    return expr


def _ass_text(word: str) -> str:
    return re.sub(r"[{}\\]", "", word).replace("\n", " ")


def caption_chunks(words: list, language: str = "", max_words: int = 3, max_chars: int = 18) -> list:
    """Groups timed words [[text, start, end], ...] into short caption lines: up to `max_words` words (or `max_chars`
    letters), broken early at a pause or the end of a sentence. Returns [{start, end, words}]."""
    chunks, cur = [], []
    joiner = "" if language in NO_SPACE_LANGS else " "
    for w in words:
        text, s, e = _ass_text(str(w[0]).strip()), float(w[1]), float(w[2])
        if not text:
            continue
        if cur:
            gap = s - cur[-1][2]
            size = len(joiner.join(x[0] for x in cur + [[text]]))
            # Scripts without spaces: Whisper's "words" are a character or two, and each letter is wide.
            limit, chars = (max_words * 3, max_chars // 2) if not joiner else (max_words, max_chars)
            if gap > 0.6 or len(cur) >= limit or size > chars or re.search(r"[.!?。！？]$", cur[-1][0]):
                chunks.append(cur)
                cur = []
        cur.append([text, s, max(e, s + 0.05)])
    if cur:
        chunks.append(cur)
    return [{"start": c[0][1], "end": c[-1][2], "words": c} for c in chunks]


def _ass_time(t: float) -> str:
    t = max(0.0, t)
    cs = int(round(t * 100))
    return f"{cs // 360000}:{cs // 6000 % 60:02d}:{cs // 100 % 60:02d}.{cs % 100:02d}"


def build_ass(words: list, language: str = "", length: float = 0.0) -> str:
    """Word-by-word captions for a 1080x1920 clip (times from the clip's start): short lines in the lower third, white
    with a dark outline, the word being spoken in ARO green. Noto Sans covers most scripts; libass falls back to the
    other Noto fonts (Arabic, Devanagari, CJK, ...) for letters it lacks."""
    joiner = "" if language in NO_SPACE_LANGS else " "
    head = ("[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n"
            "[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, "
            "Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
            "Style: Word,Noto Sans,84,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,7,3,2,90,90,560,1\n\n"
            "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n")
    lines = []
    chunks = caption_chunks(words, language)
    for i, c in enumerate(chunks):
        nxt = chunks[i + 1]["start"] if i + 1 < len(chunks) else (length or c["end"] + 0.4)
        hold = min(nxt, c["end"] + 0.4)   # keep the line up through a short pause
        for j, w in enumerate(c["words"]):
            s = w[1] if j else c["start"]
            e = c["words"][j + 1][1] if j + 1 < len(c["words"]) else hold
            if e - s < 0.02:
                continue
            text = joiner.join(f"{{\\c{ACCENT_ASS}}}{x[0]}{{\\c&HFFFFFF&}}" if k == j else x[0] for k, x in enumerate(c["words"]))
            lines.append(f"Dialogue: 0,{_ass_time(s)},{_ass_time(e)},Word,,0,0,0,,{text}")
    return head + "\n".join(lines) + ("\n" if lines else "")


def _loudnorm_as_user(folder: str, src: str, dest: str, timeout: int) -> dict:
    """_loudnorm's two passes, run as the unprivileged user (the sound comes from the user's own file)."""
    f = f"loudnorm=I={TARGET_LUFS}:TP={TARGET_TP}:LRA=11:print_format=json"
    first = _run(["ffmpeg", "-hide_banner", "-nostats", "-nostdin", "-i", src, "-af", f, "-f", "null", "-"], folder, timeout)
    out = first["output"]
    m = json.loads(out[out.rfind("{"):out.rfind("}") + 1])
    if not all(_finite(m.get(k)) for k in ("input_i", "input_tp", "input_lra", "input_thresh", "target_offset")):
        return {"silent": True}   # no sound to master (silence measures as -inf)
    second = _run(["ffmpeg", "-hide_banner", "-nostats", "-nostdin", "-y", "-i", src, "-af",
                   f + f":measured_I={m['input_i']}:measured_TP={m['input_tp']}:measured_LRA={m['input_lra']}"
                   f":measured_thresh={m['input_thresh']}:offset={m['target_offset']}:linear=true",
                   "-ar", str(SOUND_RATE), "-c:a", "pcm_s16le", dest], folder, timeout)
    if second["exit_code"] != 0:
        raise RuntimeError(second["output"][-300:])
    o = second["output"]
    res = json.loads(o[o.rfind("{"):o.rfind("}") + 1])
    return {"lufs": round(float(res["output_i"]), 1), "true_peak": round(float(res["output_tp"]), 1)}


def _finite(v) -> bool:
    try:
        x = float(v)
        return x == x and abs(x) != float("inf")
    except (TypeError, ValueError):
        return False


def clips_cut_job(inp: dict, work: str, timeout: int, progress=None) -> dict:
    """Makes one vertical short from [start, end) of the source: reframed (plan_reframe), captioned (build_ass, when
    `captions` is not false and there are words), sound mastered to -14 LUFS, H.264 + AAC, then PUT to `upload_url`
    with a poster JPEG to `poster_upload_url`. `cuts`, `faces` and `words` come from the scans (times from the start of
    the source)."""
    started = time.time()
    url = inp.get("source_url")
    if not _https(url) or not _https(inp.get("upload_url")):
        return {"error": "No link to the video or nowhere to save the clip."}
    start, end = float(inp.get("start") or 0), float(inp.get("end") or 0)
    if not (start >= 0 and 3 <= end - start <= MAX_CLIP_SECONDS):
        return {"error": f"A clip is 3 to {MAX_CLIP_SECONDS} seconds long."}
    folder = f"{work}/cut"
    os.makedirs(folder)
    subprocess.run(["chown", "-R", f"{USER}:{USER}", work], check=True)
    _stage(progress, "reading the video")
    try:
        facts = probe_source(url, folder)
    except ValueError as err:
        return {"error": str(err)}
    end = min(end, facts["seconds"])
    length = round(end - start, 3)
    if length < 3:
        return {"error": "The clip is past the end of the video."}
    cuts = [float(c) for c in (inp.get("cuts") or []) if isinstance(c, (int, float))]
    faces = [f for f in (inp.get("faces") or []) if isinstance(f, list) and len(f) == 2 and isinstance(f[1], list)]
    shots = plan_reframe(start, end, cuts, faces, facts["width"], facts["height"])
    words = [[w[0], float(w[1]) - start, float(w[2]) - start] for w in (inp.get("words") or [])
             if isinstance(w, list) and len(w) >= 3 and start - 0.05 <= float(w[1]) < end]
    language = str(inp.get("language") or "")
    ass = ""
    if inp.get("captions", True) is not False and words:
        with open(f"{folder}/captions.ass", "w", encoding="utf-8") as fh:
            fh.write(build_ass(words, language, length))
        ass = "captions.ass"
    sound = None
    if facts["audio"]:
        _stage(progress, "mastering the sound")
        a = _run(["ffmpeg", "-v", "error", "-nostdin", "-y", *FFMPEG_NET, "-ss", f"{start:.3f}", "-t", f"{length:.3f}", "-i", url,
                  "-map", "0:a:0", "-ac", "2", "-ar", str(SOUND_RATE), "-c:a", "pcm_s16le", "raw.wav"], folder, 120)
        if a["exit_code"] == 0:
            try:
                sound = _loudnorm_as_user(folder, "raw.wav", "sound.wav", 120)
            except (RuntimeError, ValueError) as err:
                sound = {"error": str(err)[:200]}
            if not os.path.isfile(f"{folder}/sound.wav"):
                os.replace(f"{folder}/raw.wav", f"{folder}/sound.wav") if os.path.isfile(f"{folder}/raw.wav") else None
    _stage(progress, "making the clip")
    graph = reframe_filter(shots, facts["width"], facts["height"], facts["fps"], ass)
    args = ["ffmpeg", "-v", "error", "-nostdin", "-y", *FFMPEG_NET, "-ss", f"{start:.3f}", "-t", f"{length:.3f}", "-i", url]
    has_sound = os.path.isfile(f"{folder}/sound.wav")
    if has_sound:
        args += ["-i", "sound.wav"]
    args += ["-filter_complex", graph, "-map", "[v]", *(["-map", "1:a"] if has_sound else []),
             "-c:v", "libx264", "-preset", "medium", "-crf", "21", "-maxrate", "6M", "-bufsize", "12M", "-profile:v", "high",
             "-pix_fmt", "yuv420p", *(["-c:a", "aac", "-b:a", "160k"] if has_sound else []), "-t", f"{length:.3f}",
             "-metadata", "comment=Made with ARO Clips", "-movflags", "+faststart", "clip.mp4"]
    r = _run(args, folder, max(30, int(timeout - (time.time() - started) - 40)))
    out = f"{folder}/clip.mp4"
    if r["exit_code"] != 0 or not os.path.isfile(out):
        return {**r, "exit_code": r["exit_code"] or 1, "output": f"The clip could not be made.\n{r['output'][-800:]}"}
    size = os.path.getsize(out)
    if size > MAX_VIDEO_BYTES:
        return {**r, "exit_code": 1, "output": "The clip is larger than 50 MB."}
    made = _probe(out)
    _stage(progress, "uploading")
    _put(inp["upload_url"], out, "video/mp4")
    poster = False
    if _https(inp.get("poster_upload_url")):
        at = min(max(0.0, float(inp.get("poster_at") or 0.8)), max(0.0, made["seconds"] - 0.1))
        p = _run(["ffmpeg", "-v", "error", "-nostdin", "-y", "-ss", f"{at:.2f}", "-i", "clip.mp4", "-frames:v", "1", "-q:v", "3", "poster.jpg"], folder, 60)
        if p["exit_code"] == 0 and os.path.isfile(f"{folder}/poster.jpg"):
            _put(inp["poster_upload_url"], f"{folder}/poster.jpg", "image/jpeg")
            poster = True
    return {**r, "output": f"Made a {made['seconds']}s clip at {made['width']}x{made['height']} ({size} bytes).",
            "clip": {**made, "bytes": size, "poster": poster, "shots": shots, "captions": bool(ass),
                     "caption_lines": len(caption_chunks(words, language)) if ass else 0, "sound": sound}}


def _stage(progress, stage: str) -> None:
    """Tell the caller what the render is doing (shown live in the app). Best effort: never fails the job."""
    if progress:
        try:
            progress({"stage": stage})
        except Exception:  # noqa: BLE001
            pass


def run_job(inp: dict, progress=None) -> dict:
    _JOB_INSTALLS.clear()
    _TOOL_PATHS.clear()
    _TOOL_ENV.clear()
    result = _run_job(inp, progress)
    if _JOB_INSTALLS and isinstance(result, dict):
        result["installs"] = list(_JOB_INSTALLS)
    return result


# The longest a command may take. Only the machine with the chip tools allows more (infra/board/image/Dockerfile).
REPO_SECONDS = int(os.environ.get("ARO_REPO_SECONDS") or 300)


def _run_job(inp: dict, progress=None) -> dict:
    mode = inp.get("mode", "repo")
    timeout = max(10, min(int(inp.get("timeout_seconds") or 120), 540 if mode in ("browser", "video", "blender", "join_video", "showcase", "clips_scan", "clips_cut") else REPO_SECONDS))
    work = tempfile.mkdtemp(prefix="job-")
    shims = tempfile.mkdtemp(prefix="aro-shims-")
    try:
        setup = []
        toolchains = [t for t in (inp.get("toolchains") or []) if t in ("node", "go", "flutter")]
        if mode == "browser":
            toolchains.append("browser")
        if toolchains:
            setup.append(_install(toolchains))
        if inp.get("provision") and mode in ("repo", "python", "browser", "inspect"):
            setup.append(provision_tools(inp["provision"]))
        if mode in ("repo", "browser") and "package_policy" in inp:
            setup.append(apply_package_policy(inp.get("package_policy"), shims))
        if mode == "inspect":
            started = time.time()
            return {"exit_code": 0, "timed_out": False, "output": "", "environment": inspect_environment(),
                    "duration_ms": int((time.time() - started) * 1000), "setup": ", ".join(s for s in setup if s)}
        if mode == "video":
            started = time.time()
            _stage(progress, "setting up")
            setup.append(_install(["node", "browser", "ffmpeg", "hyperframes"]))
            left = max(30, int(timeout - (time.time() - started)))
            return {**render_video(inp, work, left, progress), "setup": ", ".join(s for s in setup if s)}
        if mode == "blender":
            started = time.time()
            _stage(progress, "setting up")
            setup.append(_install(["blender"] + (["ffmpeg"] if inp.get("animation") else [])))
            left = max(30, int(timeout - (time.time() - started)))
            render = render_animation if isinstance(inp.get("animation"), dict) else render_blender
            return {**render(inp, work, left, progress), "setup": ", ".join(s for s in setup if s)}
        if mode == "showcase":
            started = time.time()
            _stage(progress, "setting up")
            setup.append(_install(["browser", "ffmpeg"]))
            left = max(30, int(timeout - (time.time() - started)))
            return {**showcase_job(inp, work, left, progress), "setup": ", ".join(s for s in setup if s)}
        if mode == "speech":
            setup.append(_install(["ffmpeg"]))
            return {**speech_job(inp, work, timeout, progress), "setup": ", ".join(s for s in setup if s)}
        if mode == "detect_voice":
            setup.append(_install(["ffmpeg"]))
            return {**detect_voice_job(inp, work, timeout), "setup": ", ".join(s for s in setup if s)}
        if mode == "join_video":
            setup.append(_install(["ffmpeg"]))
            return {**join_video(inp, work, timeout, progress), "setup": ", ".join(s for s in setup if s)}
        if mode in ("clips_scan", "clips_cut"):
            started = time.time()
            _stage(progress, "setting up")
            setup.append(_install(["ffmpeg"] + (["clips"] if mode == "clips_scan" else [])))
            left = max(30, int(timeout - (time.time() - started)))
            job = clips_scan_job if mode == "clips_scan" else clips_cut_job
            return {**job(inp, work, left, progress), "setup": ", ".join(s for s in setup if s)}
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
        keep = inp.get("keep_changes")
        if keep not in (None, False, True) and not (isinstance(keep, list) and all(isinstance(k, str) for k in keep)):
            return {"error": "keep_changes must be true or a list of paths."}
        keep = None if keep is True else keep if isinstance(keep, list) else False
        git_ok = mode == "repo"
        if git_ok:
            subprocess.run(["chown", "-R", f"{USER}:{USER}", work], check=True)
            try:
                git_commit_all(repo, "Working branch", first=True)
            except (subprocess.SubprocessError, OSError) as err:
                git_ok = False
                shutil.rmtree(f"{repo}/.git", ignore_errors=True)
                setup.append(f"no git checkout ({type(err).__name__})")
        for rel, content in files.items():
            path = _safe_join(repo, rel)
            if content is None:
                if os.path.isfile(path):
                    os.remove(path)
            else:
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "w", encoding="utf-8", newline="") as f:
                    f.write(content)
        subprocess.run(["chown", "-R", f"{USER}:{USER}", work], check=True)
        if git_ok:
            try:
                git_commit_all(repo, "ARO's staged changes")
            except (subprocess.SubprocessError, OSError) as err:
                shutil.rmtree(f"{repo}/.git", ignore_errors=True)
                setup.append(f"no git checkout ({type(err).__name__})")
        if mode == "browser":
            started = time.time()
            result = browser_check(inp, repo, work, started + timeout)
            return {**result, "setup": ", ".join(s for s in setup if s)}
        before = None
        if keep is not False:
            try:
                before = snapshot_files(repo)
            except (OSError, ValueError) as err:
                setup.append(f"changes can't be kept: {err}")
        # Not a login shell: /etc/profile would reset PATH and hide the installed toolchains.
        result = {**_run(["bash", "-c", command], repo, timeout), "setup": ", ".join(s for s in setup if s)}
        if before is not None:
            stop_user_processes()
            try:
                result["kept"] = collect_changes(repo, before, keep)
            except (OSError, ValueError) as err:
                result["kept"] = {"changes": {}, "skipped": [], "outside": [], "outside_count": 0,
                                  "note": f"the changed files couldn't be collected: {err}"}
        return result
    except Exception as err:  # noqa: BLE001 - reported back to the agent as a tool error
        return {"error": f"{type(err).__name__}: {err}"}
    finally:
        shutil.rmtree(work, ignore_errors=True)
        shutil.rmtree(shims, ignore_errors=True)


def handler(job):
    # Restart the worker after every job: one job can never affect the next.
    # (runpod >= 1.7 removes "refresh_worker" from the output; an "error" key marks the job failed.)
    def progress(update: dict) -> None:
        runpod.serverless.progress_update(job, update)
    return {**run_job(job.get("input") or {}, progress), "refresh_worker": True}


if __name__ == "__main__":
    runpod.serverless.start({"handler": handler, "refresh_worker": True})
