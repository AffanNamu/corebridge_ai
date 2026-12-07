"""Offline self-test for the ARO sandbox image. Renders a real ARO Video composition through the real handler, as a
video job does, and builds a small Cloud Blender model (GLB + preview), with no network (run the container with
--network none), and checks the results.

  docker run --rm --network none -v "$PWD/infra/sandbox:/t:ro" -v "$OUT:/out" IMAGE python /t/image/selftest.py

Exit code 0 = the image renders videos and builds Blender models with no installs and no downloads (fonts included)."""
import json, os, shutil, sys, time, types

sys.modules["runpod"] = types.ModuleType("runpod")  # the handler needs runpod only for serverless.start
sys.path.insert(0, "/t")
import handler  # noqa: E402

OUT = "/out" if os.path.isdir("/out") else "/tmp"
uploads, stages = [], []


EXT = {"video/mp4": "mp4", "image/jpeg": "jpg", "model/gltf-binary": "glb", "image/png": "png",
       "application/octet-stream": "fbx", "application/zip": "zip", "model/stl": "stl"}


def fake_put(url, path, content_type):
    # Named after the link: .../views gives selftest-views.png
    shutil.copy(path, f"{OUT}/selftest{'-views' if url.endswith('/views') else ''}{'-converted' if '/convert/' in url else ''}.{EXT.get(content_type, 'bin')}")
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

# Cloud Blender: a small table, built from an empty scene, exported as GLB and rendered once for the preview.
TABLE = """
import bpy
def box(name, loc, size):
    bpy.ops.mesh.primitive_cube_add(location=loc)
    o = bpy.context.object
    o.name, o.scale = name, (size[0] / 2, size[1] / 2, size[2] / 2)
    return o
wood = bpy.data.materials.new("Wood"); wood.diffuse_color = (0.45, 0.28, 0.15, 1)
for o in [box("Top", (0, 0, 0.75), (1.2, 0.7, 0.05))] + [box(f"Leg{i}", (x * 0.55, y * 0.3, 0.36), (0.05, 0.05, 0.72))
        for i, (x, y) in enumerate([(1, 1), (1, -1), (-1, 1), (-1, -1)])]:
    o.data.materials.append(wood)
"""
uploads.clear(); stages.clear()
started = time.time()
b = handler.run_job({"mode": "blender", "code": TABLE, "upload_url": "https://upload.invalid/m", "poster_upload_url": "https://upload.invalid/t",
                     "views_upload_url": "https://upload.invalid/views", "formats": ["fbx", "obj", "stl"],
                     "format_upload_urls": {f: f"https://upload.invalid/{f}" for f in ("fbx", "obj", "stl")}, "timeout_seconds": 240}, stages.append)
report = {k: v for k, v in b.items() if k != "output"}
report.update(output=str(b.get("output", ""))[-1500:], wall_seconds=round(time.time() - started, 1), uploads=uploads, stages=stages)
print(json.dumps(report, indent=1, ensure_ascii=False))

model = b.get("blender") or {}
glb = open(f"{OUT}/selftest.glb", "rb").read(4) if "model/gltf-binary" in uploads else b""
png = open(f"{OUT}/selftest.png", "rb").read(8) if "image/png" in uploads else b""
views = open(f"{OUT}/selftest-views.png", "rb").read(24) if os.path.isfile(f"{OUT}/selftest-views.png") else b""
problems += [
    *(["the Blender build failed"] if b.get("exit_code") != 0 or b.get("error") else []),
    *([f"something was installed for Blender: {b.get('setup')}"] if b.get("setup") else []),
    *([f"unexpected model {model}"] if model.get("objects") != 5 or not model.get("faces") else []),
    *(["the GLB is not glTF binary"] if glb != b"glTF" else []),
    *(["no PNG preview"] if png != b"\x89PNG\r\n\x1a\n" or not model.get("poster") else []),
    # The four views: a 640x640 PNG sheet (width and height are bytes 16-23 of the PNG header).
    *(["no 640x640 views sheet"] if views[:8] != b"\x89PNG\r\n\x1a\n" or views[16:24] != (640).to_bytes(4, "big") * 2 or not model.get("views") else []),
    *([f"Blender uploads {uploads}"] if uploads != ["model/gltf-binary", "application/octet-stream", "application/zip", "model/stl", "image/png", "image/png"] else []),
    *(["the FBX is not binary FBX"] if open(f"{OUT}/selftest.fbx", "rb").read(18) != b"Kaydara FBX Binary" else []),
    *(["the OBJ zip lacks model.obj/model.mtl"] if not {"model.obj", "model.mtl"} <= set(__import__("zipfile").ZipFile(f"{OUT}/selftest.zip").namelist()) else []),
    *([f"no STL file: {model}"] if not model.get("files", {}).get("stl") else []),
    *([f"Blender stages {stages}"] if [s.get("stage") for s in stages] != ["setting up", "building", "uploading"] else []),
]

# Converting an existing GLB (as for an ARO 3D model) to FBX, offline: the "download" is the GLB built above.
handler._download = lambda url, dest, limit=0: shutil.copy(f"{OUT}/selftest.glb", dest)
uploads.clear(); stages.clear()
c = handler.run_job({"mode": "blender", "code": "", "source_url": "https://download.invalid/model.glb", "formats": ["fbx"],
                     "format_upload_urls": {"fbx": "https://upload.invalid/convert/fbx"}, "timeout_seconds": 240}, stages.append)
print(json.dumps({k: v for k, v in c.items() if k != "output"}, indent=1))
problems += [
    *([f"the conversion failed: {str(c.get('output'))[-500:]}"] if c.get("exit_code") != 0 or c.get("error") else []),
    *([f"conversion uploads {uploads}"] if uploads != ["application/octet-stream"] else []),
    *(["the converted FBX is not binary FBX"] if uploads and open(f"{OUT}/selftest-converted.fbx", "rb").read(18) != b"Kaydara FBX Binary" else []),
    *([f"conversion stages {stages}"] if [s.get("stage") for s in stages] != ["setting up", "downloading", "converting", "uploading"] else []),
]
sys.exit("SELF-TEST FAILED: " + "; ".join(problems) if problems else 0)
