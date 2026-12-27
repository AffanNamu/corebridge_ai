#!/usr/bin/env bash
# Compares picture models on a rented GPU (see compare.py and docs/ARO_IMAGE.md, "Choosing the next model").
#
#   COMMIT=<commit of this repository> bash run.sh
#
# Needs a 48 GB NVIDIA GPU, about 90 GB of disk and RunPod's PyTorch 2.8 image. Touches nothing of the live ARO Image.
# Pictures and times: /out. "finished" is written at the end, whatever happened. All drawing ends 50 minutes after the start.
# Rent the pod with "stopAt" one hour ahead: RunPod then stops it whatever happens here. Put /out on a disk that survives the stop.
set -uo pipefail
OUT=/out; mkdir -p "$OUT" /work; exec > >(tee -a "$OUT/run.log") 2>&1
RAW="https://raw.githubusercontent.com/AffanNamu/corebridge_ai/${COMMIT:?set COMMIT}"
KLEIN=black-forest-labs/FLUX.2-klein-4B KLEIN_REV=e7b7dc27f91deacad38e78976d1f2b499d76a294
HIDREAM=HiDream-ai/HiDream-O1-Image-Dev-2604 HIDREAM_REV=b6acc2fe452b3120430620dc4354fa442ee081ea
HIDREAM_CODE=3237a638a5c2c7be106b0175958f4c0db8c2dfbf
finish() { echo "$1" > "$OUT/finished"; echo "== $1 ($(date -u +%T))"; exit 0; }
END=$((SECONDS + 3000))
left() { local s=$((END - SECONDS)); echo $((s > 1 ? s : 1)); }
step() { echo "== $1 ($(date -u +%T))"; }

step "getting the test"
cd /work
for f in compare.py scenes.json; do curl -fsSL "$RAW/infra/image_worker/compare/$f" -o "$f" || finish "could not get $f"; done
curl -fsSL "$RAW/infra/image_worker/requirements.txt" -o klein.txt || finish "could not get requirements.txt"
command -v uv >/dev/null || pip install -q uv
nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv

step "installing"
uv venv -q --system-site-packages /venv/klein && uv pip install -q --python /venv/klein/bin/python --require-hashes --no-deps -r klein.txt || finish "klein packages failed"
# pip, not uv: it sees the image's own PyTorch and leaves it alone.
python3 -m venv --system-site-packages /venv/hidream && /venv/hidream/bin/pip install -q --no-cache-dir \
  transformers==4.57.1 diffusers==0.36.0 accelerate==1.13.0 einops scipy tqdm "numpy<2.4" "pillow<13" sentencepiece || finish "hidream packages failed"
/venv/hidream/bin/python -c "import torch, torchvision; assert torch.__version__.startswith('2.8') and torch.cuda.is_available(), torch.__version__" || finish "PyTorch is not the image's own"
curl -fsSL "https://codeload.github.com/HiDream-ai/HiDream-O1-Image/tar.gz/$HIDREAM_CODE" | tar xz && mv "HiDream-O1-Image-$HIDREAM_CODE" hidream || finish "hidream code failed"
# Their own instruction for machines without flash-attn: ordinary attention instead.
sed -i 's/"use_flash_attn": True/"use_flash_attn": False/' hidream/models/pipeline.py
grep -q '"use_flash_attn": False' hidream/models/pipeline.py || finish "the attention switch was not found"

step "downloading the models"
get() { /venv/klein/bin/python - "$@" <<'P'
import sys
from huggingface_hub import snapshot_download
repo, rev, to, *files = sys.argv[1:]
snapshot_download(repo, revision=rev, local_dir=to, allow_patterns=files, max_workers=16)
P
}
get $KLEIN $KLEIN_REV /models/klein model_index.json 'scheduler/*' 'text_encoder/*' 'tokenizer/*' 'transformer/*' 'vae/*' & a=$!
get $HIDREAM $HIDREAM_REV /models/hidream '*.json' '*.safetensors' '*.txt' & b=$!
wait $a || finish "klein download failed"

step "drawing with today's model"
timeout "$(left)" /venv/klein/bin/python compare.py klein "$OUT" /models/klein || echo "klein stopped"
wait $b || finish "hidream download failed"
step "drawing with HiDream-O1"
FA_VERSION=0 PYTHONPATH=/work/hidream timeout "$(left)" /venv/hidream/bin/python compare.py hidream "$OUT" /models/hidream || echo "hidream stopped"
step "making the sheets"
/venv/klein/bin/python compare.py sheet "$OUT"
finish "done"
