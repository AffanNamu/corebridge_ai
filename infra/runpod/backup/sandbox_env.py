"""The aro-sandbox-cpu endpoint's start command and env, for a given commit of infra/sandbox/handler.py.

Usage (from the repository root):
  python3 infra/runpod/backup/sandbox_env.py <commit>           # update body: {entrypoint, cmd, env}
  python3 infra/runpod/backup/sandbox_env.py --inline            # old style env, the handler itself in SANDBOX_HANDLER

Since 2026-12-14 each worker downloads handler.py from the public repository at a pinned commit
(SANDBOX_HANDLER_URL) and refuses to start unless its SHA-256 equals SANDBOX_HANDLER_SHA256, so a handler update is
a small settings change. The commit must be pushed first. The start command still accepts the old inline
SANDBOX_HANDLER (zlib + base64) when it is set, so either env works with it. Send the body as the endpoint update; the
env replaces the endpoint's whole env.
"""
import base64
import hashlib
import json
import pathlib
import subprocess
import sys
import zlib

REPO = "AffanNamu/corebridge_ai"
PIP = "pip install -q --no-cache-dir --root-user-action=ignore runpod==1.12.0"
# Runs as root at worker start, before the handler; no double quotes, dollar signs, backticks or backslashes (bash -c).
LOADER = """import base64,hashlib,os,sys,time,urllib.request,zlib
e=os.environ
s=None
if e.get('SANDBOX_HANDLER'):
    s=zlib.decompress(base64.b64decode(e['SANDBOX_HANDLER']))
else:
    for i in range(5):
        try:
            s=urllib.request.urlopen(e['SANDBOX_HANDLER_URL'],timeout=60).read()
            break
        except Exception as err:
            print('handler download failed:',err,file=sys.stderr)
            time.sleep(2*i+1)
if s is None:
    sys.exit('handler download failed')
h=hashlib.sha256(s).hexdigest()
if h!=e['SANDBOX_HANDLER_SHA256']:
    sys.exit('handler hash mismatch: '+h)
open('/sandbox.py','wb').write(s)"""
CMD = f'set -e; id sandbox >/dev/null 2>&1 || useradd -m sandbox; {PIP}; python3 -c "{LOADER}"; exec python3 -u /sandbox.py'


def main() -> None:
    root = pathlib.Path(__file__).resolve().parents[3]
    if sys.argv[1:] == ["--inline"]:
        src = (root / "infra" / "sandbox" / "handler.py").read_bytes()
        json.dump({"SANDBOX_HANDLER": base64.b64encode(zlib.compress(src, 9)).decode(),
                   "SANDBOX_HANDLER_SHA256": hashlib.sha256(src).hexdigest()}, sys.stdout)
        return
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    commit = subprocess.run(["git", "rev-parse", "--verify", f"{sys.argv[1]}^{{commit}}"], cwd=root, check=True,
                            capture_output=True, text=True).stdout.strip()
    src = subprocess.run(["git", "show", f"{commit}:infra/sandbox/handler.py"], cwd=root, check=True, capture_output=True).stdout
    json.dump({"entrypoint": ["/bin/bash", "-c"], "cmd": [CMD], "env": {
        "SANDBOX_HANDLER_URL": f"https://raw.githubusercontent.com/{REPO}/{commit}/infra/sandbox/handler.py",
        "SANDBOX_HANDLER_SHA256": hashlib.sha256(src).hexdigest(),
    }}, sys.stdout, indent=1)


if __name__ == "__main__":
    for ch in '"$`\\':
        assert ch not in LOADER, ch
    main()
