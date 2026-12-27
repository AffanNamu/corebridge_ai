"""ARO's photo studio for chips: Blender takes the finished layout (the shapes that would be made) and photographs it.
Started by chip_runner.py: blender -b --python chip_studio.py -- job.json      (docs/CHIP_LAYOUT.md)

chip.json holds the size, the cells and every shape of a small window; <layer>.pgm how much of each point a layer covers.
Lengths in micrometres. Colours are for telling the layers apart: real metal is grey. The pictures prove nothing."""
import json
import math
import sys
import time

import bpy
import numpy as np
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

# Bottom and thickness of each layer in micrometres (SKY130, from the maker's file for Magic).
STACK = {"diff": (-.10, .12), "tap": (-.10, .12), "poly": (.02, .18), "licon": (.10, .53), "li1": (.63, .10), "mcon": (.73, .34), "met1": (1.07, .36), "via": (1.43, .27),
         "met2": (1.70, .36), "via2": (2.06, .42), "met3": (2.48, .845), "via3": (3.32, .39), "met4": (3.71, .845), "via4": (4.56, .505), "met5": (5.06, 1.26)}
COLOR = {"diff": (.05, .30, .22), "tap": (.10, .10, .30), "poly": (.75, .10, .28), "li1": (.34, .16, .85), "met1": (.06, .26, .95), "met2": (.02, .62, .85), "met3": (.10, .80, .50),
         "met4": (.95, .42, .10), "met5": (1.0, .66, .22)}
KIND = {"register": (.16, .55, 1.0), "arithmetic": (1.0, .56, .14), "logic": (.60, .36, 1.0), "buffer": (.10, .78, .62), "fill": (.030, .034, .046)}
scene = None


def metal(name, base, rough=.28, glow=0.):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"].inputs
    b["Base Color"].default_value, b["Metallic"].default_value, b["Roughness"].default_value = (*base, 1), 1, rough
    if glow:
        b["Emission Color"].default_value, b["Emission Strength"].default_value = (*base, 1), glow
    return m


def lamp(at, w, h, power, color, mid):
    d = bpy.data.lights.new("l", "AREA")
    d.shape, d.size, d.size_y, d.energy, d.color = "RECTANGLE", w, h, power, color
    o = bpy.data.objects.new("l", d)
    o.location = at
    o.rotation_euler = (Vector(mid) - Vector(at)).to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(o)


def camera(at, to, lens, fstop=None, focus=None):
    c = bpy.data.cameras.new("c")
    o = bpy.data.objects.new("c", c)
    o.location, c.lens, c.clip_start, c.clip_end = at, lens, .01, 1000
    o.rotation_euler = (Vector(to) - Vector(at)).to_track_quat("-Z", "Y").to_euler()
    if fstop:
        c.dof.use_dof, c.dof.aperture_fstop, c.dof.focus_distance = True, fstop, (Vector(focus or to) - Vector(at)).length
    scene.collection.objects.link(o)
    scene.camera = o


def fresh():
    global scene
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    w = bpy.data.worlds.new("w")
    w.use_nodes = True
    w.node_tree.nodes["Background"].inputs[0].default_value = (.010, .013, .022, 1)
    scene.world = w


def shoot(file, w, h, seconds, exposure=0., look="AgX - Medium High Contrast"):
    r, c = scene.render, scene.cycles
    r.engine, r.resolution_x, r.resolution_y, r.resolution_percentage = "CYCLES", w, h, 100
    c.device, c.samples, c.use_adaptive_sampling, c.adaptive_threshold = "CPU", 512, True, .02
    c.time_limit, c.use_denoising, c.denoiser = seconds, True, "OPENIMAGEDENOISE"
    c.max_bounces, c.glossy_bounces, c.diffuse_bounces = 6, 4, 2
    scene.view_settings.view_transform, scene.view_settings.exposure = "AgX", exposure
    try:
        scene.view_settings.look = look
    except TypeError:
        pass
    r.filepath, r.image_settings.file_format = file, "PNG"
    bpy.ops.render.render(write_still=True)


def pgm(path):
    raw = open(path, "rb").read()
    head, data = raw.split(b"\n", 1)
    _, w, h, _ = head.split()
    return np.frombuffer(data, np.uint8).reshape(int(h), int(w)).astype(np.float32) / 255


def picture(name, a, data=False):
    h, w = a.shape[:2]
    i = bpy.data.images.new(name, w, h, float_buffer=True, is_data=data)
    if a.ndim == 2:
        a = np.repeat(a[..., None], 3, 2)
    i.pixels.foreach_set(np.concatenate([a[::-1], np.ones((h, w, 1), np.float32)], 2).astype(np.float32).ravel())
    return i


def whole(folder):
    """What one sees from above: every layer over the ones below it. Also how high, for the light to catch on."""
    color = height = None
    for i, n in enumerate(("poly", "li1", "met1", "met2", "met3", "met4", "met5")):
        a = pgm("%s/%s.pgm" % (folder, n))
        if color is None:
            color, height = np.full((*a.shape, 3), (.010, .012, .022), np.float32), np.zeros(a.shape, np.float32)
        k = (a * {"poly": .5, "li1": .5, "met1": .62, "met2": .85, "met3": .92, "met4": .96, "met5": 1}[n])[..., None]
        color = color * (1 - k) + np.array(COLOR[n], np.float32) * k
        height = np.maximum(height * (1 - .3 * a), a * (i + 1) / 7)
    return color, height


def hero(c, folder, out, w, h, seconds):
    fresh()
    W, H = c["die"]
    s = 10 / max(W, H)
    W, H = W * s, H * s
    color, height = whole(folder)
    m = bpy.data.materials.new("die")
    m.use_nodes = True
    t, L = m.node_tree, m.node_tree.links
    b = t.nodes["Principled BSDF"]
    def tex(name, a, data=False):
        x = t.nodes.new("ShaderNodeTexImage")
        x.image, x.interpolation, x.extension = picture(name, a, data), "Cubic", "EXTEND"
        return x.outputs["Color"]
    # Thin glass over metal: its colour turns with the angle, as on a real chip.
    face, turn = t.nodes.new("ShaderNodeLayerWeight"), t.nodes.new("ShaderNodeHueSaturation")
    face.inputs["Blend"].default_value = .45
    span = t.nodes.new("ShaderNodeMapRange")
    span.inputs["To Min"].default_value, span.inputs["To Max"].default_value = .47, .60
    L.new(face.outputs["Facing"], span.inputs["Value"])
    L.new(span.outputs["Result"], turn.inputs["Hue"])
    turn.inputs["Saturation"].default_value = 1.12
    L.new(tex("color", color), turn.inputs["Color"])
    L.new(turn.outputs["Color"], b.inputs["Base Color"])
    bump = t.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value, bump.inputs["Distance"].default_value = .35, .01
    L.new(tex("height", height, True), bump.inputs["Height"])
    L.new(bump.outputs["Normal"], b.inputs["Normal"])
    b.inputs["Metallic"].default_value, b.inputs["Roughness"].default_value = .92, .33
    b.inputs["Coat Weight"].default_value, b.inputs["Coat Roughness"].default_value = .7, .06
    T, E = .42, .22  # the silicon under it, and the bare edge around it
    me = bpy.data.meshes.new("die")
    me.from_pydata([(-W / 2, -H / 2, 0), (W / 2, -H / 2, 0), (W / 2, H / 2, 0), (-W / 2, H / 2, 0)], [], [(0, 1, 2, 3)])
    uv = me.uv_layers.new()
    for i, q in enumerate(((0, 0), (1, 0), (1, 1), (0, 1))):
        uv.data[i].uv = q
    me.materials.append(m)
    scene.collection.objects.link(bpy.data.objects.new("die", me))
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, -T / 2 - .004))
    body = bpy.context.object
    body.scale = (W + 2 * E, H + 2 * E, T)
    bev = body.modifiers.new("b", "BEVEL")
    bev.width, bev.segments = .02, 3
    body.data.materials.append(metal("silicon", (.20, .22, .27), .22))
    bpy.ops.mesh.primitive_plane_add(size=300, location=(0, 0, -T - .004))
    bpy.context.object.data.materials.append(metal("floor", (.012, .014, .020), .42))
    lamp((-9, 9, 9), 12, 5, 900, (.72, .84, 1), (0, 0, 0))
    lamp((12, 3, 7), 2.2, 12, 420, (1, .74, .50), (0, 0, 0))
    lamp((0, 13, 3.2), 18, 1.2, 420, (.55, .75, 1), (0, 1, 0))
    lamp((-4, -10, 12), 8, 8, 260, (1, 1, 1), (0, 0, 0))
    at = Vector((-6.4, -11.2, 7.6))
    camera(at, (0.1, .35, -.2), 52, 1.6, (-.8, -1.8, 0))
    shoot(out + "/hero.png", w, h, seconds, .35)


def prism(points, z, t):
    n = len(points)
    v = [(x, y, z) for x, y in points] + [(x, y, z + t) for x, y in points]
    tri = tessellate_polygon([[Vector((x, y, 0)) for x, y in points]])
    area = sum(points[i][0] * points[(i + 1) % n][1] - points[(i + 1) % n][0] * points[i][1] for i in range(n))
    f = []
    for a, b, c in tri:
        p, q, r = points[a], points[b], points[c]
        up = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]) > 0
        f.append((a + n, b + n, c + n) if up else (c + n, b + n, a + n))
    for i in range(n):
        j = (i + 1) % n
        f.append((i, j, j + n, i + n) if area > 0 else (j, i, i + n, j + n))
    return v, f


def near(c, folder, out, w, h, seconds):
    fresh()
    W, H = c["window"]
    k = 10 / W
    plug = metal("plug", (.55, .58, .64), .3)
    for n, polys in c["near"].items():
        z, t = STACK[n]
        verts, faces = [], []
        for p in polys:
            if len(p) < 3:
                continue
            v, f = prism([(x - W / 2, y - H / 2) for x, y in p], z, t)
            o = len(verts)
            verts += [(x * k, y * k, q * k) for x, y, q in v]
            faces += [tuple(i + o for i in x) for x in f]
        if not verts:
            continue
        me = bpy.data.meshes.new(n)
        me.from_pydata(verts, [], faces)
        me.materials.append(plug if n not in COLOR else metal(n, COLOR[n], .24 if n.startswith("met") else .36, {"diff": .25, "poly": .22, "li1": .06}.get(n, 0)))
        scene.collection.objects.link(bpy.data.objects.new(n, me))
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, -.6))
    base = bpy.context.object
    base.scale = (10, H * k, 1.2 - .1 * k * .8)
    base.data.materials.append(metal("silicon", (.05, .06, .09), .25))
    bpy.ops.mesh.primitive_plane_add(size=300, location=(0, 0, -1.2))
    bpy.context.object.data.materials.append(metal("floor", (.012, .014, .020), .42))
    lamp((-6, 8, 9), 14, 6, 1500, (.80, .89, 1), (0, 0, 0))
    lamp((10, 6, 6), 4, 10, 800, (1, .80, .58), (0, 1, 0))
    lamp((-2, -9, 11), 9, 9, 900, (1, .97, .92), (0, 0, 0))
    lamp((0, 12, 3), 16, 1, 300, (.5, .72, 1), (0, 0, 0))
    camera((-5.6, -9.2, 7.4), (.1, .0, .3), 48, 3.2, (-.4, -.9, .8))
    shoot(out + "/near.png", w, h, seconds, .3)


def plan(c, out, w):
    """Which cell does what, straight from above. Drawn, not photographed."""
    W, H = c["die"]
    k = w / W
    a = np.full((round(H * k), w, 3), (.012, .014, .020), np.float32)
    for kind, x0, y0, x1, y1 in sorted(c["cells"], key=lambda q: q[0] != "fill"):
        r0, r1, c0, c1 = round((H - y1) * k), round((H - y0) * k), round(x0 * k), round(x1 * k)
        if r1 - r0 > 4:
            r1 -= 1
        a[r0:max(r1, r0 + 1), c0:max(c1 - (c1 - c0 > 4), c0 + 1)] = KIND[kind]
    i = picture("plan", a)
    i.filepath_raw, i.file_format = out + "/plan.png", "PNG"
    i.save()


def main(job):
    t = time.time()
    c = json.load(open(job["folder"] + "/chip.json"))
    for v in job["views"]:
        if v["view"] == "plan":
            plan(c, job["out"], v["w"])
        else:
            (hero if v["view"] == "hero" else near)(c, job["folder"], job["out"], v["w"], v["h"], v["seconds"])
        print("aro", v["view"], round(time.time() - t, 1), flush=True)


main(json.load(open(sys.argv[sys.argv.index("--") + 1])))
