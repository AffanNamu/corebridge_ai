# RunPod backup

A copy of the RunPod account's setup, taken on 2026-12-08, so every endpoint, pod and volume can be rebuilt by hand
or with the RunPod API. Settings only: no secrets, no account balance, and no data from the network volume.

| File | What it holds |
| --- | --- |
| `endpoint-aro-worker.json` | 3D worker (GPU, queue). Image pinned by digest. |
| `endpoint-aro-models.json` | ARO 1.5 chat model (vLLM on Qwen3-4B with the aro-research LoRA), on volume `hft1uhuh4z`. |
| `endpoint-aro-embed-vllm.json` | Embeddings (bge-m3, load balancer). |
| `endpoint-aro-sandbox-cpu.json` | Sandbox (CPU, queue), endpoint version 13 (handler at a14c4a0: tool catalogue, `provision`, mode `inspect`, `package_policy` with install scripts off). Image pinned by digest. |
| `pods.json` | The two training pods (both stopped) with their start command. |
| `network-volumes.json` | Volume `aro-training`, 80 GB in EU-RO-1. |
| `account.json` | Notes: no custom templates or registry logins. |
| `sandbox_env.py` | Prints the sandbox endpoint's start command and env for a commit of `infra/sandbox/handler.py`. |

## What is left out, and why

- **The sandbox handler.** Since 2026-12-14 the endpoint has no handler payload: each worker downloads
  `infra/sandbox/handler.py` from this public repository at a pinned commit (`SANDBOX_HANDLER_URL`) and refuses to
  start unless its SHA-256 equals `SANDBOX_HANDLER_SHA256`. `python3 infra/runpod/backup/sandbox_env.py <commit>` prints
  the start command and env to send as the endpoint update (push the commit first). The start command still accepts
  the old inline `SANDBOX_HANDLER` (`sandbox_env.py --inline`), e.g. if GitHub can't be reached.
- **The training pod's code bundle** (`ARO_CODE_0..2`): a base64 `.tgz` of this repository, made when the pod was
  created. Make a new one from the repo when creating a pod again.
- **RunPod-hidden values.** `SKIP_TOKENIZER_INIT` and `TOKENIZER_MODE` on aro-models come back as `[redacted]` from the
  API; worker-vllm's defaults are `false` and `auto`.
- **The account id, SSH usernames and request URLs.** The URLs follow from the endpoint id.
- **The volume's files** (base model cache, LoRA adapters under `/runpod-volume/aro/live`, training data). This is
  only a settings backup. Copying the files needs a pod on the volume and costs money.

## Restoring

1. Create the network volume from `network-volumes.json` (same data center, EU-RO-1, so aro-models can mount it).
2. Create each endpoint with the same name, image, compute, workers, scaling, timeout, data centers and env from its
   file. A new endpoint gets a new id: update the endpoint ids in Supabase secrets afterwards.
3. For the sandbox, use `sandbox_env.py <commit>` output as the start command and the whole env.
4. Pods are only needed for training; they cost about $0.89 an hour while running.
