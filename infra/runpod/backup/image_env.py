"""The aro-image endpoint's image, start command and env, for a given commit of infra/image_worker/.

Usage (from the repository root):
  python3 infra/runpod/backup/image_env.py <commit>     # body for create-endpoint / update-endpoint: {image, entrypoint, cmd, env}

Each worker downloads handler.py and requirements.txt from the public repository at a pinned commit and refuses to
start unless both SHA-256s match (IMAGE_HANDLER_SHA256, IMAGE_REQUIREMENTS_SHA256). The Python packages are installed
with --require-hashes into a virtual environment that sees the base image's PyTorch (--system-site-packages), so no
system package is replaced. The base image is RunPod's official PyTorch 2.8 image (Python 3.12, CUDA 12.8.1), pinned
by digest. The commit must be pushed first. The env replaces the endpoint's whole env.
"""
import hashlib
import json
import pathlib
import subprocess
import sys

REPO = "AffanNamu/corebridge_ai"
# runpod/pytorch:1.0.2-cu1281-torch280-ubuntu2404 (RunPod's "Runpod Pytorch 2.8.0" template image), by digest.
IMAGE = "runpod/pytorch@sha256:0a360022e8de4375af99430f84e8b38951acc397252163a37ceac7204d01be35"
FILES = {"IMAGE_HANDLER": ("infra/image_worker/handler.py", "/aro-image.py"),
         "IMAGE_REQUIREMENTS": ("infra/image_worker/requirements.txt", "/aro-image-requirements.txt")}
# Runs as root at worker start; no double quotes, dollar signs, backticks or backslashes (bash -c).
LOADER = """import hashlib,os,sys,time,urllib.request
e=os.environ
for key,dest in (('IMAGE_HANDLER','/aro-image.py'),('IMAGE_REQUIREMENTS','/aro-image-requirements.txt')):
    s=None
    for i in range(5):
        try:
            s=urllib.request.urlopen(e[key+'_URL'],timeout=60).read()
            break
        except Exception as err:
            print(key,'download failed:',err,file=sys.stderr)
            time.sleep(2*i+1)
    if s is None:
        sys.exit(key+' download failed')
    h=hashlib.sha256(s).hexdigest()
    if h!=e[key+'_SHA256']:
        sys.exit(key+' hash mismatch: '+h)
    open(dest,'wb').write(s)"""
VENV = "/opt/aro-image"
CMD = (
    f'set -e; python3 -c "{LOADER}"; '
    f"if command -v uv >/dev/null 2>&1; then uv venv -q --system-site-packages --python /usr/bin/python3 {VENV}; "
    f"uv pip install -q --python {VENV}/bin/python --require-hashes --no-deps -r /aro-image-requirements.txt; "
    f"else python3 -m venv --system-site-packages {VENV}; "
    f"{VENV}/bin/pip install -q --no-cache-dir --require-hashes --no-deps -r /aro-image-requirements.txt; fi; "
    f"exec {VENV}/bin/python -u /aro-image.py"
)


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = pathlib.Path(__file__).resolve().parents[3]
    commit = subprocess.run(["git", "rev-parse", "--verify", f"{sys.argv[1]}^{{commit}}"], cwd=root, check=True,
                            capture_output=True, text=True).stdout.strip()
    env = {}
    for key, (path, _) in FILES.items():
        src = subprocess.run(["git", "show", f"{commit}:{path}"], cwd=root, check=True, capture_output=True).stdout
        env[f"{key}_URL"] = f"https://raw.githubusercontent.com/{REPO}/{commit}/{path}"
        env[f"{key}_SHA256"] = hashlib.sha256(src).hexdigest()
    json.dump({"image": IMAGE, "entrypoint": ["/bin/bash", "-c"], "cmd": [CMD], "env": env}, sys.stdout, indent=1)


if __name__ == "__main__":
    for ch in '"$`\\':
        assert ch not in LOADER, ch
    main()
