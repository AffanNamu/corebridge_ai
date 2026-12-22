#!/usr/bin/env python3
"""Makes an avatar pack (docs/LIVE_CONVERSATIONS.md) from pictures of an AI-made person: the portrait, and the same person
with other mouths, eyes and expressions (expressions.py).

A pack is one picture file (the portrait, and pieces of the other pictures) and one JSON file: a mesh over the portrait; for
every movement ("aa", "shut", "right", ...) how far each point goes; and layers, the pieces that are faded in over the mesh.
The app and the website draw it on the device's own graphics chip: no video is made.

  python3 build.py people.json <folder with pictures and models> <output folder> [<output folder> ...]

Only for people who do not exist, with a licence that allows it (README.md).
"""
import json
import os
import sys

import cv2
import mediapipe as mp
import numpy as np
from mediapipe.tasks import python as tasks
from mediapipe.tasks.python import vision
from scipy.spatial import Delaunay

SIZE = 768            # the portrait
WIDE = 1536           # the picture file: the portrait on the left, the pieces beside and below it
UNIT = 0.1            # movements are stored as whole tenths of a pixel
JAW, SHAPE, THIRD = (-0.75, 0.1, 0.75, 1.4, 2.1, 3, 4.25), (-1.75, 0, 1.75), 3   # the grid of mouths (expressions.py)

OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109]
LIP_TOP = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308]
LIP_LOW = [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308]
# Ring of the eye opening: upper lid from the outer to the inner corner, then the lower lid.
EYES = {
    'R': dict(up=[33, 246, 161, 160, 159, 158, 157, 173, 133], low=[33, 7, 163, 144, 145, 153, 154, 155, 133], iris=[468, 469, 470, 471, 472],
              above=[247, 30, 29, 27, 28, 56, 190], brow=[70, 63, 105, 66, 107, 46, 53, 52, 65, 55]),
    'L': dict(up=[263, 466, 388, 387, 386, 385, 384, 398, 362], low=[263, 249, 390, 373, 374, 380, 381, 382, 362], iris=[473, 474, 475, 476, 477],
              above=[467, 260, 259, 257, 258, 286, 414], brow=[300, 293, 334, 296, 336, 276, 283, 282, 295, 285]),
}


def smooth(a, b, x):
    t = np.clip((np.asarray(x, float) - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def cross(a, b):
    return a[0] * b[1] - a[1] * b[0]


class Finder:
    def __init__(self, models):
        base = lambda f: tasks.BaseOptions(model_asset_path=os.path.join(models, f))
        self.face = vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(base_options=base('face_landmarker.task')))
        self.seg = vision.ImageSegmenter.create_from_options(vision.ImageSegmenterOptions(base_options=base('seg.tflite'), output_category_mask=True))
        self.tris = []
        for line in open(os.path.join(models, 'face.obj')):
            if line.startswith('f '):
                self.tris.append([int(p.split('/')[0]) - 1 for p in line.split()[1:4]])

    def points(self, bgr):
        r = self.face.detect(mp.Image(mp.ImageFormat.SRGB, cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)))
        if not r.face_landmarks:
            raise SystemExit('no face found')
        h, w = bgr.shape[:2]
        return np.array([[p.x * w, p.y * h, p.z * w] for p in r.face_landmarks[0]])

    def head(self, bgr):
        """Hair and face as a mask, and the whole person."""
        r = self.seg.segment(mp.Image(mp.ImageFormat.SRGB, cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)))
        m = cv2.resize(r.category_mask.numpy_view().astype(np.uint8).squeeze(), (bgr.shape[1], bgr.shape[0]), interpolation=cv2.INTER_NEAREST)
        return np.isin(m, [1, 3]).astype(np.uint8), (m > 0).astype(np.uint8)


def build(finder, rest, made):
    im = cv2.resize(rest, (SIZE, SIZE), interpolation=cv2.INTER_AREA) if rest.shape[0] != SIZE else rest.copy()
    L = finder.points(im)
    head, person = finder.head(im)
    P3 = L.copy()
    face_w = np.linalg.norm(L[454][:2] - L[234][:2])
    face_h = np.linalg.norm(L[152][:2] - L[10][:2])
    mouth_w = np.linalg.norm(L[308][:2] - L[78][:2])
    mx, my = (L[78][:2] + L[308][:2]) / 2
    chin = L[152][1]

    # The lips' seam: one line, so nothing is lost or doubled when the mouth is closed.
    for t, l in zip(LIP_TOP, LIP_LOW):
        y = (P3[t, 1] + P3[l, 1]) / 2
        if abs(P3[t, 1] - P3[l, 1]) > 3:  # the finder saw an open mouth: use the darkest line between the lips
            x = int(P3[t, 0])
            a, b = int(P3[t, 1] - 3), int(P3[l, 1] + 4)
            col = cv2.GaussianBlur(im, (0, 0), 1.2)[a:b, x - 1:x + 2].astype(float).sum((1, 2))
            y = a + int(np.argmin(col))
        P3[t, 1] = P3[l, 1] = y
        P3[l, 0] = P3[t, 0]

    pts = [tuple(p) for p in P3]
    kind = ['face'] * 468 + ['iris'] * 10
    inner = set(LIP_TOP) | set(LIP_LOW)
    eye_ring = {k: set(e['up']) | set(e['low']) for k, e in EYES.items()}
    tris = [t for t in finder.tris if not set(t) <= inner and not any(set(t) <= r for r in eye_ring.values())]
    # Eyes: the ring joined to the iris.
    for k, e in EYES.items():
        ids = e['up'] + e['low'][-2:0:-1] + e['iris']
        q = np.array([P3[i][:2] for i in ids])
        ring = q[:16].astype(np.float32)
        for t in Delaunay(q).simplices:
            c = q[t].mean(0)
            if cv2.pointPolygonTest(ring, (float(c[0]), float(c[1])), False) > 0:
                tris.append([ids[i] for i in t])
    # One finer level around the mouth and the eyes: straight pieces would show there.
    fine = lambda p: (abs(p[0] - mx) < mouth_w * 1.05 and my - 0.16 * face_h < p[1] < chin + 6) or any(
        np.hypot(p[0] - P3[e['iris'][0]][0], (p[1] - P3[e['iris'][0]][1]) * 1.3) < 0.2 * face_w for e in EYES.values())
    mids = {}

    def mid(a, b):
        key = (min(a, b), max(a, b))
        if key not in mids:
            mids[key] = len(pts)
            pts.append(tuple((np.array(pts[a]) + np.array(pts[b])) / 2))
            kind.append(('mid', a, b))
        return mids[key]

    split = {(min(a, b), max(a, b)) for t in tris if fine(np.mean([pts[i][:2] for i in t], axis=0)) for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0]))}
    out = []
    for t in tris:
        cut = [(min(a, b), max(a, b)) in split for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0]))]
        n = sum(cut)
        a, b, c = t
        if n == 0:
            out.append(t)
        elif n == 3:
            ab, bc, ca = mid(a, b), mid(b, c), mid(c, a)
            out += [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]]
        else:
            while not cut[0] or (n == 2 and cut[2]):  # turn it so the cut edges come first
                a, b, c = b, c, a
                cut = cut[1:] + cut[:1]
            ab = mid(a, b)
            if n == 1:
                out += [[a, ab, c], [ab, b, c]]
            else:
                bc = mid(b, c)
                out += [[a, ab, c], [ab, b, bc], [ab, bc, c]]
    tris = out

    # Everything around the face: hair, neck, clothes, room.
    oval = np.array([P3[i][:2] for i in OVAL], np.float32)
    edge = {i for i in range(len(pts)) if kind[i] == 'face' and i in OVAL}
    edge |= {i for i in range(len(pts)) if isinstance(kind[i], tuple) and kind[i][1] in OVAL and kind[i][2] in OVAL and abs(OVAL.index(kind[i][1]) - OVAL.index(kind[i][2])) in (1, 35)}
    around = []
    for r in np.linspace(0.045, 0.62, 10):  # rings that follow the face, wider apart further out
        c = oval.mean(0)
        for k in range(36):
            p = oval[k] + (oval[k] - c) / np.linalg.norm(oval[k] - c) * r * face_w
            around.append(p)
    step = 48
    for y in range(0, SIZE + 1, step):
        for x in range(0, SIZE + 1, step):
            if -cv2.pointPolygonTest(oval, (float(x), float(y)), True) > 0.68 * face_w or x in (0, SIZE) or y in (0, SIZE):
                around.append(np.array([x, y], float))
    keep = []
    for p in around:
        if 0 <= p[0] <= SIZE and 0 <= p[1] <= SIZE and all(np.hypot(*(p - q)) > 9 for q in keep):
            keep.append(p)
    ids = sorted(edge) + list(range(len(pts), len(pts) + len(keep)))
    # Depth outside the face: it goes back quickly from the edge of the face.
    for p in keep:
        d = -cv2.pointPolygonTest(oval, (float(p[0]), float(p[1])), True)
        near = P3[OVAL[int(np.argmin(np.hypot(*(oval - p).T)))], 2]
        pts.append((p[0], p[1], near + min(d, 0.25 * face_w) * 0.5))
        kind.append('out')
    q = np.array([pts[i][:2] for i in ids])
    for t in Delaunay(q).simplices:
        c = q[t].mean(0)
        area = abs(cross(q[t[1]] - q[t[0]], q[t[2]] - q[t[0]]))
        if area > 0.5 and cv2.pointPolygonTest(oval, (float(c[0]), float(c[1])), False) < 0:
            tris.append([ids[i] for i in t])

    V = np.array(pts)
    X, Y, Z = V.T
    n = len(V)

    V = np.array(pts)
    n = len(V)
    face = [i for i in range(n) if kind[i] != 'out' and kind[i] != 'iris']
    outer = [i for i in range(n) if kind[i] == 'out']
    X, Y = V[:, 0], V[:, 1]
    back = np.linalg.inv(np.vstack([made['M'], [0, 0, 1]]))[:2]           # from the made pictures to the portrait
    k = back[0, 0]
    small = lambda p: (np.asarray(p, float) - back[:, 2]) / k             # from the portrait to the made pictures
    base = made['pictures']['rest']
    L0 = finder.points(base)[:, :2]
    grey0 = cv2.cvtColor(base, cv2.COLOR_BGR2GRAY)
    dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
    seam = {i for i in LIP_TOP + LIP_LOW}
    twin = dict(zip(LIP_TOP, LIP_LOW)) | dict(zip(LIP_LOW, LIP_TOP))
    ring = {i for e in EYES.values() for i in e['up'] + e['low']}
    is_ring = lambda i: i in ring or (isinstance(kind[i], tuple) and kind[i][1] in ring and kind[i][2] in ring)

    iris = {i for e in EYES.values() for i in e['iris']}
    in_eye = lambda i: i in iris or (isinstance(kind[i], tuple) and (kind[i][1] in iris or kind[i][2] in iris))

    def shifts(picture, closed, head=False):
        """How far every point of the mesh goes from the portrait to this picture."""
        L = finder.points(picture)[:, :2]
        m = np.zeros((n, 2))
        for i in range(468):
            m[i] = (L[i] - L0[i]) * k
        for i in seam:
            t = twin[i]
            now = (L[i] + L[t]) / 2 if closed else L[i]
            m[i] = (now - (L0[i] + L0[t]) / 2) * k
        # The eyes themselves stay in the head; only the lids close over them.
        for e in EYES.values():
            m[e['iris']] = m[e['up'] + e['low']].mean(0) if head else 0
        for i in range(478, n):
            if isinstance(kind[i], tuple) and (head or not in_eye(i)):
                m[i] = (m[kind[i][1]] + m[kind[i][2]]) / 2
        flow = dis.calc(grey0, cv2.cvtColor(picture, cv2.COLOR_BGR2GRAY), None)
        flow = np.dstack([cv2.medianBlur(cv2.GaussianBlur(flow[..., c], (0, 0), 5).astype(np.float32), 5) for c in (0, 1)])
        q = small(V[outer, :2])
        ok = (q > 3).all(1) & (q < 508).all(1)
        at = np.clip(q, 0, 511).astype(int)
        m[outer] = flow[at[:, 1], at[:, 0]] * k * ok[:, None]
        return m

    def near(cx, cy, left, right, up, down, soft=0.3):
        """1 in an ellipse, softly 0 outside it."""
        d = np.hypot((X - cx) / np.where(X < cx, left, right), (Y - cy) / np.where(Y < cy, up, down))
        return 1 - smooth(1 - soft, 1, d)

    half = mouth_w / 2
    eyes = {side: P3[e['iris'][0]][:2] for side, e in EYES.items()}
    ey = (eyes['L'][1] + eyes['R'][1]) / 2
    ex = (eyes['L'][0] + eyes['R'][0]) / 2
    nose = P3[2][1]
    whole = near(oval[:, 0].mean(), oval[:, 1].mean(), 0.56 * face_w, 0.56 * face_w, 0.56 * face_h, 0.62 * face_h, 0.25)
    mouth = near(mx, my, 0.47 * face_w, 0.47 * face_w, (my - nose) * 1.25, (chin - my) * 1.55, 0.42)
    lids = np.maximum(*[near(*c, 0.21 * face_w, 0.21 * face_w, 0.115 * face_h, 0.085 * face_h, 0.4) for c in eyes.values()])
    front = near(ex, ey - 0.12 * face_h, 0.52 * face_w, 0.52 * face_w, 0.27 * face_h, 0.17 * face_h, 0.35)
    moves, layers = {}, {}
    MOUTH = [f'm{j}{k}' for j in range(len(JAW)) for k in range(len(SHAPE))]
    reach = np.minimum(1, mouth * 1.6)[:, None]
    for name in MOUTH:
        q = finder.points(made['pictures'][name])
        # With the jaw up the lips touch, also of a person who smiles with the teeth a little visible.
        closed = name in ('m01', 'm02', 'm11', 'm12') or abs(q[14, 1] - q[13, 1]) < 1.6
        moves[name], layers[name] = shifts(made['pictures'][name], closed) * reach, mouth
    moves['third'] = (shifts(made['pictures']['third'], False) - shifts(made['pictures']['third_'], False)) * reach / (2 * THIRD)
    for name, where in (('smile', whole), ('shut', lids), ('brow', front), ('frown', front)):
        m = shifts(made['pictures'][name], True)
        moves[name], layers[name] = m * np.minimum(1, where * 1.6)[:, None], where
    rim = smooth(0, 60, np.minimum.reduce([X, SIZE - X, Y]))
    for name in ('right', 'left', 'up', 'down'):
        moves[name] = shifts(made['pictures'][name], True, True) * (rim * (1 - smooth(chin + 0.25 * face_h, chin + 0.75 * face_h, Y)))[:, None]
    # Looking around: the iris goes, the rim of the eye stays.
    gx, gy = np.zeros((n, 2)), np.zeros((n, 2))
    for e in EYES.values():
        r = np.linalg.norm(P3[e['iris'][1]][:2] - P3[e['iris'][0]][:2])
        gx[e['iris'], 0] = r * 0.55
        gy[e['iris'], 1] = r * 0.35
    moves['gazeX'], moves['gazeY'] = gx, gy

    # Leaning and breathing. The head moves; the room stays.
    mask = cv2.morphologyEx(np.maximum(head, cv2.fillPoly(np.zeros((SIZE, SIZE), np.uint8), [oval.astype(np.int32)], 1)), cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    lab = cv2.connectedComponents(mask)[1]
    mask = (lab == lab[int(oval.mean(0)[1]), int(oval.mean(0)[0])]).astype(np.uint8)
    away = cv2.distanceTransform(1 - mask, cv2.DIST_L2, 5)
    at = lambda f: f[np.clip(Y, 0, SIZE - 1).astype(int), np.clip(X, 0, SIZE - 1).astype(int)]
    w = (1 - smooth(0, 0.42 * face_w, at(away))) * (1 - smooth(chin - 0.05 * face_h, chin + 0.42 * face_h, Y)) * rim
    cx, cy = (L[10][0] + L[152][0]) / 2, chin + 0.10 * face_h
    r = np.deg2rad(4)
    moves['roll'] = np.stack([-w * (Y - cy) * r, w * (X - cx) * r], 1)
    moves['sway'] = np.stack([w * 0.03 * face_w, 0 * w], 1)
    body = at(cv2.GaussianBlur(person.astype(np.float32), (0, 0), 14)) * smooth(chin - 0.2 * face_h, chin + 0.5 * face_h, Y) * smooth(0, 70, SIZE - Y)
    moves['breath'] = np.stack([0 * w, -(body * 3.2 + w * 1.6)], 1)

    # --- order of drawing: eyes and the inside of the mouth first, then the skin over them ----------------------------
    copies, points = {}, [tuple(p) for p in V[:, :2]]

    def copy(i, by=(0, 0), leave=()):
        key = (i, by)
        if key not in copies:
            copies[key] = len(points)
            points.append((V[i][0] + by[0], V[i][1] + by[1]))
            for name in moves:
                moves[name] = np.vstack([moves[name], [[0, 0]] if name in leave else moves[name][i:i + 1]])
        return copies[key]

    balls, skin = [], []
    for t in tris:
        c = V[t][:, :2].mean(0)
        inside = any(cv2.pointPolygonTest(np.array([P3[i][:2] for i in e['up'] + e['low'][-2:0:-1]], np.float32), (float(c[0]), float(c[1])), False) > 0 for e in EYES.values())
        if not inside:
            skin.append(list(map(int, t)))
            continue
        out_ = []
        for i in t:
            if i in iris:
                out_.append(int(i))
            else:
                mid_ = min(eyes.values(), key=lambda q: np.hypot(*(q - V[i][:2])))
                d = V[i][:2] - mid_
                d = d / max(np.hypot(*d), 1) * 1.2                          # a little under the lids
                out_.append(copy(int(i), (float(round(d[0], 2)), float(round(d[1], 2))), ('shut',)))
        balls.append(out_)
    tops = [copy(i, (0.0, -1.5 if 0 < j < 10 else 0.0)) for j, i in enumerate(LIP_TOP)]
    lows = [copy(i, (0.0, 1.5 if 0 < j < 10 else 0.01)) for j, i in enumerate(LIP_LOW)]
    hole = [t for j in range(10) for t in ([tops[j], tops[j + 1], lows[j]], [tops[j + 1], lows[j + 1], lows[j]])]
    R = np.array(points)

    # --- the pieces of the other pictures ---------------------------------------------------------------------------
    # The made pictures are a little softer than the portrait: its fine detail is added, moved along with the skin.
    fine_ = im.astype(np.float32) - cv2.warpAffine(base, back, (SIZE, SIZE), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE).astype(np.float32)
    # Not at the lips, lids and brows: there the two pictures differ in more than detail.
    lines = np.zeros((SIZE, SIZE), np.uint8)
    for ids_ in (LIP_TOP, EYES['R']['up'], EYES['R']['low'], EYES['L']['up'], EYES['L']['low'], EYES['R']['brow'][:5], EYES['L']['brow'][:5]):
        cv2.polylines(lines, [np.round(P3[ids_][:, :2]).astype(np.int32)], False, 255, int(0.055 * face_h))
    fine_ = np.clip(fine_, -14, 14) * (1 - cv2.GaussianBlur(lines, (0, 0), 4).astype(np.float32)[..., None] / 255)
    tall = 0

    def moved(name):
        """The portrait's detail where this movement puts it."""
        to = R[:n] + moves[name][:n]
        mapx, mapy = np.full((SIZE, SIZE), -9, np.float32), np.full((SIZE, SIZE), -9, np.float32)
        for t in skin:
            if np.abs(moves[name][t]).max() < 0.05 and layers[name][t].max() == 0:
                continue
            q = to[t]
            lo, hi = np.floor(q.min(0)).astype(int), np.ceil(q.max(0)).astype(int) + 1
            lo, hi = np.maximum(lo, 0), np.minimum(hi, SIZE)
            if (hi <= lo).any() or abs(cross(q[1] - q[0], q[2] - q[0])) < 0.3:
                continue
            A = cv2.getAffineTransform(q.astype(np.float32), R[t].astype(np.float32))
            yy, xx = np.mgrid[lo[1]:hi[1], lo[0]:hi[0]]
            area = np.zeros(yy.shape, np.uint8)
            cv2.fillConvexPoly(area, np.round((q - lo) * 16).astype(np.int32), 1, shift=4)
            area = area > 0
            mapx[lo[1]:hi[1], lo[0]:hi[0]][area] = (A[0, 0] * xx + A[0, 1] * yy + A[0, 2])[area]
            mapy[lo[1]:hi[1], lo[0]:hi[0]][area] = (A[1, 0] * xx + A[1, 1] * yy + A[1, 2])[area]
        return cv2.remap(fine_, mapx, mapy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0)

    atlas = np.zeros((SIZE * 4, WIDE, 3), np.uint8)
    atlas[:SIZE, :SIZE] = im
    pen = dict(x=SIZE, y=0, row=0, left=SIZE)
    pack_layers = []
    for name, where in layers.items():
        t_ = [t for t in skin if where[t].max() > 0]
        ids = sorted({i for t in t_ for i in t})
        to = R + moves[name]
        used = np.vstack([to[ids], to[tops + lows]]) if name in MOUTH else to[ids]
        x0, y0 = np.floor(used.min(0)).astype(int) - 3
        x1, y1 = np.ceil(used.max(0)).astype(int) + 4
        x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, SIZE), min(y1, SIZE)
        whole_pic = cv2.warpAffine(made['pictures'][name], back, (SIZE, SIZE), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE).astype(np.float32)
        piece = np.clip(whole_pic + moved(name), 0, 255).astype(np.uint8)[y0:y1, x0:x1]
        scale = min(1, 254 / piece.shape[1]) if name in MOUTH else 1
        if scale < 1:
            piece = cv2.resize(piece, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        h, w_ = piece.shape[:2]
        if pen['x'] + w_ > WIDE:
            pen['y'] += pen['row'] + 2; pen['row'] = 0
            pen['left'] = SIZE if pen['y'] + h <= SIZE else 0
            if pen['left'] == 0 and pen['y'] < SIZE:
                pen['y'] = SIZE + 2
            pen['x'] = pen['left']
        atlas[pen['y']:pen['y'] + h, pen['x']:pen['x'] + w_] = piece
        uv = lambda q: (np.asarray(q) - [x0, y0]) * scale + [pen['x'], pen['y']]
        local = {i: j for j, i in enumerate(ids)}
        entry = dict(name=name, v=ids, uv=uv(to[ids]), a=where[ids], t=[[local[i] for i in t] for t in t_])
        if name in MOUTH:
            gap = np.array([to[LIP_LOW[j]][1] - to[LIP_TOP[j]][1] for j in range(11)]).max()
            entry['open'] = round(float(gap), 1)
            entry['from'] = [round(float(v), 4) for v in (pen['x'] - x0 * scale, pen['y'] - y0 * scale, scale)]
        pack_layers.append(entry)
        pen['x'] += w_ + 2
        pen['row'] = max(pen['row'], h)
        tall = max(tall, pen['y'] + h)
    atlas = atlas[:int(np.ceil(max(tall, SIZE) / 8) * 8)]

    def turned(list_, uv):
        """The same winding everywhere."""
        return [i for a_, b_, c_ in list_ for i in ([a_, b_, c_] if cross(uv[b_] - uv[a_], uv[c_] - uv[a_]) > 0 else [a_, c_, b_])]

    whole_ = lambda list_: [int(round(v / UNIT)) for p in list_ for v in p]
    # All mouths cover the same points: they are written once.
    first = next(e for e in pack_layers if e['name'] in MOUTH)
    cover = lambda e: dict(v=e['v'], a=[int(round(v * 255)) for v in e['a']], t=turned(e['t'], e['uv']))
    assert all(e['v'] == first['v'] for e in pack_layers if e['name'] in MOUTH)
    pack = dict(
        version=3, size=[SIZE, SIZE], picture=[WIDE, atlas.shape[0]], unit=UNIT,
        # Where the face is, for cropping to a tall or a wide screen.
        face=[round(float(v)) for v in (oval[:, 0].min(), oval[:, 1].min(), oval[:, 0].max(), oval[:, 1].max())],
        points=whole_(R), triangles=turned(balls, R) + turned(skin, R),
        hole=dict(v=tops + lows, t=[i for t in hole for i in ([tops + lows].copy()[0].index(j) for j in t)]),
        # The mouths are a grid: how far the jaw is down, and the lips from wide to round.
        mouth=dict(jaw=JAW, shape=SHAPE, **cover(first)),
        # Where a mouth's points are in the picture file follows from its movement: from = left, top, scale.
        layers=[dict(name=e['name'], open=e['open'], **{'from': e['from']}) if e['name'] in MOUTH else dict(name=e['name'], uv=whole_(e['uv']), **cover(e)) for e in pack_layers],
        moves={},
    )
    for name, m in moves.items():
        i = np.where(np.abs(m).max(1) >= 0.25)[0]
        pack['moves'][name] = dict(i=i.tolist(), d=[int(round(v / UNIT)) for j in i for v in m[j]])
    return atlas, pack


def lip_shade(portrait, points, hole):
    """The colour of the line between nearly closed lips, at each point of the hole: a deeper, plum shade of the lips right there."""
    lips, half = [], len(hole['v']) // 2
    for k, i in enumerate(hole['v']):
        x, y = points[i * 2] * UNIT, points[i * 2 + 1] * UNIT
        x = np.clip(x, *(points[hole['v'][j] * 2] * UNIT for j in (1, half - 2)))    # at the corners: the lip beside them, not the shadow
        ys = np.arange(4, 11) * (-1 if k < half else 1) + int(round(y))
        lips.append(np.median(portrait[ys[:, None], int(round(x)) + np.arange(-6, 7)[None]].reshape(-1, 3), 0))
    lips = (np.array(lips[:half]) + np.array(lips[half:])) / 2
    shade = np.round(lips[:, ::-1] * (0.78, 0.56, 0.70)).astype(int).tolist()
    return [v for _ in range(2) for colour in shade for v in colour]


def without_dark_edges(im, n=28):
    """One portrait has a black frame with round corners; the picture just inside it takes its place."""
    if np.mean(im[0]) > 0.6 * np.mean(im[n]):
        return im
    return cv2.copyMakeBorder(im[n:-n, n:-n], n, n, n, n, cv2.BORDER_REFLECT)


def main():
    people, pics, *outs = sys.argv[1:]
    people = json.load(open(people))
    finder = Finder(pics)
    for p in people['people']:
        made = os.path.join(pics, 'made', p['id'])
        about = json.load(open(os.path.join(made, 'about.json')))
        about['pictures'] = {f[:-4]: cv2.imread(os.path.join(made, f)) for f in os.listdir(made) if f.endswith('.png')}
        atlas, pack = build(finder, without_dark_edges(cv2.imread(os.path.join(pics, p['portrait']))), about)
        pack['hole']['c'] = lip_shade(atlas, pack['points'], pack['hole'])
        for out in outs:
            os.makedirs(out, exist_ok=True)
            cv2.imwrite(os.path.join(out, p['id'] + '.jpg'), atlas, [cv2.IMWRITE_JPEG_QUALITY, 88, cv2.IMWRITE_JPEG_OPTIMIZE, 1])
            json.dump(pack, open(os.path.join(out, p['id'] + '.json'), 'w'), separators=(',', ':'))
            # A small still picture for lists.
            face = pack['face']
            half = int((face[3] - face[1]) * 0.86)
            cx, cy = (face[0] + face[2]) // 2, (face[1] + face[3]) // 2
            half = min(half, cx, cy, SIZE - cx, SIZE - cy)
            still = cv2.resize(atlas[cy - half:cy + half, cx - half:cx + half], (192, 192), interpolation=cv2.INTER_AREA)
            cv2.imwrite(os.path.join(out, p['id'] + '_small.jpg'), still, [cv2.IMWRITE_JPEG_QUALITY, 84])
        print(p['id'], len(pack['points']) // 2, 'points', len(pack['triangles']) // 3, 'triangles', pack['picture'], {l['name']: l['open'] for l in pack['layers'] if 'open' in l}, os.path.getsize(os.path.join(outs[0], p['id'] + '.json')) // 1024, 'KB', os.path.getsize(os.path.join(outs[0], p['id'] + '.jpg')) // 1024, 'KB')
    for out in outs:
        listed = [{k: p[k] for k in ('id', 'name', 'voice', 'look')} for p in people['people']]
        json.dump(listed, open(os.path.join(out, 'people.json'), 'w'), ensure_ascii=False, indent=1)


if __name__ == '__main__':
    main()
