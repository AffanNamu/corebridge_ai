"""Exports Meta's AudioSeal watermarker (MIT, code and weights) to ONNX, so the sandbox can mark and check ARO voices
with onnxruntime alone (PyTorch stays in this build stage, out of the image).

The weights are downloaded at a pinned revision and checked against their SHA-256. Both models work on 3-second windows
at 16 kHz (handler.py cuts audio into windows). After exporting, the ONNX models are tested: a marked noise clip must
score above 0.9 with all 16 bits read back, and an unmarked one below 0.1.

Run: python3 export_watermark.py <dest>
"""
import hashlib, sys, urllib.request

import numpy as np
import torch
import audioseal.loader as loader
from audioseal import AudioSeal

REV = "https://huggingface.co/facebook/audioseal/resolve/3c19eba53390776cf2cc9ed5f6c9ac67ce72ecba"
WEIGHTS = {
    "generator_base.pth": "7a845b5fbe9364a63a3909d8ab3fe064d13a76ae4c2e983573e08c69b7b51748",
    "detector_base.pth": "8a78e8a83584113523e161fc599fcab10fd0e94c04d2eb9d2fa1e9ec91ab69d9",
}
WINDOW = 48000  # 3 s at 16 kHz: keep in step with WM_WINDOW in handler.py


def pinned(url, device="cpu"):
    name = str(url).rsplit("/", 1)[-1]
    path = f"/tmp/{name}"
    urllib.request.urlretrieve(f"{REV}/{name}", path)
    got = hashlib.sha256(open(path, "rb").read()).hexdigest()
    if got != WEIGHTS[name]:
        sys.exit(f"{name}: sha256 {got}, expected {WEIGHTS[name]}")
    return torch.load(path, map_location=device)


class Mark(torch.nn.Module):
    def __init__(self, g):
        super().__init__()
        self.g = g

    def forward(self, audio, message):
        return self.g.get_watermark(audio, 16000, message=message)


class Detect(torch.nn.Module):
    def __init__(self, d):
        super().__init__()
        self.d = d

    def forward(self, audio):
        return self.d(audio, 16000)


def main(dest: str) -> None:
    loader.load_model_checkpoint = pinned  # instead of AudioSeal's own unpinned download
    gen = AudioSeal.load_generator("audioseal_wm_16bits").eval()
    det = AudioSeal.load_detector("audioseal_detector_16bits").eval()
    torch.manual_seed(0)
    x = torch.randn(1, 1, WINDOW) * 0.1
    msg = torch.randint(0, 2, (1, 16))
    with torch.no_grad():
        torch.onnx.export(Mark(gen), (x, msg), f"{dest}/aro_wm_gen.onnx", input_names=["audio", "message"],
                          output_names=["watermark"], opset_version=17, dynamo=False)
        torch.onnx.export(Detect(det), (x,), f"{dest}/aro_wm_det.onnx", input_names=["audio"],
                          output_names=["frames", "message"], opset_version=17, dynamo=False)

    import onnxruntime as ort
    g = ort.InferenceSession(f"{dest}/aro_wm_gen.onnx")
    d = ort.InferenceSession(f"{dest}/aro_wm_det.onnx")
    a = (np.random.default_rng(0).standard_normal((1, 1, WINDOW)) * 0.1).astype(np.float32)
    w = g.run(None, {"audio": a, "message": msg.numpy()})[0]
    marked, bits = d.run(None, {"audio": a + w})
    clean, _ = d.run(None, {"audio": a})
    ok_bits = int(((bits.reshape(-1) > 0.5).astype(int) == msg.numpy().reshape(-1)).sum())
    print(f"marked {marked[0, 1].mean():.4f} ({ok_bits}/16 bits), unmarked {clean[0, 1].mean():.4f}")
    if marked[0, 1].mean() < 0.9 or ok_bits < 16 or clean[0, 1].mean() > 0.1:
        sys.exit("The exported watermark models don't work.")


if __name__ == "__main__":
    main(sys.argv[1])
