"""Offline self-test for the ARO sandbox image. Renders a real ARO Video composition through the real handler, as a
video job does, with no network (run the container with --network none), and checks the result.

  docker run --rm --network none -v "$PWD/infra/sandbox:/t:ro" -v "$OUT:/out" IMAGE python /t/image/selftest.py

Exit code 0 = the image renders videos with no installs and no downloads (fonts included)."""
import json, os, shutil, sys, time, types

sys.modules["runpod"] = types.ModuleType("runpod")  # the handler needs runpod only for serverless.start
sys.path.insert(0, "/t")
import handler  # noqa: E402

OUT = "/out" if os.path.isdir("/out") else "/tmp"
uploads, stages = [], []


def fake_put(url, path, content_type):
    shutil.copy(path, f"{OUT}/selftest.{'mp4' if content_type == 'video/mp4' else 'jpg'}")
    uploads.append(content_type)


handler._put = fake_put
html = open("/t/image/selftest-video.html", encoding="utf-8").read()
started = time.time()
r = handler.run_job({"mode": "video", "html": html, "upload_url": "https://upload.invalid/v", "poster_upload_url": "https://upload.invalid/p",
                     "quality": "draft", "fps": 30, "timeout_seconds": 300}, stages.append)
report = {k: v for k, v in r.items() if k != "output"}
report.update(output=str(r.get("output", ""))[-1500:], wall_seconds=round(time.time() - started, 1), uploads=uploads, stages=stages)
print(json.dumps(report, indent=1, ensure_ascii=False))

video = r.get("video") or {}
problems = [
    *(["the render failed"] if r.get("exit_code") != 0 or r.get("error") else []),
    *([f"something was installed at render time: {r.get('setup')}"] if r.get("setup") else []),
    *([f"unexpected size {video.get('width')}x{video.get('height')}"] if (video.get("width"), video.get("height")) != (1920, 1080) else []),
    *([f"unexpected length {video.get('seconds')}"] if not 7.5 <= float(video.get("seconds") or 0) <= 8.5 else []),
    *([f"fonts not embedded: {video.get('fonts')}"] if video.get("fonts") != ["ibm-plex-mono", "ibm-plex-sans", "noto-sans", "noto-sans-mono"] else []),
    *(["no poster"] if not video.get("poster") or uploads != ["video/mp4", "image/jpeg"] else []),
    *([f"stages {stages}"] if [s.get("stage") for s in stages] != ["setting up", "rendering", "uploading"] else []),
]
sys.exit("SELF-TEST FAILED: " + "; ".join(problems) if problems else 0)
