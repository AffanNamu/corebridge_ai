"""ARO's photo studio for circuit boards: Blender takes the finished KiCad board (its real copper, print and parts) and photographs it.
Started by pcb_runner.py: blender -b --python board_studio.py -- job.json      (docs/BOARDS.md)

The job says: glb, out, look, parts (every part with its place on the board; "model" false when the library has no shape for it, then
a plain one of the right size is built here), marks (what is printed on the chips), views [{file, view, w, h, seconds}].
Lengths in millimetres from the middle of the board, y upwards. The pictures show the design, they prove nothing."""
import json
import math
import re
import sys
import time

import bmesh
import bpy
from mathutils import Vector

START = time.time()

U = 0.1  # one millimetre in the scene
# bare board under the lacquer, lacquer over copper, print, finish of the pads
LOOKS = {
    "black": ((.003, .0035, .0045), (.040, .043, .050), (.86, .88, .92), "gold"),
    "blue": ((.0015, .010, .050), (.010, .085, .36), (.90, .94, 1), "gold"),
    "green": ((.0015, .022, .010), (.014, .20, .075), (.92, 1, .95), "gold"),
    "white": ((.60, .62, .64), (.78, .80, .82), (.015, .016, .02), "gold"),
    "purple": ((.012, .002, .034), (.11, .024, .30), (.93, .90, 1), "gold"),
    "red": ((.055, .0015, .002), (.42, .014, .018), (1, .94, .92), "gold"),
}
METAL = {"gold": (.93, .60, .24), "silver": (.82, .83, .84)}
scene = None


def material(name, base, metal=0., rough=.4, coat=0., alpha=1., glow=0.):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"].inputs
    b["Base Color"].default_value, b["Metallic"].default_value, b["Roughness"].default_value = (*base, 1), metal, rough
    b["Coat Weight"].default_value, b["Coat Roughness"].default_value, b["Alpha"].default_value = coat, .2, alpha
    if glow:
        b["Emission Color"].default_value, b["Emission Strength"].default_value = (*base, 1), glow
    return m


def finish(m):
    """The library's part colours are flat paint. Metal becomes metal, epoxy becomes epoxy, by the colour they were given."""
    if not m.use_nodes or "Principled BSDF" not in m.node_tree.nodes:
        return
    b = m.node_tree.nodes["Principled BSDF"].inputs
    r, g, bl, _ = b["Base Color"].default_value
    hi, lo = max(r, g, bl), min(r, g, bl)
    sat = 0 if hi == 0 else (hi - lo) / hi
    if hi < .06:
        base, metal, rough, coat = (.014, .014, .015), 0, .48, 0
    elif sat < .32 and hi > .3:
        base, metal, rough, coat = (.80, .81, .82), 1, .26, 0
    elif r > .5 and g > .28 and bl < g * .75 and sat > .5:
        base, metal, rough, coat = METAL["gold"], 1, .24, 0
    elif hi < .2 and sat > .4 and r == hi:  # ceramic capacitors
        base, metal, rough, coat = (.21, .115, .065), 0, .38, .3
    elif sat < .32:
        base, metal, rough, coat = (.46, .47, .49), 1, .34, 0
    else:
        base, metal, rough, coat = (r, g, bl), 0, .38, .3
    b["Base Color"].default_value = (*base, 1)
    b["Metallic"].default_value, b["Roughness"].default_value, b["Coat Weight"].default_value = metal, rough, coat


def solid(name, verts, faces, mat, bevel=0.):
    me = bpy.data.meshes.new(name)
    me.from_pydata([Vector(v) * U for v in verts], [], faces)
    b = bmesh.new()
    b.from_mesh(me)
    bmesh.ops.recalc_face_normals(b, faces=b.faces)  # outside is outside
    b.to_mesh(me)
    b.free()
    me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    scene.collection.objects.link(o)
    if bevel:
        b = o.modifiers.new("b", "BEVEL")
        b.width, b.segments, b.limit_method = bevel * U, 3, "ANGLE"
        for p in me.polygons:
            p.use_smooth = True
        o.modifiers.new("n", "WEIGHTED_NORMAL")
    return o


def box(name, cx, cy, z0, w, h, t, mat, bevel=.15):
    x0, x1, y0, y1, z1 = cx - w / 2, cx + w / 2, cy - h / 2, cy + h / 2, z0 + t
    v = [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]
    return solid(name, v, [(3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)], mat, min(bevel, w / 4, h / 4, t / 4))


def rod(name, cx, cy, z0, r, t, mat, n=48, bevel=.12):
    ring = [(cx + r * math.cos(2 * math.pi * i / n), cy + r * math.sin(2 * math.pi * i / n)) for i in range(n)]
    v = [(x, y, z0) for x, y in ring] + [(x, y, z0 + t) for x, y in ring]
    return solid(name, v, [tuple(range(n))[::-1], tuple(range(n, 2 * n))] + [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)], mat, bevel)


def socket(p, top, mats, facing):
    """A small metal connector with a mouth, like USB: a hollow sleeve that looks over the edge of the board."""
    w, h = (p["w"], p["h"]) if facing[0] == 0 else (p["h"], p["w"])
    tall = p.get("tall") or 3.2
    n, r = 10, tall / 2 if "USB_C" in p["name"] else .5

    def ring(shrink):
        a, b, q, pts = w / 2 - shrink, tall / 2 - shrink, max(.05, r - shrink), []
        for sx, sy, a0 in ((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270)):
            pts += [(sx * (a - q) + q * math.cos(math.radians(a0 + 90 * i / n)), sy * (b - q) + q * math.sin(math.radians(a0 + 90 * i / n))) for i in range(n + 1)]
        return pts

    out, ins = ring(0), ring(.3)
    k = len(out)

    def at(u, v, d):  # d from the back (0) to the mouth (h)
        d -= h / 2
        x, y = (u, d) if facing == (0, 1) else (-u, -d) if facing == (0, -1) else (d, -u) if facing == (1, 0) else (-d, u)
        return p["x"] + x, p["y"] + y, top + tall / 2 + v

    v = [at(*q, 0) for q in out] + [at(*q, h) for q in out] + [at(*q, h) for q in ins] + [at(*q, h * .25) for q in ins]
    f = [tuple(range(k))[::-1]] + [(a * k + i, a * k + (i + 1) % k, (a + 1) * k + (i + 1) % k, (a + 1) * k + i) for a in range(3) for i in range(k)] + [tuple(range(3 * k, 4 * k))]
    solid("shell", v, f, mats["steel"])
    c = at(0, 0, h * .62)
    tw, th = (w * .72, h * .7) if facing[0] == 0 else (h * .7, w * .72)
    box("tongue", c[0], c[1], c[2] - .35, tw, th, .7, mats["epoxy"], .08)


def stand_in(p, top, mats, half):
    """A plain shape of the right size for a part whose real one the library doesn't have."""
    name, w, h, x, y = p["name"], p["w"], p["h"], p["x"], p["y"]
    said = re.search(r"_[Hh](\d+(?:\.\d+)?)mm", name)
    tall = p["tall"] = float(said.group(1)) if said else p.get("tall")
    if re.match(r"(TestPoint|Fiducial|MountingHole|NetTie|Jumper|Symbol|Logo)", p["lib"]):
        return
    if "PinHeader" in name or "PinSocket" in name:
        male, pitch = "PinHeader" in name, float((re.search(r"P(\d+\.\d+)mm", name) or [0, 2.54])[1])
        body = pitch if male else 8.5 * pitch / 2.54
        for px, py in p.get("pads") or []:
            box("pin block", px, py, top, pitch * .99, pitch * .99, body, mats["epoxy"], pitch * .12)
            if male:
                box("pin", px, py, top + body, pitch * .25, pitch * .25, 6 * pitch / 2.54, mats["gold"], .1)
            else:
                box("hole", px, py, top + body, pitch * .3, pitch * .3, .02, mats["hole"], 0)
        return
    if p["lib"].startswith("Connector_USB") or "HDMI" in name:
        away = max([((1, 0), x / half[0]), ((-1, 0), -x / half[0]), ((0, 1), y / half[1]), ((0, -1), -y / half[1])], key=lambda s: s[1])[0]
        return socket(p, top, mats, away)
    if p["lib"].startswith("Inductor"):
        t = tall or max(1., min(w, h) * .45)
        box("foot", x, y, top, w * .98, h * .98, t * .12, mats["epoxy"], .05)
        box("coil", x, y, top + t * .12, w * .96, h * .96, t * .88, mats["ferrite"], min(w, h) * .11)
    elif p["lib"].startswith("Potentiometer") or "RotaryEncoder" in name:
        t, r = 6.8, min(w, h) * .28
        box("pot", x, y, top, w, h, t, mats["steel"], .25)
        rod("neck", x, y, top + t, r * 1.15, 2, mats["steel"])
        rod("shaft", x, y, top + t + 2, r, 7, mats["epoxy"])
    elif p["lib"].startswith("Capacitor_THT") and "Radial" in name or "CP_Elec" in name:
        r = min(w, h) / 2
        rod("can", x, y, top + .2, r, tall or r * 2.4, mats["steel"], bevel=.4)
    elif p["lib"].startswith("LED"):
        box("led", x, y, top, w, h, tall or max(.6, min(w, h) * .6), mats["lens"], .1)
    elif p["lib"].startswith("Crystal"):
        box("crystal", x, y, top, w, h, tall or .9, mats["steel"], .2)
    elif re.match(r"(Connector|TerminalBlock)", p["lib"]):
        box("connector", x, y, top, w, h, tall or max(3., min(w, h) * .9), mats["ivory" if "JST" in name else "epoxy"], .3)
    else:
        box("body", x, y, top + .08, w, h, tall or max(.45, min(3.4, min(w, h) * .3)), mats["epoxy"], .12)


def shiny(thing, face):
    me = thing.data
    if not me.materials or face >= len(me.polygons):
        return False
    m = me.materials[me.polygons[face].material_index]
    return bool(m and m.use_nodes and m.node_tree.nodes["Principled BSDF"].inputs["Metallic"].default_value > .5)


def lamp(at, w, h, power, color, mid, reach):
    data = bpy.data.lights.new("lamp", "AREA")
    data.shape, data.size, data.size_y, data.energy, data.color = "RECTANGLE", w * reach, h * reach, power * reach * reach, color
    o = bpy.data.objects.new("lamp", data)
    scene.collection.objects.link(o)
    o.location = mid + Vector(at) * reach
    o.rotation_euler = (mid - o.location).to_track_quat("-Z", "Y").to_euler()
    return o


def best_side(parts, half):
    """From which corner the small parts are least hidden behind the tall ones."""
    def hidden(deg):
        dx, dy = math.cos(math.radians(deg)), math.sin(math.radians(deg))
        ahead = sum(q["tall"] ** 1.3 * math.sqrt(q["w"] * q["h"]) * (q["x"] * dx + q["y"] * dy) / max(half) for q in parts if q.get("tall"))
        mouths = sum(4 * (q["x"] * dx + q["y"] * dy) / max(half) for q in parts if q["lib"].startswith("Connector_USB"))
        return ahead - mouths
    return min((-64, -116), key=hidden)  # from below, where the print is upright


def main(job):
    global scene
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    bpy.ops.import_scene.gltf(filepath=job["glb"])
    bare, over, ink, plating = LOOKS.get(job.get("look") or "black", LOOKS["black"])
    plating = METAL[job.get("finish") or plating]
    hub = bpy.data.objects.new("hub", None)
    scene.collection.objects.link(hub)
    for o in [o for o in scene.objects if o.parent is None and o is not hub]:
        o.parent = hub
    hub.scale = (1000 * U,) * 3
    bpy.context.view_layer.update()
    for m in list(bpy.data.materials):
        finish(m)
    own = {"board_pad": material("pads", plating, 1, .24), "board_via": material("vias", plating, 1, .34), "board_copper": material("copper", over, .25, .34, .5),
           "board_silkscreen": material("ink", ink, 0, .6), "board_soldermask": material("lacquer", bare, 0, .40, .35, alpha=.28), "board_PCB": material("board", bare, 0, .55)}
    body = None
    for o in [o for o in scene.objects if o.type == "MESH"]:
        kind = next((k for k in own if o.data.name.startswith(k)), None)
        if kind:
            o.data.materials.clear()
            o.data.materials.append(own[kind])
            body = o if kind == "board_PCB" else body
            if kind == "board_pad":  # two pins on one pad come as two copies in the same place
                b = bmesh.new()
                b.from_mesh(o.data)
                bmesh.ops.remove_doubles(b, verts=b.verts, dist=1e-7)
                b.to_mesh(o.data)
                b.free()
        else:
            for p in o.data.polygons:
                p.use_smooth = True
            o.modifiers.new("edges", "EDGE_SPLIT").split_angle = math.radians(32)
    corners = [body.matrix_world @ Vector(c) for c in body.bound_box]
    half = [max(c[i] for c in corners) / U for i in (0, 1)]
    top = max(c.z for c in corners) / U + .04
    mats = {"steel": material("steel", (.80, .81, .82), 1, .25), "epoxy": material("epoxy", (.014, .014, .015), 0, .48), "gold": material("goldpin", METAL["gold"], 1, .24), "hole": material("hole", (.001,) * 3, 0, .9),
            "ferrite": material("ferrite", (.055, .057, .062), .3, .5), "ivory": material("ivory", (.72, .69, .60), 0, .42, .2), "lens": material("lens", (.95, .93, .82), 0, .15, 1), "print": material("print", (.52, .54, .57), 0, .7), "etched": material("etched", (.03, .032, .036), 0, .6)}
    parts = job.get("parts") or []
    for p in parts:
        if not p.get("model") and p["w"] > 0 and p.get("side", "front") == "front":
            stand_in(p, top, mats, half)
    bpy.context.view_layer.update()
    deps = bpy.context.evaluated_depsgraph_get()
    for p in parts:  # how tall each part really is, and the flat lid the marking goes on
        found, n = {}, 13
        for i in range(n * n):
            x, y = p["x"] + p["w"] * ((i % n + .5) / n - .5), p["y"] + p["h"] * ((i // n + .5) / n - .5)
            hit, where, normal, face, thing, _ = scene.ray_cast(deps, Vector((x * U, y * U, 60 * U)), Vector((0, 0, -1)))
            if hit and where.z / U - top > .15 and normal.z > .98:
                found.setdefault(round(where.z / U - top, 1), []).append((x, y, where.z / U - top, shiny(thing, face)))
        p["tall"] = max((q[2] for v in found.values() for q in v), default=0.)
        lid = max(found.values(), key=len, default=[])
        p["lid"] = None
        if len(lid) > n * n * .3:
            xs, ys = [q[0] for q in lid], [q[1] for q in lid]
            p["lid"] = ((max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2, max(xs) - min(xs) + p["w"] / n, max(ys) - min(ys) + p["h"] / n, max(q[2] for q in lid), sum(q[3] for q in lid) * 2 > len(lid))
    marks = []
    for p in parts:
        text = (job.get("marks") or {}).get(p["ref"])
        if not text or not p["lid"] or p["w"] * p["h"] < 5 or p.get("side", "front") != "front":
            continue
        lx, ly, lw, lh, lz, metal = p["lid"]
        turn = lh > lw * 1.4
        long, short = (lh, lw) if turn else (lw, lh)
        c = bpy.data.curves.new("mark", "FONT")
        c.body, c.align_x, c.align_y, c.size = text, "CENTER", "CENTER", 1
        if job.get("font"):
            c.font = bpy.data.fonts.load(job["font"], check_existing=True)
        o = bpy.data.objects.new("mark", c)
        scene.collection.objects.link(o)
        bpy.context.view_layer.update()
        o.scale = (min(long * .66 / (o.dimensions.x or 1), short * .17 / (o.dimensions.y or 1)) * U,) * 2 + (U,)
        o.location, o.rotation_euler = (lx * U, ly * U, (top + lz + .012) * U), (0, 0, math.pi / 2 if turn else 0)
        c.materials.append(mats["etched" if metal else "print"])
        marks.append(o)
    bpy.context.view_layer.update()

    points = [o.matrix_world @ Vector(c) for o in scene.objects if o.type == "MESH" for c in o.bound_box]
    lo, hi = (Vector(f(p[i] for p in points) for i in range(3)) for f in (min, max))
    mid, reach = (lo + hi) / 2, max(hi.x - lo.x, hi.y - lo.y) / 2
    f = 80 * reach
    floor = solid("floor", [(x / U, y / U, (lo.z - .02 * reach) / U) for x, y in ((-f, -f), (f, -f), (f, f), (-f, f))], [(0, 1, 2, 3)], material("floor", (.006, .0068, .009), 0, .46))
    world = bpy.data.worlds.new("w")
    scene.world, world.use_nodes = world, True
    air = world.node_tree.nodes["Background"].inputs

    side = best_side(parts, half) if job.get("az") is None else job["az"]
    turn = math.radians(side + 90)  # the light stands with the camera

    def around(x, y, z):
        return x * math.cos(turn) - y * math.sin(turn), x * math.sin(turn) + y * math.cos(turn), z
    hero = [lamp(around(-1.2, 2.0, 2.7), 2.2, 1.2, 105, (1, .975, .95), mid, reach), lamp(around(-2.9, -.2, .9), .35, 2.6, 80, (.34, .62, 1), mid, reach),
            lamp(around(2.8, 1.2, .8), .3, 2.4, 40, (.62, .86, 1), mid, reach), lamp(around(.9, -2.4, 2.4), 2.4, .9, 42, (1, .97, .94), mid, reach)]
    plain = [lamp(v, 1.6, 1.6, 40, (1, 1, 1), mid, reach) for v in ((-2.2, 1.6, 2.6), (2.2, 1.6, 2.6), (0, -2.6, 2.4), (-2.2, 1.6, -2.6), (2.2, 1.6, -2.6), (0, -2.6, -2.4))]

    cam = bpy.data.cameras.new("cam")
    eye = bpy.data.objects.new("cam", cam)
    scene.collection.objects.link(eye)
    scene.camera, cam.clip_end = eye, 1e5
    scene.render.engine, c = "CYCLES", scene.cycles
    c.device, c.use_adaptive_sampling, c.adaptive_threshold, c.use_denoising, c.denoiser = "CPU", True, .04, True, "OPENIMAGEDENOISE"
    c.max_bounces, c.transparent_max_bounces, c.caustics_reflective, c.caustics_refractive = 6, 8, False, False
    scene.render.use_persistent_data = True
    scene.view_settings.view_transform, scene.view_settings.look = "AgX", "AgX - Medium High Contrast"
    scene.render.image_settings.file_format = "PNG"
    done, views = [], job["views"]
    said = {"views": done, "side": side, "marks": len(marks), "parts": [{k: p[k] for k in ("ref", "tall", "model")} for p in parts]}
    json.dump(said, open(job["out"] + "/studio.json", "w"))
    for i, v in enumerate(views):
        begin, w, h, what = time.time(), v["w"], v["h"], v["view"]
        # What is left of the time, shared by the pictures still to take. Preparing one and cleaning it of noise takes about a third on top.
        share = (job["seconds"] - (begin - START)) * v["share"] / sum(x["share"] for x in views[i:])
        if i and share < 6:
            break
        shot = what == "hero"
        for group, on in ((hero, shot), (plain, not shot), ([floor], shot)):
            for o in group:
                o.hide_render = not on
        air[0].default_value, air[1].default_value = ((.42, .55, .8, 1), .06) if shot else ((1, 1, 1, 1), .55)
        scene.render.film_transparent = not shot
        scene.render.image_settings.color_mode = "RGB" if shot else "RGBA"
        cam.lens, cam.dof.use_dof = 85 if shot else 200, shot
        az, el = (math.radians(v.get("az", side)), math.radians(v.get("el", 40))) if shot else (math.radians(-90), math.radians(89.9)) if what == "front" else (math.radians(90), math.radians(-89.9))
        d = Vector((math.cos(az) * math.cos(el), math.sin(az) * math.cos(el), math.sin(el)))
        turned = (-d).to_track_quat("-Z", "Y")
        inv = turned.to_matrix().transposed()
        tx = 18 / cam.lens if w >= h else 18 / cam.lens * w / h
        ty = tx * h / w
        seen = [inv @ (p - mid) for p in points]
        fill = v.get("fill", (.80, .74) if shot else (.985, .985))
        x = y = far = 0.
        for _ in range(8):  # the whole board is in the picture, and in the middle of it
            far = max(max(abs(q.x - x) / tx / fill[0] + q.z, abs(q.y - y) / ty / fill[1] + q.z) for q in seen)
            xs, ys = [(q.x - x) / (far - q.z) for q in seen], [(q.y - y) / (far - q.z) for q in seen]
            x, y = x + (max(xs) + min(xs)) / 2 * far, y + (max(ys) + min(ys)) / 2 * far
        eye.location = mid + d * far + turned @ Vector((x + v.get("right", 0) * tx * far, y + v.get("up", 0) * ty * far, 0))
        eye.rotation_euler = turned.to_euler()
        cam.dof.focus_distance, cam.dof.aperture_fstop = far * .97, 1.8
        scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = w, h, 100
        c.samples, c.time_limit = v.get("samples", 96), max(4, share * .7 - 1)
        scene.render.filepath = "%s/%s" % (job["out"], v["file"])
        bpy.ops.render.render(write_still=True)
        done.append({"file": v["file"], "seconds": round(time.time() - begin, 1)})
        json.dump(said, open(job["out"] + "/studio.json", "w"))


main(json.load(open(sys.argv[-1])))
