# RunPod backup

A copy of the RunPod account's setup, taken on 2026-12-08, so every endpoint, pod and volume can be rebuilt by hand
or with the RunPod API. Settings only: no secrets, no account balance, and no data from the network volume.

| File | What it holds |
| --- | --- |
| `endpoint-aro-worker.json` | 3D worker (GPU, queue). Image pinned by digest. |
| `endpoint-aro-models.json` | ARO 1.5 chat model (vLLM on Qwen3-4B with the aro-research LoRA), on volume `hft1uhuh4z`. |
| `endpoint-aro-embed-vllm.json` | Embeddings (bge-m3, load balancer). |
| `endpoint-aro-sandbox-cpu.json` | Sandbox (CPU, queue), endpoint version 9. Image pinned by digest. |
| `pods.json` | The two training pods (both stopped) with their start command. |
| `network-volumes.json` | Volume `aro-training`, 80 GB in EU-RO-1. |
| `account.json` | Notes: no custom templates or registry logins. |
| `sandbox_env.py` | Rebuilds the sandbox endpoint's env from `infra/sandbox/handler.py`. |

## What is left out, and why

- **The sandbox handler payload.** `SANDBOX_HANDLER` is `infra/sandbox/handler.py`, compressed and base64-encoded
  (70,652 characters). The backup keeps its SHA-256 instead; `python3 infra/runpod/backup/sandbox_env.py` rebuilds
  the exact env from the repo. The sandbox refuses to start if the hash does not match.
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
3. For the sandbox, use `sandbox_env.py` output as the whole env.
4. Pods are only needed for training; they cost about $0.89 an hour while running.
