# ARO persistent workspace (phase C)

One always-on machine that keeps each coding-agent session's checkout between
commands: commands start instantly (no 15–45 s cold start) and installs
(`node_modules`, `.venv`, build caches) survive. The agent uses it for
`run_in_sandbox` / `run_python` whenever `WORKSPACE_URL` is set, and the
serverless sandbox otherwise. The code is built and tested; **it is not running**.

## What it costs (RunPod, checked Nov 2026)

A pod bills every hour it runs, used or not:

| Size | Price | Per month (always on) |
|---|---|---|
| CPU `cpu3c`, 2 vCPU / 4 GB | $0.06/hr | ≈ $43 |
| CPU `cpu3c`, 4 vCPU / 8 GB | $0.12/hr | ≈ $86 |

Plus ≈ $2/month for a 20 GB disk. Stop the pod when it isn't needed; the
agent falls back to the serverless sandbox automatically.

## Launch (when the budget allows)

1. Create a CPU pod: image `python:3.12-bookworm`, 20 GB disk, expose port `8000/http`.
2. Environment: `WORKSPACE_TOKEN` = a long random string (keep it secret).
3. Start command: download `infra/workspace/server.py` into the pod and run
   `python3 -u server.py` (as root — it creates one Linux user per session).
4. In Supabase → Edge Functions → Secrets add
   `WORKSPACE_URL=https://<pod-id>-8000.proxy.runpod.net` and the same `WORKSPACE_TOKEN`.

## Security

- Every request needs the token.
- Each session runs as its own Linux user with a 700 home, an empty environment and a 300 s limit.
- The repository arrives through GitHub's short-lived tarball link; the user's GitHub token never reaches the machine.
- Sessions idle for 3 hours are deleted.
- Unlike the serverless sandbox, sessions share one kernel and the network is open. Fine for your own team; review before opening it to the public.

## Stronger agent model (the other half of C)

Set `ARO_AGENT_BASE_URL` + `ARO_AGENT_MODEL` (OpenAI-compatible) and the coding
agent tries that model first, with ARO 1.5 as the fallback. Options on RunPod
serverless (billed per second only while answering, like ARO 1.5 today):

- **Qwen3-14B (AWQ)** on the 24 GB pool, $0.75–1.34/hr while running. Same price as ARO 1.5, about 3× the model.
- **Qwen3-Coder-30B-A3B** on the 48 GB pool, about $1.22/hr while running. Built for agentic coding and tool use.

The first cold start downloads the weights (minutes). A network volume makes
later starts faster but adds about $0.07/GB/month.
