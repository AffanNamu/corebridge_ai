"""Print the aro-sandbox-cpu endpoint env ({"SANDBOX_HANDLER", "SANDBOX_HANDLER_SHA256"}) built from infra/sandbox/handler.py.

Usage: python3 infra/runpod/backup/sandbox_env.py > env.json   (send it as the endpoint's whole env)
"""
import base64, hashlib, json, pathlib, sys, zlib

src = (pathlib.Path(__file__).resolve().parents[2] / "sandbox" / "handler.py").read_bytes()
json.dump({
    "SANDBOX_HANDLER": base64.b64encode(zlib.compress(src, 9)).decode(),
    "SANDBOX_HANDLER_SHA256": hashlib.sha256(src).hexdigest(),
}, sys.stdout)
