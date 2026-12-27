"""The scene painter of ARO Image 2.0: HiDream-O1-Image-Dev-2604 (MIT, 8B) and a face finder, in a process of their own.

Why a second process: HiDream's code needs transformers 4.57, FLUX.2 [klein] (handler.py) needs transformers 5. Each has
its own Python packages (requirements-scene.txt here, requirements.txt there) and both keep their model on the GPU.

handler.py starts it and talks to it in JSON lines (one question on stdin, one answer on stdout; everything the libraries
print goes to stderr):

  -> {"ready": true, "load_ms": 41000, "revision": "..."}                                  once, when the model is loaded
  <- {"op": "draw", "prompt": "...", "width": 2304, "height": 1728, "seed": 1, "to": "/tmp/x/scene.png"}
  -> {"ok": true, "ms": 30120}
  <- {"op": "faces", "from": "/tmp/x/a.png"}
  -> {"ok": true, "faces": [[x, y, w, h, score, [r, g, b]], ...]}       colour: the middle of the face
  -> {"error": "...", "oom": false}                                                             when something went wrong

HiDream-O1-Image: Copyright (c) 2026 HiDream.ai, MIT. YuNet: Copyright (c) 2020 Shiqi Yu, MIT. Both are downloaded at a
pinned revision and checked; nothing of them is kept in this repository.
"""
import hashlib
import json
import os
import sys
import time
import urllib.request

MODEL_ID = "HiDream-ai/HiDream-O1-Image-Dev-2604"
MODEL_REVISION = "b6acc2fe452b3120430620dc4354fa442ee081ea"
CODE_COMMIT = "3237a638a5c2c7be106b0175958f4c0db8c2dfbf"
CODE = {  # models/<file> of github.com/HiDream-ai/HiDream-O1-Image at CODE_COMMIT: SHA-256
    "__init__.py": "9ba51e90a7ed4da84d2775b92b79994b3e18e196691d1c45fd9031b9a2982fba",
    "flash_scheduler.py": "f8f17306602acce96eca46bbbb51890adf833069ca4d5788b08316575c9dd448",
    "fm_solvers_unipc.py": "d885dbe7897502b3eec515ee79ee0dc2251977c04a2787ea6c18824204cced12",
    "pipeline.py": "68156223cfa6cf86e52776cf8480cd5446d311dd3313a8104adc0355bf0460a6",
    "qwen3_vl_transformers.py": "313736a4c8f204a267eb435bdd1837b01c158b38a919cd4d3d7804914bdb5569",
    "utils.py": "32faef1e2b2fe4c5e75fc12dbefb89d708dfccb1cd390a2a59d2f9011c319a7e",
}
YUNET_URL = ("https://huggingface.co/opencv/face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/"
             "face_detection_yunet_2023mar.onnx")
YUNET_SHA256 = "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"
MODEL_FILES = ["*.json", "*.safetensors", "*.txt"]
CACHE_ROOT = "/runpod-volume/huggingface-cache/hub"
HOME = os.environ.get("SCENE_HOME", "/tmp/aro-scene")
FACE_SCORE = 0.8


def fetch(url: str, sha256: str, dest: str) -> None:
    for i in range(4):
        try:
            body = urllib.request.urlopen(url, timeout=60).read()
            break
        except Exception:  # noqa: BLE001 - tried again, then reported
            if i == 3:
                raise
            time.sleep(2 * i + 1)
    got = hashlib.sha256(body).hexdigest()
    if got != sha256:
        raise RuntimeError(f"{os.path.basename(dest)} is not the pinned file ({got[:12]})")
    with open(dest, "wb") as f:
        f.write(body)


def get_code() -> str:
    folder = os.path.join(HOME, "code")
    os.makedirs(os.path.join(folder, "models"), exist_ok=True)
    for name, sha in CODE.items():
        fetch(f"https://raw.githubusercontent.com/HiDream-ai/HiDream-O1-Image/{CODE_COMMIT}/models/{name}", sha,
              os.path.join(folder, "models", name))
    # The makers' own instruction for machines without the flash-attn package: ordinary attention instead.
    path = os.path.join(folder, "models", "pipeline.py")
    text = open(path).read()
    if text.count('"use_flash_attn": True') != 1:
        raise RuntimeError("the attention switch was not found")
    open(path, "w").write(text.replace('"use_flash_attn": True', '"use_flash_attn": False'))
    return folder


def model_path() -> str:
    pinned = os.path.join(CACHE_ROOT, "models--" + MODEL_ID.replace("/", "--"), "snapshots", MODEL_REVISION)
    if os.path.isfile(os.path.join(pinned, "config.json")):
        return pinned
    from huggingface_hub import snapshot_download

    return snapshot_download(MODEL_ID, revision=MODEL_REVISION, cache_dir=os.path.join(HOME, "model"),
                             allow_patterns=MODEL_FILES, max_workers=16)


class Painter:
    def __init__(self):
        os.environ["FA_VERSION"] = "0"
        sys.path.insert(0, get_code())
        path = model_path()
        import torch
        from transformers import AutoProcessor
        from models.pipeline import DEFAULT_TIMESTEPS, generate_image
        from models.qwen3_vl_transformers import Qwen3VLForConditionalGeneration

        self.torch, self.draw_image, self.timesteps = torch, generate_image, DEFAULT_TIMESTEPS
        self.processor = AutoProcessor.from_pretrained(path)
        tokenizer = getattr(self.processor, "tokenizer", self.processor)
        for name in ("boi", "bor", "eor", "bot", "tms"):  # short names the pipeline looks for
            setattr(tokenizer, f"{name}_token", f"<|{name}_token|>")
        self.model = Qwen3VLForConditionalGeneration.from_pretrained(path, torch_dtype=torch.bfloat16, device_map="cuda").eval()

    def draw(self, q: dict) -> None:
        # The settings of the "Dev" model as its makers give them: 28 steps, no guidance.
        with self.torch.no_grad():
            img = self.draw_image(
                model=self.model, processor=self.processor, prompt=q["prompt"], ref_image_paths=[], height=q["height"],
                width=q["width"], num_inference_steps=28, guidance_scale=0.0, shift=1.0, timesteps_list=self.timesteps,
                scheduler_name="flash", seed=q["seed"], noise_scale_start=8.0, noise_scale_end=8.0, noise_clip_std=8.0)
        img.convert("RGB").save(q["to"], compress_level=1)
        self.torch.cuda.empty_cache()  # the other process needs the room next


class Faces:
    def __init__(self, path: str = ""):
        self.path = path
        if not path:
            os.makedirs(HOME, exist_ok=True)
            self.path = os.path.join(HOME, "yunet.onnx")
            fetch(YUNET_URL, YUNET_SHA256, self.path)

    def find(self, image: str) -> list:
        import cv2
        import numpy as np

        img = cv2.imread(image)
        h, w = img.shape[:2]
        _, found = cv2.FaceDetectorYN.create(self.path, "", (w, h), FACE_SCORE, 0.3, 200).detect(img)
        out = []
        for f in found if found is not None else []:
            x, y, fw, fh = (int(round(float(v))) for v in f[:4])
            mid = img[max(0, y + fh // 4):y + fh * 3 // 4 + 1, max(0, x + fw // 4):x + fw * 3 // 4 + 1].reshape(-1, 3)
            if len(mid):
                b, g, r = (int(v) for v in np.median(mid, axis=0))
                out.append([x, y, fw, fh, round(float(f[-1]), 3), [r, g, b]])
        return sorted(out)


def serve(painter, faces, ask, answer) -> None:
    for line in ask:
        try:
            q = json.loads(line)
            started = time.time()
            if q["op"] == "draw":
                painter.draw(q)
                answer({"ok": True, "ms": int((time.time() - started) * 1000)})
            elif q["op"] == "faces":
                answer({"ok": True, "faces": faces.find(q["from"])})
            else:
                answer({"error": f"unknown question {q['op']!r}"})
        except Exception as err:  # noqa: BLE001 - reported to handler.py, which decides
            print(f"scene error: {type(err).__name__}: {err}", file=sys.stderr, flush=True)
            answer({"error": f"{type(err).__name__}: {str(err)[:200]}", "oom": "out of memory" in str(err).lower()})


def main() -> None:
    out = os.fdopen(os.dup(1), "w")
    os.dup2(2, 1)  # the libraries print to stdout; only answers may go there

    def answer(message: dict) -> None:
        out.write(json.dumps(message) + "\n")
        out.flush()

    started = time.time()
    try:
        faces, painter = Faces(), Painter()
    except Exception as err:  # noqa: BLE001
        print(f"scene load error: {type(err).__name__}: {err}", file=sys.stderr, flush=True)
        answer({"error": f"{type(err).__name__}: {str(err)[:200]}", "oom": "out of memory" in str(err).lower()})
        sys.exit(1)
    answer({"ready": True, "load_ms": int((time.time() - started) * 1000), "revision": MODEL_REVISION})
    serve(painter, faces, sys.stdin, answer)


if __name__ == "__main__":
    main()
