"""ARO Cloud Browser: a RunPod Serverless (CPU) worker that is ARO's cloud computer.

It starts only when ARO sends a job (the endpoint keeps no worker running: nothing is paid while idle). The job runs
ARO Bridge in its cloud mode (tools/aro-bridge/aro-bridge.mjs `cloud`) with one headless Chromium through Playwright
MCP, exactly like the browser on a user's own computer: ARO's server decides every permission, the bridge only runs
the calls. The job ends when the bridge stops: no work for a while, the session's time limit, or ARO ending the
session (its token stops working). Then the worker is replaced, so nothing carries over to the next session.

Input (job["input"]):
  url:            https address of the aro-bridge function
  token:          this session's bridge token (works for this session only; ARO revokes it at the end)
  idle_seconds:   switch off after this long without work (30..1800, default 180)
  max_minutes:    switch off after this long in all (1..120, default 30)

Output: {"stopped": "<why>", "exit_code": n, "log": "<last lines, the token removed>"}
"""

import os
import re
import subprocess
import time

BRIDGE = os.environ.get("ARO_BRIDGE_JS", "/opt/aro-bridge/aro-bridge.mjs")
MCP = os.environ.get("ARO_CLOUD_MCP", "/opt/pwmcp/node_modules/@playwright/mcp/cli.js")
TOKEN = re.compile(r"^arob_[a-z2-7]{40}$")
URL = re.compile(r"^https://[A-Za-z0-9.-]+(:\d+)?/[A-Za-z0-9/_.-]*$")


def check(inp: dict) -> str:
    """An error message, or '' when the input is usable."""
    if not isinstance(inp, dict):
        return "The job input must be an object."
    if not isinstance(inp.get("url"), str) or not URL.match(inp["url"]):
        return "url must be the https address of the aro-bridge function."
    if not isinstance(inp.get("token"), str) or not TOKEN.match(inp["token"]):
        return "token must be a bridge token."
    return ""


def _bounded(value, low: int, high: int, default: int) -> int:
    try:
        return max(low, min(int(value), high))
    except (TypeError, ValueError):
        return default


def bridge_env(inp: dict) -> dict:
    """The bridge's environment: only what it needs, the token passed in the environment (never on the command line)."""
    idle = _bounded(inp.get("idle_seconds"), 30, 1800, 180)
    minutes = _bounded(inp.get("max_minutes"), 1, 120, 30)
    keep = {k: os.environ[k] for k in ("PATH", "HOME", "LANG", "PLAYWRIGHT_BROWSERS_PATH", "TMPDIR") if k in os.environ}
    return {
        **keep,
        "ARO_BRIDGE_URL": inp["url"],
        "ARO_CLOUD_TOKEN": inp["token"],
        "ARO_CLOUD_MCP": MCP,
        "ARO_CLOUD_IDLE_SECONDS": str(idle),
        "ARO_CLOUD_MAX_MINUTES": str(minutes),
    }


def scrub(text: str, token: str) -> str:
    return text.replace(token, "[token]") if token else text


def handler(job):
    inp = job.get("input") or {}
    problem = check(inp)
    if problem:
        return {"error": problem}
    env = bridge_env(inp)
    limit = int(env["ARO_CLOUD_MAX_MINUTES"]) * 60 + 120
    started = time.time()
    try:
        proc = subprocess.run(["node", BRIDGE, "cloud"], env=env, capture_output=True, text=True, timeout=limit)
        out, code = (proc.stdout or "") + (proc.stderr or ""), proc.returncode
    except subprocess.TimeoutExpired as err:
        out, code = str(err.stdout or "") + "\nStopped: the bridge outlived its time limit.", -1
    lines = scrub(out, inp["token"]).strip().splitlines()
    stopped = next((l for l in reversed(lines) if "switching off" in l or "ended this session" in l), lines[-1] if lines else "")
    return {"stopped": stopped[:300], "exit_code": code, "seconds": round(time.time() - started), "log": "\n".join(lines[-40:])[:8000]}


if __name__ == "__main__":
    import runpod

    runpod.serverless.start({"handler": handler, "refresh_worker": True})
