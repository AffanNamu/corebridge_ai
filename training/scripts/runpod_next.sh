#!/usr/bin/env bash
# Trains and tests ARO's NEXT text model on one RunPod GPU (24 GB or more), then stops the pod.
# It costs money: run it only after the owner has said yes to that run. docs/TRAINING_NEXT_MODEL.md has the plan and the price.
#
#   ARO_GPU_PRICE=0.89 bash runpod_next.sh
#
# What it never does: touch the live model. Everything is written to $ARO_NEXT_DIR (default /workspace/aro/next); a model that
# passes is only left there with its report. Putting it live is a separate step with its own yes.
#
# Disk: the results (about 10 GB) go to $ARO_NEXT_DIR on the storage volume. Programs, downloads and the base models (about 50 GB)
# go to $ARO_CACHE_DIR on the pod's own disk, so give the pod a container disk of 80 GB; they are gone when the pod stops.
#
# Limits on the cost:
#   ARO_DEADLINE_HOURS  the pod stops itself after this many hours whatever happens (default 9)
#   ARO_MAX_HOURS       training stops after its first 30 steps when it would take longer than this (default 6)
# Rehearsal without a GPU: ARO_REHEARSAL=1 ARO_REPO=<checkout> ARO_BASE_DIR=<tiny model>, with a stand-in `vllm` on the PATH and
# ready-made $ARO_CACHE_DIR/train/bin/python and $ARO_NEXT_DIR/data. It goes through every step in order (docs/TRAINING_NEXT_MODEL.md).
#
# A run that was cut off continues from its last checkpoint when the script is started again. Checkpoints are written to the storage
# volume all through the training, about 15 times, so an interruption costs minutes and not the whole run.
#
# As the pod's own start command (needed for a pod that can be interrupted, because nobody is there to start it again):
#   ARO_BOOT=1          stay in the foreground, continue at every start, and once the run has ended only end the pod
#                       ($ARO_NEXT_DIR/finished says how it ended; remove that file to run again)
#   ARO_DELETE_POD=1    when stopping doesn't work, delete the pod. Only with a storage VOLUME at /workspace: it keeps the results
set -uo pipefail

ROOT="${ARO_NEXT_DIR:-/workspace/aro/next}"
CACHE="${ARO_CACHE_DIR:-/root/aro-next}"
REPO="${ARO_REPO:-$CACHE/corebridge_ai}"
LOG="$ROOT/run.log"
DEADLINE_HOURS="${ARO_DEADLINE_HOURS:-9}"
export ARO_FOUNDATION="${ARO_FOUNDATION:-afrique-4b}" ARO_MAX_HOURS="${ARO_MAX_HOURS:-6}" ARO_RAW_DIR="$CACHE/raw"
export HF_HOME="$CACHE/hf" UV_CACHE_DIR="$CACHE/uv-cache" GIT_TERMINAL_PROMPT=0 PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True
mkdir -p "$ROOT" "$CACHE"

if [ -z "${ARO_DETACHED:-}" ] && [ "${ARO_BOOT:-}" = "1" ]; then
  export ARO_DETACHED=1
  exec > >(tee -a "$LOG") 2>&1
fi
if [ -z "${ARO_DETACHED:-}" ]; then
  if [ -s "$ROOT/run.pid" ] && grep -qs runpod_next "/proc/$(cat "$ROOT/run.pid")/cmdline"; then echo "Already running. Watch: tail -f $LOG"; exit 0; fi
  ARO_DETACHED=1 nohup bash "$0" "$@" >> "$LOG" 2>&1 &
  echo $! > "$ROOT/run.pid"
  echo "Started. Watch: tail -f $LOG   State: cat $ROOT/status.txt"
  exit 0
fi

say() { echo "[$(date -u +%H:%M:%S)] $*"; echo "$(date -u +%FT%TZ) $*" > "$ROOT/status.txt"; }
# A stopped pod takes this program with it. When it is still here a while later, the pod is still being paid for.
stop_pod() {
  [ "${ARO_AUTOSTOP:-1}" = "1" ] && [ -n "${RUNPOD_POD_ID:-}" ] || return 0
  local try wait="${ARO_STOP_WAIT:-90}"
  sync
  for try in 1 2 3; do
    runpodctl pod stop "$RUNPOD_POD_ID" || runpodctl stop pod "$RUNPOD_POD_ID"
    sleep "$wait"
    if [ "${ARO_DELETE_POD:-}" = "1" ]; then
      echo "The pod is still running: deleting it. The results stay on the storage volume."
      runpodctl pod delete "$RUNPOD_POD_ID" || runpodctl remove pod "$RUNPOD_POD_ID"
      sleep "$wait"
    fi
  done
  say "COULD NOT END THE POD: end it in the RunPod console now, it is still being paid for."
}
finish() { say "$1"; echo "$(date -u +%FT%TZ) $1" > "$ROOT/finished"; kill "$WATCHDOG" 2>/dev/null; stop_pod; exit "${2:-1}"; }
if [ "${ARO_BOOT:-}" = "1" ] && [ -s "$ROOT/finished" ]; then
  say "this run has already ended: $(cat "$ROOT/finished")"
  stop_pod
  exit 0
fi
rm -f "$ROOT/finished"
# The timer's own sleep ends with it: left alone it would hold the output open, and whoever waits for this script would wait for hours.
LIMIT="$(python3 -c "print(int(float('$DEADLINE_HOURS')*3600))")"
( nap=""; trap '[ -n "$nap" ] && kill "$nap" 2>/dev/null; exit 0' TERM; sleep "$LIMIT" > /dev/null 2>&1 & nap=$!; wait "$nap"; echo "$(date -u +%FT%TZ) time limit of $DEADLINE_HOURS hours reached" | tee "$ROOT/finished"; stop_pod ) &
WATCHDOG=$!

# df can show the size of the whole storage cluster instead of this volume, so what is used is counted as well.
room() {
  local volume=/workspace; [ -d "$volume" ] || volume="$ROOT"
  local used; used=$(du -sm "$volume" 2>/dev/null | cut -f1)
  echo "storage volume: $((used / 1024)) of ${ARO_VOLUME_GB:-80} GB used"
  [ $((${ARO_VOLUME_GB:-80} * 1024 - used)) -ge 12288 ] && [ "$(df -Pm "$volume" | awk 'NR==2 {print $4}')" -ge 12288 ]
}
say "1/6 installing"
if [ "${ARO_REHEARSAL:-}" = "1" ]; then say "rehearsal: nothing is installed"
elif ! room; then finish "less than 12 GB is free on the storage volume"
elif [ -d "$REPO/.git" ]; then git -C "$REPO" pull --ff-only || say "using the code already here"
else git clone --depth 1 -b aro-ai-v1 https://github.com/AffanNamu/corebridge_ai "$REPO" || finish "could not get the code"; fi
cd "$REPO/training" || finish "the code is incomplete"
PY="$CACHE/train/bin/python"
install() {
  command -v uv > /dev/null || python3 -m pip install -q uv || finish "could not install uv"
  venv() { local dir="$1"; shift; [ -x "$dir/bin/python" ] || uv venv -q --python 3.12 "$dir"; uv pip install -q --python "$dir/bin/python" "$@"; }
  # The versions of transformers, peft and accelerate are the ones the test run on a small model used.
  venv "$CACHE/train" "torch>=2.7" transformers==5.27.1 peft==0.22.0 accelerate==1.16.0 safetensors datasets pyarrow huggingface_hub httpx -e . || finish "could not install the training libraries"
  # Without this one the model still trains, but many times slower, so the run stops here if it doesn't work.
  venv "$CACHE/train" "flash-linear-attention[cuda]" || finish "could not install flash-linear-attention"
  venv "$CACHE/serve" "vllm>=0.17" httpx -e . || finish "could not install vLLM"
}
[ "${ARO_REHEARSAL:-}" = "1" ] || install
[ "${ARO_REHEARSAL:-}" = "1" ] || "$PY" - <<'EOF' || finish "the GPU or its fast library doesn't work"
import torch
from fla.ops.gated_delta_rule import chunk_gated_delta_rule  # noqa: F401
assert torch.cuda.is_available() and torch.cuda.is_bf16_supported(), "no suitable GPU"
free = torch.cuda.mem_get_info()[0] / 2**30
print(torch.cuda.get_device_name(0), f"{free:.0f} GB free")
assert free > 21, "another program is using the GPU"
EOF

say "2/6 building the data"
[ -s "$ROOT/data/bench.jsonl" ] && [ "${ARO_REBUILD:-}" != "1" ] || "$PY" -m aro_training.african --out "$ROOT/data" || finish "building the data failed"
BASE_ID=$("$PY" -m aro_training.foundations --get base_model); BASE_REV=$("$PY" -m aro_training.foundations --get revision)
BASE_DIR="${ARO_BASE_DIR:-}"
[ -n "$BASE_DIR" ] || BASE_DIR=$("$PY" -c "import sys; from huggingface_hub import snapshot_download as d; print(d(sys.argv[1], revision=sys.argv[2]))" "$BASE_ID" "$BASE_REV") || finish "could not download $BASE_ID"

ask() {  # ask <foundation> <model or folder> <name>: serves one model, asks the benchmark, stops the server
  [ -f "$ROOT/answers/$3.done" ] && return 0
  local cmd; cmd=$("$PY" -m aro_training.foundations --foundation "$1" --serve "$2" --name "$3")
  PATH="$CACHE/serve/bin:$PATH" setsid bash -c "exec $cmd" > "$ROOT/vllm-$3.log" 2>&1 &
  local server=$! ready=""
  for _ in $(seq 1 180); do
    curl -sf http://127.0.0.1:8000/v1/models | grep -q "\"$3\"" && { ready=1; break; }
    kill -0 "$server" 2>/dev/null || break
    sleep 5
  done
  local result=1
  [ -n "$ready" ] && "$PY" -m aro_training.african_eval ask --bench "$ROOT/data/bench.jsonl" --base-url http://127.0.0.1:8000/v1 --model "$3" --out "$ROOT/answers/$3.jsonl" && result=0
  kill -- "-$server" 2>/dev/null; wait "$server" 2>/dev/null; sleep 10
  [ "$result" = 0 ] && touch "$ROOT/answers/$3.done" || tail -30 "$ROOT/vllm-$3.log"
  return "$result"
}

# The new base is served first: if vLLM can't serve this kind of model, that shows before the hours of training.
say "3/6 testing the new base as it is, then today's ARO"
ask "$ARO_FOUNDATION" "$BASE_DIR" base || finish "the new base model could not be served or tested"
ask qwen3-4b Qwen/Qwen3-4B current || finish "today's model could not be served or tested"

say "4/6 training"
RUN="$ROOT/${ARO_RUN:-run-1}"
if [ ! -f "$RUN/adapter/aro_manifest.json" ]; then
  "$PY" -m aro_training.lora --model-path "$BASE_DIR" --data "$ROOT/data/train.jsonl" --out "$RUN" --max-hours "$ARO_MAX_HOURS"
  case $? in 0) ;; 3) finish "training would take longer than $ARO_MAX_HOURS hours, so it was not done";; *) finish "training failed: see $LOG";; esac
fi

say "5/6 merging"
[ -f "$RUN/model/ATTRIBUTION.txt" ] || "$PY" -m aro_training.merge --base "$BASE_DIR" --adapter "$RUN/adapter" --out "$RUN/model" || finish "merging failed"
rm -rf "$RUN/checkpoints"

say "6/6 testing the new ARO"
NAME="candidate-$(basename "$RUN")"
ask "$ARO_FOUNDATION" "$RUN/model" "$NAME" || finish "the new model could not be served or tested"
"$PY" -m aro_training.african_eval decide --bench "$ROOT/data/bench.jsonl" --candidate "$ROOT/answers/$NAME.jsonl" --current "$ROOT/answers/current.jsonl" \
  --base "$ROOT/answers/base.jsonl" --report "$RUN/report.json" | tee "$RUN/report.md"
[ "${PIPESTATUS[0]}" = 0 ] && finish "GO: the new model is better. It is in $RUN/model and is not live yet." 0
finish "NO-GO: today's ARO stays. The reasons are in $RUN/report.md." 1
