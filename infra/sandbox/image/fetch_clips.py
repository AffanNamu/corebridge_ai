"""Downloads ARO Clips' models into /opt/aro-clips at image build time (see handler.py, "ARO Clips").

    whisper-small/   OpenAI's Whisper small (MIT) converted for faster-whisper / CTranslate2 by Systran (MIT), at a
                     pinned revision: speech to text with a time for every word, in about 99 languages, on the CPU
    yunet.onnx       YuNet face detector (MIT, Shiqi Yu), from OpenCV's model zoo at a pinned revision

Every file is checked against its SHA-256. The table must match CLIPS_FILES in handler.py (tests/test_clips.py checks).

Run: python3 fetch_clips.py [dest]   (dest defaults to /opt/aro-clips)
"""
import hashlib, os, sys, time, urllib.request

_HF = "https://huggingface.co"
WHISPER_REV = "536b0662742c02347bc0e980a01041f333bce120"   # Systran/faster-whisper-small
YUNET_REV = "3cc26e7f1014a5ee5d74a42acee58bafc9d0a310"     # opencv/face_detection_yunet
FILES = {  # destination: (url, sha256)
    "whisper-small/config.json": (f"{_HF}/Systran/faster-whisper-small/resolve/{WHISPER_REV}/config.json",
                                  "b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828"),
    "whisper-small/model.bin": (f"{_HF}/Systran/faster-whisper-small/resolve/{WHISPER_REV}/model.bin",
                                "3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671"),
    "whisper-small/tokenizer.json": (f"{_HF}/Systran/faster-whisper-small/resolve/{WHISPER_REV}/tokenizer.json",
                                     "fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab"),
    "whisper-small/vocabulary.txt": (f"{_HF}/Systran/faster-whisper-small/resolve/{WHISPER_REV}/vocabulary.txt",
                                     "34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913"),
    "yunet.onnx": (f"{_HF}/opencv/face_detection_yunet/resolve/{YUNET_REV}/face_detection_yunet_2023mar.onnx",
                   "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"),
}
# --- end of table


def sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def main(dest: str) -> None:
    for rel, (url, want) in FILES.items():
        path = os.path.join(dest, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        for attempt in range(4):
            try:
                urllib.request.urlretrieve(url, path + ".part")
                break
            except OSError as err:
                if attempt == 3:
                    raise
                print(f"{rel}: {err}; retrying", file=sys.stderr)
                time.sleep(5 * (attempt + 1))
        got = sha256(path + ".part")
        if got != want:
            os.remove(path + ".part")
            sys.exit(f"{rel}: checksum {got} is not {want}")
        os.replace(path + ".part", path)
        print(f"{rel}: ok ({os.path.getsize(path)} bytes)")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "/opt/aro-clips")
