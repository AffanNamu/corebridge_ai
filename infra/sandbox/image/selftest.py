"""Offline self-test for the ARO sandbox image. Renders a real ARO Video composition through the real handler, as a
video job does, and builds a small Cloud Blender model (GLB + preview), with no network (run the container with
--network none), and checks the results.

  docker run --rm --network none -v "$PWD/infra/sandbox:/t:ro" -v "$OUT:/out" IMAGE python /t/image/selftest.py

Exit code 0 = the image renders videos, builds Blender models, speaks (watermarked) and makes clips (speech to text,
faces, captions) with no installs and no downloads (fonts, voice and clip models included)."""
import json, os, shutil, sys, time, types

sys.modules["runpod"] = types.ModuleType("runpod")  # the handler needs runpod only for serverless.start
sys.path.insert(0, "/t")
import handler  # noqa: E402

OUT = "/out" if os.path.isdir("/out") else "/tmp"
uploads, stages = [], []


EXT = {"video/mp4": "mp4", "image/jpeg": "jpg", "model/gltf-binary": "glb", "image/png": "png",
       "application/octet-stream": "fbx", "application/zip": "zip", "model/stl": "stl", "audio/mp4": "m4a"}


def fake_put(url, path, content_type):
    if url.endswith("/anim/sim"):  # a baked physics scene
        shutil.copy(path, f"{OUT}/selftest-sim.blend")
        uploads.append("blend")
        return
    # Named after the link: .../views gives selftest-views.png
    anim = f"-anim-{url.rsplit('/', 1)[-1]}" if "/anim/" in url or "/voice/" in url else ""
    shutil.copy(path, f"{OUT}/selftest{'-views' if url.endswith('/views') else ''}{'-converted' if '/convert/' in url else ''}{anim}.{EXT.get(content_type, 'bin')}")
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
    *([f"stages {stages}"] if [s.get("stage") for s in stages] != ["setting up", "checking the frames", "rendering", "compressing", "uploading"] else []),
    *([f"the frame check: {video.get('frames')}"] if (video.get("frames") or {}).get("error") or (video.get("frames") or {}).get("left") else []),
    *(["the frame check saw an empty scene"] if (video.get("frames") or {}).get("blank") else []),
]

# ARO Sound: the same composition with a spoken voice-over (Kokoro, watermarked), a music bed, effects timed to the motion
# and word-timed captions (selftest-sound.json, made by selftest-fixture.ts). The sound must come out as AAC 48 kHz
# stereo at -14 LUFS with ARO's voice watermark still found in the final mix.
sound = json.load(open("/t/image/selftest-sound.json", encoding="utf-8"))
uploads.clear(); stages.clear()
started = time.time()
v = handler.run_job({"mode": "video", "html": html, "upload_url": "https://upload.invalid/voice/sound",
                     "poster_upload_url": "https://upload.invalid/voice/sound-poster", "quality": "draft", "fps": 30, "timeout_seconds": 300,
                     "voiceover": {"text": "Three clinics in Kaduna stay open all night. The power stays on.", "voice": "af_heart"},
                     "sound": sound}, stages.append)
report = {k: val for k, val in v.items() if k != "output"}
report.update(output=str(v.get("output", ""))[-1500:], wall_seconds=round(time.time() - started, 1), uploads=uploads, stages=stages)
print(json.dumps(report, indent=1, ensure_ascii=False))
sv = v.get("video") or {}
mixed = sv.get("sound") or {}
audio = {}
if os.path.isfile(f"{OUT}/selftest-anim-sound.mp4"):
    import subprocess
    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name,sample_rate,channels",
                            "-of", "json", f"{OUT}/selftest-anim-sound.mp4"], capture_output=True, text=True)
    audio = (json.loads(probe.stdout or "{}").get("streams") or [{}])[0]
problems += [
    *([f"the sound render failed: {str(v.get('output'))[-500:]}"] if v.get("exit_code") != 0 or v.get("error") else []),
    *([f"sound stages {stages}"] if [x.get("stage") for x in stages] != ["setting up", "voice-over", "checking the frames", "rendering",
                                                                        "mixing the sound", "compressing", "uploading"] else []),
    *([f"the voice-over: {sv.get('voiceover')}"] if not (sv.get("voiceover") or {}).get("watermarked") or (sv.get("voiceover") or {}).get("error") else []),
    *([f"the mix: {mixed}"] if mixed.get("error") or mixed.get("music") != sound["music"] or not mixed.get("voice")
      or mixed.get("effects") != len(sound["cues"]) or abs(float(mixed.get("lufs") or 0) + 14) > 1 else []),
    *([f"the voice watermark was lost in the mix: {mixed.get('watermark')}"] if not (mixed.get("watermark") or {}).get("aro") else []),
    *([f"captions: {sv.get('captions')}"] if int((sv.get("captions") or {}).get("lines") or 0) < 2 else []),
    *([f"the frame check with captions: {sv.get('frames')}"] if (sv.get("frames") or {}).get("error") or (sv.get("frames") or {}).get("captions", 0) < 2 else []),
    *([f"the video's sound is not AAC 48 kHz stereo: {audio}"] if (audio.get("codec_name"), audio.get("sample_rate"), audio.get("channels")) != ("aac", "48000", 2) else []),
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

# ARO Animation: EEVEE on the CPU (Mesa llvmpipe on Xvfb). A spinning cube without a camera (ARO adds an orbit camera):
# a preview sheet, frames 1-6 and 7-12 as two segments, then the segments joined into one MP4 with a poster.
SPIN = """
import bpy, math
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.5))
cube = bpy.context.object
cube.keyframe_insert("rotation_euler", frame=1)
cube.rotation_euler = (0, 0, math.radians(90))
cube.keyframe_insert("rotation_euler", frame=ARO_FRAMES)
"""
A = {"frames": 12, "fps": 24, "width": 720, "height": 720, "samples": 2}
uploads.clear(); stages.clear()
started = time.time()
pv = handler.run_job({"mode": "blender", "code": SPIN, "animation": {**A, "preview": True},
                      "poster_upload_url": "https://upload.invalid/anim/preview", "timeout_seconds": 240}, stages.append)
s1 = handler.run_job({"mode": "blender", "code": SPIN, "animation": {**A, "start": 1, "end": 6},
                      "upload_url": "https://upload.invalid/anim/s1", "timeout_seconds": 240})
s2 = handler.run_job({"mode": "blender", "code": SPIN, "animation": {**A, "start": 7, "end": 12},
                      "upload_url": "https://upload.invalid/anim/s2", "timeout_seconds": 240})
handler._download = lambda url, dest, limit=0: shutil.copy(f"{OUT}/selftest-anim-{url.rsplit('/', 1)[-1]}.mp4", dest)
jv = handler.run_job({"mode": "join_video", "segment_urls": ["https://download.invalid/s1", "https://download.invalid/s2"],
                      "upload_url": "https://upload.invalid/anim/final", "poster_upload_url": "https://upload.invalid/anim/poster",
                      "fps": 24, "timeout_seconds": 120})
print(json.dumps({"preview": pv.get("animation"), "s1": s1.get("animation"), "s2": s2.get("animation"), "join": jv.get("video"),
                  "seconds": round(time.time() - started, 1)}, indent=1))
sheet = open(f"{OUT}/selftest-anim-preview.png", "rb").read(24) if os.path.isfile(f"{OUT}/selftest-anim-preview.png") else b""
pa = pv.get("animation") or {}
problems += [
    *([f"the animation preview failed: {str(pv.get('error') or pv.get('output'))[-800:]}"] if pv.get("exit_code") != 0 or pv.get("error") else []),
    *([f"preview facts {pa}"] if pa.get("moving") is not True or pa.get("camera") is not False or pa.get("preview_frames") != [1, 4, 8, 12] else []),
    # Four 480x480 frames as one 960x960 sheet.
    *(["no 960x960 preview sheet"] if sheet[:8] != b"\x89PNG\r\n\x1a\n" or sheet[16:24] != (960).to_bytes(4, "big") * 2 else []),
    *([f"animation stages {stages}"] if [s.get("stage") for s in stages] != ["setting up", "building", "uploading"] else []),
    *([f"segment 1 {s1.get('animation')} {str(s1.get('error') or s1.get('output'))[-500:]}"] if (s1.get("animation") or {}).get("last") != 6 else []),
    *([f"segment 2 {s2.get('animation')} {str(s2.get('error') or s2.get('output'))[-500:]}"] if (s2.get("animation") or {}).get("last") != 12 else []),
    *([f"the join failed: {jv.get('error') or str(jv.get('output'))[-500:]}"] if jv.get("exit_code") != 0 or jv.get("error") else []),
    *([f"joined video {jv.get('video')}"] if (jv.get("video") or {}).get("seconds") != 0.5 or (jv.get("video") or {}).get("width") != 720
      or not (jv.get("video") or {}).get("poster") else []),
    # The joined video went through compression: smaller and SSIM >= 0.985, or the original kept for a stated reason.
    *([f"compression {(jv.get('video') or {}).get('compression')}"]
      if not (((jv.get("video") or {}).get("compression") or {}).get("compressed")
              or ((jv.get("video") or {}).get("compression") or {}).get("original_bytes")) else []),
]

# The look kit: every helper runs in the image and finds its assets (realistic and cartoon), offline.
REAL = """
import bpy
assert len(ARO_HDRIS) == 4 and len(ARO_MATERIALS) == 13, (ARO_HDRIS, ARO_MATERIALS)
aro_look("realistic")
aro_hdri("studio", strength=0.9, rotation=30, background=(0.02, 0.02, 0.02))
bpy.ops.mesh.primitive_plane_add(size=4)
aro_pbr(bpy.context.object, "marble_black", scale=1.2)
bpy.ops.mesh.primitive_cube_add(size=0.6, location=(0, 0, 0.3))
cube = bpy.context.object
aro_bevel(cube, 0.03)
aro_pbr(cube, "wood", tint=(1.0, 0.9, 0.8))
cube.keyframe_insert("location", frame=1)
cube.location.z = 0.6
cube.keyframe_insert("location", frame=ARO_FRAMES)
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.25, location=(0.8, 0, 0.25))
aro_glass(bpy.context.object)
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.2, location=(-0.8, 0, 0.2))
aro_metal(bpy.context.object, (1.0, 0.72, 0.32))
aro_studio_lights((0, 0, 0.3), 3.0)
"""
TOON = """
import bpy
aro_look("cartoon")
aro_sky(stars=0.5)
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.5, location=(0, 0, 0.5))
ball = bpy.context.object
aro_toon(ball, (0.95, 0.2, 0.15))
aro_outline(ball, 0.03)
ball.keyframe_insert("location", frame=1)
ball.location.z = 1.2
ball.keyframe_insert("location", frame=ARO_FRAMES)
sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN"))
bpy.context.scene.collection.objects.link(sun)
"""
# Trees, a wood and grass, in both looks: every kind and season grows, copies share their meshes, the foot is on the
# ground, the height is the one asked for, and the same seed always gives the same tree.
TREES = """
import bpy
aro_look("%s")
aro_sky()
bpy.ops.mesh.primitive_plane_add(size=60)
ground = bpy.context.object
if "%s" == "realistic":
    aro_pbr(ground, "grass")
real = "%s" == "realistic"
for i, kind in enumerate(ARO_TREES):
    season = list(ARO_SEASONS)[i % len(ARO_SEASONS)]
    tree = aro_tree(kind, 6.0 if kind != "bush" else 1.5, (i * 5 - 17, 0, 0), seed=i + 1, season=season)
    zs = [v.co.z for v in tree.data.vertices]
    assert abs(min(zs)) < 0.6, (kind, min(zs))
    if real:
        assert 0.8 * (1.5 if kind == "bush" else 6) < max(zs) < 1.3 * (1.5 if kind == "bush" else 6), (kind, max(zs))
        assert len(tree.data.polygons) < 90000, (kind, len(tree.data.polygons))
        assert len(tree.data.materials) == 2
one = [tuple(v.co) for v in aro_tree("oak", 6, (0, 9, 0), seed=5).data.vertices]
if real:
    bpy.data.meshes[[m.name for m in bpy.data.meshes if m.name.startswith("ARO oak 6.00 5")][0]].name = "kept"
    assert one == [tuple(v.co) for v in aro_tree("oak", 6, (9, 9, 0), seed=5).data.vertices], "a seed gave two trees"
wood = aro_trees(("ash", "pine"), 12, (-25, 12, 25, 28), keep_clear=[(0, 20, 6)], ground=ground)
assert len(wood) == 12 and len({o.data.name for o in wood}) <= 6
assert all((o.location.x ** 2 + (o.location.y - 20) ** 2) ** 0.5 > 6 for o in wood)
if real:
    assert aro_grass((-3, -8, 3, -4), 0.1, ground=ground)
"""
for name, code in (("realistic", REAL), ("cartoon", TOON), ("trees", TREES.replace("%s", "realistic")),
                   ("toon-trees", TREES.replace("%s", "cartoon"))):
    r = handler.run_job({"mode": "blender", "code": code, "animation": {**A, "preview": True},
                         "poster_upload_url": f"https://upload.invalid/anim/kit-{name}", "timeout_seconds": 240})
    print(name, json.dumps(r.get("animation")))
    if r.get("exit_code") != 0 or r.get("error") or not os.path.isfile(f"{OUT}/selftest-anim-kit-{name}.png"):
        problems.append(f"the {name} look kit failed: {str(r.get('error') or r.get('output'))[-800:]}")

# Physics: a cloth falling on a box and a crate tumbling, in wind. The preview bakes the simulation and hands the
# baked scene on; a chunk starting at frame 9 renders from it without simulating again.
PHYS = """
import bpy
bpy.ops.mesh.primitive_plane_add(size=6)
floor = bpy.context.object
aro_collider(floor)
aro_rigid(floor, kind="passive")
bpy.ops.mesh.primitive_cube_add(size=0.8, location=(0, 0, 0.4))
aro_collider(bpy.context.object)
bpy.ops.mesh.primitive_plane_add(size=1.4, location=(0, 0, 1.3))
aro_cloth(bpy.context.object, kind="cotton", cuts=12)
bpy.ops.mesh.primitive_cube_add(size=0.3, location=(1.2, 0, 1.0), rotation=(0.4, 0.3, 0.2))
aro_rigid(bpy.context.object, mass=1.0, shape="BOX")
aro_wind(strength=4, location=(-2, 0, 1))
"""
pv = handler.run_job({"mode": "blender", "code": PHYS, "animation": {**A, "preview": True},
                      "poster_upload_url": "https://upload.invalid/anim/phys-preview", "sim_upload_url": "https://upload.invalid/anim/sim",
                      "timeout_seconds": 240})
pa = pv.get("animation") or {}
print("physics preview", json.dumps(pa))
handler._download = lambda url, dest, limit=0: shutil.copy(f"{OUT}/selftest-sim.blend", dest)
ch = handler.run_job({"mode": "blender", "code": PHYS, "animation": {**A, "start": 9, "end": 12, "sim_url": "https://download.invalid/sim"},
                      "upload_url": "https://upload.invalid/anim/phys-seg", "timeout_seconds": 240})
ca = ch.get("animation") or {}
print("physics chunk", json.dumps(ca))
problems += [
    *([f"physics preview: {pa} {str(pv.get('error') or pv.get('output'))[-800:]}"]
      if pv.get("exit_code") != 0 or not pa.get("physics") or not pa.get("sim_file") or not os.path.isfile(f"{OUT}/selftest-sim.blend") else []),
    *([f"physics chunk: {ca} {str(ch.get('error') or ch.get('output'))[-800:]}"]
      if ch.get("exit_code") != 0 or ca.get("last") != 12 or ca.get("sim_from_preview") is not True else []),
]
FLUID = PHYS + "\nbpy.ops.mesh.primitive_cube_add(size=1)\nbpy.context.object.modifiers.new('f', 'FLUID')\n"
fl = handler.run_job({"mode": "blender", "code": FLUID, "animation": {**A, "preview": True},
                      "poster_upload_url": "https://upload.invalid/anim/phys-fluid", "timeout_seconds": 120})
if fl.get("exit_code") != 2 or "fluid, smoke and fire" not in str(fl.get("output")):
    problems.append(f"a fluid simulation was not refused: {fl.get('exit_code')} {str(fl.get('output'))[-300:]}")

# ARO Voice: speech in three languages, each watermarked and checked; the check itself on a marked and an unmarked
# file; and a voice-over put on the video rendered above.
for voice, text in (("af_heart", "Welcome to ARO. This voice was made on a CPU, with no internet, and it carries a watermark."),
                    ("ff_siwis", "Bonjour! Cette voix a été créée par ARO."), ("zf_xiaoxiao", "你好，这是 ARO 的声音。")):
    started = time.time()
    r = handler.run_job({"mode": "speech", "text": text, "voice": voice, "upload_url": f"https://upload.invalid/voice/{voice}",
                         "timeout_seconds": 120})
    sp = r.get("speech") or {}
    print(voice, json.dumps(sp), round(time.time() - started, 1), "s")
    if r.get("error") or r.get("exit_code") != 0 or not os.path.isfile(f"{OUT}/selftest-anim-{voice}.m4a"):
        problems.append(f"speech {voice} failed: {str(r.get('error') or r.get('output'))[-500:]}")
    elif not (sp.get("watermark") or {}).get("aro") or not 1 < float(sp.get("seconds") or 0) < 15 or r.get("setup"):
        problems.append(f"speech {voice}: {json.dumps(sp)} setup={r.get('setup')}")

handler._download = lambda url, dest, limit=0: shutil.copy(url.replace("https://download.invalid", OUT), dest)
handler._run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=4", "-c:a", "aac", f"{OUT}/tone.m4a"], OUT, 30)
for name, want in (("selftest-anim-af_heart.m4a", True), ("tone.m4a", False)):
    r = handler.run_job({"mode": "detect_voice", "source_url": f"https://download.invalid/{name}", "timeout_seconds": 60})
    print("detect", name, json.dumps(r.get("watermark")), r.get("error") or "")
    if (r.get("watermark") or {}).get("aro") is not want:
        problems.append(f"detect_voice on {name}: expected {want}, got {r.get('watermark') or r.get('error')}")

project = "/tmp/vo-test"
os.makedirs(project, exist_ok=True)
shutil.copy(f"{OUT}/selftest.mp4", f"{project}/out.mp4")
shutil.chown(project, handler.USER, handler.USER)
before = handler._probe(f"{project}/out.mp4")["seconds"]
vo = handler._add_voiceover({"voiceover": {"text": "Eight seconds of motion design, now with a voice.", "voice": "bm_george"}},
                            project, "out.mp4", time.time() + 120)
check = handler.detect_watermark(handler._read_audio(f"{project}/out.mp4", handler.WM_RATE), handler.WM_RATE)
print("voice-over", json.dumps(vo), json.dumps(check))
if vo.get("error") or not check["aro"] or abs(handler._probe(f"{project}/out.mp4")["seconds"] - before) > 0.15:
    problems.append(f"voice-over: {json.dumps(vo)} {json.dumps(check)}")
else:
    shutil.copy(f"{project}/out.mp4", f"{OUT}/selftest-voiceover.mp4")

# The old-tape look on the video with its whole sound mix: 1920x1080 stays, it takes well under a minute, and the voice's mark
# is still found in the sound as an old tape gives it back.
shutil.copy(f"{OUT}/selftest-anim-sound.mp4", f"{project}/out.mp4")
compression, tape = handler._finish_look({"tape": "tape_worn"}, project, 30, "animation", time.time() + 200, None)
facts = handler._probe(f"{project}/out.mp4")
check = handler.detect_watermark(handler._read_audio(f"{project}/out.mp4", handler.WM_RATE), handler.WM_RATE)
print("tape", json.dumps(tape), json.dumps(facts), json.dumps(check))
if tape.get("look") != "tape_worn" or facts["width"] != 1920 or not check["aro"]:
    problems.append(f"the old-tape look: {json.dumps(tape)} {json.dumps(facts)} {json.dumps(check)}")
else:
    shutil.copy(f"{project}/out.mp4", f"{OUT}/selftest-tape.mp4")

# ARO Clips: the video above with the English voice as its sound is scanned (Whisper must hear the words, with times,
# and the models must already be in the image) and cut into a 1080x1920 captioned short at -14 LUFS. FFmpeg reads the
# file from disk here instead of a signed link.
clip_src = f"{OUT}/clips-src.mp4"
handler._run(["ffmpeg", "-v", "error", "-y", "-i", f"{OUT}/selftest.mp4", "-i", f"{OUT}/selftest-anim-af_heart.m4a", "-map", "0:v",
              "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-shortest", clip_src], OUT, 60)
handler.FFMPEG_NET = ["-protocol_whitelist", "file,https,tls,tcp,crypto"]
handler._https = lambda u: isinstance(u, str) and (u.startswith("https://") or u.startswith("/"))
started = time.time()
r = handler.run_job({"mode": "clips_scan", "source_url": clip_src, "start": 0, "seconds": 60, "timeout_seconds": 300})
scan = r.get("scan") or {}
heard = " ".join(w[0] for w in scan.get("words") or []).lower()
print("clips_scan", round(time.time() - started, 1), "s", scan.get("language"), heard[:200], len(scan.get("faces") or []), r.get("error") or "")
if r.get("error") or r.get("exit_code") != 0 or r.get("setup") or scan.get("language") != "en" or "welcome" not in heard \
        or not all(w[1] <= w[2] for w in scan.get("words") or []):
    problems.append(f"clips_scan: {str(r.get('error') or r.get('output'))[-500:]} setup={r.get('setup')} heard={heard[:120]}")
else:
    r = handler.run_job({"mode": "clips_cut", "source_url": clip_src, "start": 0, "end": min(8, scan["end"]), "cuts": scan["cuts"],
                         "faces": scan["faces"], "words": scan["words"], "language": "en", "timeout_seconds": 300,
                         "upload_url": "https://upload.invalid/clips/short", "poster_upload_url": "https://upload.invalid/clips/poster"})
    c = r.get("clip") or {}
    print("clips_cut", json.dumps({k: v for k, v in c.items() if k != "shots"}), r.get("error") or "")
    if r.get("exit_code") != 0 or (c.get("width"), c.get("height")) != (1080, 1920) or not c.get("captions") \
            or abs(float((c.get("sound") or {}).get("lufs") or 0) + 14) > 1:
        problems.append(f"clips_cut: {str(r.get('error') or r.get('output'))[-500:]}")

sys.exit("SELF-TEST FAILED: " + "; ".join(problems) if problems else 0)
