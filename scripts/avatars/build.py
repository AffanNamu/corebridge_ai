#!/usr/bin/env python3
"""Makes an avatar pack (docs/LIVE_CONVERSATIONS.md) from a portrait of an AI-made person.

A pack is one picture (the portrait, with the inside of the mouth below it) and one JSON file: a mesh over the picture
and, for every movement ("jaw", "blinkL", "yaw", ...), how far each point of the mesh moves when it is done fully.
The app and the website draw  points = rest + sum(amount * movement)  on the phone's own graphics chip: no video is made.

  python3 build.py people.json <folder with pictures and models> <output folder> [<output folder> ...]

Only for portraits of people who do not exist, with a licence that allows it (README.md).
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
CELL = 192            # height of the strip below it, with the inside of the mouth
UNIT = 0.1            # movements are stored as whole tenths of a pixel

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


def mouth_inside(photo, L, width):
    """Teeth and tongue from a laughing picture of the same person, for a mouth `width` pixels wide."""
    left, right = L[78][:2], L[308][:2]
    s = width / np.linalg.norm(right - left)
    a = np.arctan2(*(right - left)[::-1])
    c, n = np.cos(-a) * s, np.sin(-a) * s
    mid = (left + right) / 2
    H = CELL
    W = CELL * 2
    M = np.array([[c, -n, 0], [n, c, 0]], float)
    top = M[:, :2] @ L[13][:2]
    M[:, 2] = [W / 2 - (M[:, :2] @ mid)[0], 40 - top[1]]
    im = cv2.warpAffine(photo, M, (W, H), flags=cv2.INTER_AREA if s < 1 else cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    ring = np.array([L[i][:2] for i in LIP_TOP + LIP_LOW[-2:0:-1]])
    ring = (M[:, :2] @ ring.T).T + M[:, 2]
    mask = np.zeros((H, W), np.uint8)
    cv2.fillPoly(mask, [np.round(ring).astype(np.int32)], 255)
    mask = cv2.erode(mask, np.ones((3, 3), np.uint8), iterations=1)
    # Coloured light in the photo must not colour the teeth.
    lab = cv2.cvtColor(im, cv2.COLOR_BGR2LAB).astype(np.float32)
    lit = (mask > 0) & (lab[..., 0] > 150)
    if lit.sum() > 50:
        much = np.clip(lab[..., 0] / np.median(lab[..., 0][lit]), 0, 1) ** 1.5   # dark parts have little colour to correct
        for ch, want in ((1, 130), (2, 141)):
            lab[..., ch] += (want - np.median(lab[..., ch][lit])) * much
        teeth = smooth(120, 170, lab[..., 0])
        for ch, want in ((1, 130), (2, 141)):                                    # an even, natural tooth colour
            lab[..., ch] = lab[..., ch] * (1 - 0.7 * teeth) + want * 0.7 * teeth
        dim = (1 - teeth) * 0.6
        lab[..., 1] = lab[..., 1] * (1 - dim) + 142 * dim
        lab[..., 2] = lab[..., 2] * (1 - dim) + 134 * dim
    im = cv2.cvtColor(np.clip(lab, 0, 255).astype(np.uint8), cv2.COLOR_LAB2BGR)
    dark = np.full_like(im, (18, 14, 34))
    soft = cv2.GaussianBlur(mask, (0, 0), 1.6).astype(np.float32)[..., None] / 255
    return (im * soft + dark * (1 - soft)).astype(np.uint8), ring


def build(finder, rest, laugh):
    im = cv2.resize(rest, (SIZE, SIZE), interpolation=cv2.INTER_AREA) if rest.shape[0] != SIZE else rest.copy()
    L = finder.points(im)
    head, person = finder.head(im)
    P3 = L.copy()
    face_w = np.linalg.norm(L[454][:2] - L[234][:2])
    face_h = np.linalg.norm(L[152][:2] - L[10][:2])
    mouth_w = np.linalg.norm(L[308][:2] - L[78][:2])
    mx, my = (L[78][:2] + L[308][:2]) / 2
    chin = L[152][1]

    # Lids: the finder puts them a little inside the lashes; the lashes must move with the lid.
    for e in EYES.values():
        for i in e['up'][1:-1]:
            P3[i, 1] -= 0.012 * face_h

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

    # --- movements ------------------------------------------------------------------------------------------------
    lower = np.zeros(n, bool)   # below the mouth's opening
    seam_x = np.array([P3[i][0] for i in LIP_TOP])
    seam_y = np.array([P3[i][1] for i in LIP_TOP])
    line = np.interp(X, seam_x, seam_y)
    lower = Y > line + 0.01
    low_ids = set(LIP_LOW[1:-1])
    top_ids = set(LIP_TOP[1:-1])
    lip_low = set(LIP_LOW)
    for i in range(n):
        k = kind[i]
        if i in low_ids:
            lower[i] = True
        elif i in top_ids:
            lower[i] = False
        elif isinstance(k, tuple) and k[1] in lip_low and k[2] in lip_low and (k[1] in low_ids or k[2] in low_ids):
            lower[i] = True
        elif isinstance(k, tuple) and k[1] in set(LIP_TOP) and k[2] in set(LIP_TOP):
            lower[i] = False
    half = mouth_w / 2
    dx = X - mx
    ax = np.abs(dx)
    below = np.clip((Y - my) / (chin - my), 0, None)
    zero = lambda: np.zeros((n, 2))
    moves = {}

    def bump(cx, cy, rx, ry):
        return np.exp(-(((X - cx) / rx) ** 2 + ((Y - cy) / ry) ** 2))

    # Jaw: the lower lip and the chin go down, the corners follow a little and come in, the upper lip lifts slightly.
    reach = half * (1.05 + 1.5 * np.clip(below, 0, 1.2))
    jaw = (1 - smooth(0.30, 1.04, ax / reach)) * lower * (1 - smooth(1.02, 1.75, below))
    open_by = 0.115 * face_h
    m = zero()
    m[:, 1] += jaw * open_by * (1 - 0.18 * smooth(0.5, 1.0, below))
    corner = bump(mx - half, my, half * 0.55, half * 0.6) + bump(mx + half, my, half * 0.55, half * 0.6)
    m[:, 1] += corner * open_by * 0.16 * (1 - jaw)
    m[:, 0] -= np.sign(dx) * corner * half * 0.10
    m[:, 1] -= bump(mx, my - half * 0.12, half * 0.75, half * 0.45) * ~lower * open_by * 0.11
    moves['jaw'] = m
    lips = np.exp(-((np.maximum(0, ax - half * 0.6) / (half * 0.65)) ** 2 + ((Y - my) / (half * 0.62)) ** 2))
    # Wide ("ee"): corners out and lips thinner.  Round ("oo"): corners in, lips fuller.
    m = zero()
    m[:, 0] += dx * lips * 0.17
    m[:, 1] -= (Y - my) * lips * 0.10
    moves['wide'] = m
    m = zero()
    m[:, 0] -= dx * lips * 0.34
    m[:, 1] += (Y - my) * lips * 0.20
    m[:, 1] += lips * lower * open_by * 0.10 * (1 - smooth(0.0, 0.8, ax / half))
    m[:, 1] -= lips * ~lower * open_by * 0.05 * (1 - smooth(0.0, 0.8, ax / half))
    moves['round'] = m
    # Press ("m", "b", "p"): the lips roll in.
    m = zero()
    m[:, 1] -= (Y - line) * lips * 0.20
    moves['press'] = m
    # Lower lip to the teeth ("f", "v").
    m = zero()
    m[:, 1] -= bump(mx, my + half * 0.25, half * 0.7, half * 0.4) * lower * half * 0.10 * smooth(0, half * 0.2, Y - line)
    moves['bite'] = m
    # Smile: corners up and out, cheeks up, lower lids up a little.
    m = zero()
    m[:, 0] += np.sign(dx) * corner * half * 0.15
    m[:, 1] -= corner * half * 0.19
    for s in (-1, 1):
        cheek = bump(mx + s * half * 1.35, my - half * 1.05, half * 0.8, half * 0.75)
        m[:, 1] -= cheek * half * 0.10
    m[:, 1] += bump(mx, my, half * 0.5, half * 0.5) * half * 0.03
    moves['smile'] = m
    # Brows.
    up, frown = zero(), zero()
    for k, e in EYES.items():
        b = P3[e['brow']][:, :2]
        cx, cy = b.mean(0)
        g = bump(cx, cy - 0.01 * face_h, 0.17 * face_w, 0.06 * face_h) * (1 - smooth(cy, P3[e['up'][4]][1], Y))
        up[:, 1] -= g * 0.030 * face_h
        inner_end = P3[e['brow'][4]]
        g2 = bump(inner_end[0], inner_end[1], 0.09 * face_w, 0.05 * face_h) * (1 - smooth(cy, P3[e['up'][4]][1], Y))
        frown[:, 1] += g2 * 0.014 * face_h
        frown[:, 0] += g2 * np.sign(mx - inner_end[0]) * 0.012 * face_w
    moves['brow'] = up
    moves['frown'] = frown
    # Blinks: the upper lid comes down to the lower lid, which rises a little; the skin above follows.
    gx, gy = zero(), zero()
    for k, e in EYES.items():
        U = P3[e['up']][:, :2]
        W = P3[e['low']][:, :2]
        o = np.argsort(U[:, 0])
        U, W = U[o], W[np.argsort(W[:, 0])]
        lo, hi = U[0, 0], U[-1, 0]
        top = np.interp(X, U[:, 0], U[:, 1])
        bot = np.interp(X, W[:, 0], W[:, 1])
        gap = np.where((X >= lo) & (X <= hi), np.maximum(bot - top, 0), 0)
        tall = (W[:, 1] - np.interp(W[:, 0], U[:, 0], U[:, 1])).max()
        shut = top + gap * 0.86
        m = zero()
        inside = (X >= lo) & (X <= hi) & (Y >= top - 0.6) & (Y <= bot + 0.6)
        tv = np.where(gap > 0.5, np.clip((Y - top) / np.maximum(gap, 1), 0, 1), 0)
        # Inside the eye everything ends up on the closed line; the last sliver is where the lashes meet.
        m[:, 1] += np.where(inside, shut + (tv - 0.5) * 1.6 - Y, 0)
        brow_y = P3[e['brow']][:, 1].mean()
        above = (~inside) & (Y < top) & (X >= lo) & (X <= hi)
        fall = 1 - smooth(0, 1, (top - Y) / np.maximum(top - brow_y, 8) * 1.05)
        m[:, 1] += np.where(above, gap * 0.86 * fall, 0)
        under = (~inside) & (Y > bot) & (X >= lo) & (X <= hi)
        m[:, 1] -= np.where(under, gap * 0.14 * (1 - smooth(0, tall * 1.6, Y - bot)), 0)
        moves['blink' + k] = m
        ic = P3[e['iris'][0]]
        r = np.linalg.norm(P3[e['iris'][1]][:2] - ic[:2])
        near = np.exp(-(((X - ic[0]) / (r * 1.25)) ** 2 + ((Y - ic[1]) / (r * 1.25)) ** 2))
        ringpts = [i for i in range(n) if i in eye_ring[k] or (isinstance(kind[i], tuple) and kind[i][1] in eye_ring[k] and kind[i][2] in eye_ring[k])]
        near = np.where(inside, near, 0)
        near[ringpts] = 0
        near[e['iris']] = 1
        gx[:, 0] += near * r * 0.55
        gy[:, 1] += near * r * 0.35
    moves['gazeX'] = gx
    moves['gazeY'] = gy

    # Head: a small turn, nod and tilt. The head moves; the room and the shoulders stay.
    mask = cv2.morphologyEx(np.maximum(head, cv2.fillPoly(np.zeros((SIZE, SIZE), np.uint8), [oval.astype(np.int32)], 1)), cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    n_l, lab, st, _ = cv2.connectedComponentsWithStats(mask)
    mask = (lab == lab[int(oval.mean(0)[1]), int(oval.mean(0)[0])]).astype(np.uint8)
    away = cv2.distanceTransform(1 - mask, cv2.DIST_L2, 5)
    at = lambda f: f[np.clip(Y, 0, SIZE - 1).astype(int), np.clip(X, 0, SIZE - 1).astype(int)]
    hold = 1 - smooth(0, 0.42 * face_w, at(away))
    neck = 1 - smooth(chin - 0.05 * face_h, chin + 0.42 * face_h, Y)   # long hair and neck: less towards the shoulders
    rim = smooth(0, 60, np.minimum.reduce([X, SIZE - X, Y]))
    w = hold * neck * rim
    depth = np.clip(P3[234:235, 2].mean() * 0.5 + P3[454, 2] * 0.5 - Z, -0.12 * face_w, None) + 0.10 * face_w
    a = np.deg2rad(6)                                                    # a full turn
    cx, cy = L[10][0] * 0.5 + L[152][0] * 0.5, chin + 0.10 * face_h
    m = zero(); m[:, 0] = w * depth * a * 1.6
    moves['yaw'] = m
    m = zero(); m[:, 1] = w * depth * a * 1.5
    moves['pitch'] = m
    m = zero(); r = np.deg2rad(4)
    m[:, 0] = -w * (Y - cy) * r; m[:, 1] = w * (X - cx) * r
    moves['roll'] = m
    m = zero(); m[:, 0] = w * 0.03 * face_w
    moves['sway'] = m
    body = at(cv2.GaussianBlur(person.astype(np.float32), (0, 0), 14)) * smooth(chin - 0.2 * face_h, chin + 0.5 * face_h, Y) * smooth(0, 70, SIZE - Y)
    m = zero(); m[:, 1] = -(body * 3.2 + w * 1.6)
    moves['breath'] = m

    # --- inside of the mouth ------------------------------------------------------------------------------------
    LL = finder.points(laugh)
    inside_im, ring = mouth_inside(laugh, LL, mouth_w)
    strip = np.full((CELL, SIZE, 3), (18, 14, 34), np.uint8)
    ox = SIZE // 2 - CELL
    strip[:, ox:ox + 2 * CELL] = inside_im
    # The laugh shows the teeth up to the gums; talking shows only their lower part, so the picture sits higher.
    shown = 0.34 * (ring[:, 1].max() - 40) * 0.5
    start = n
    cols, rows = 9, 7
    y0, y1 = -14.0, open_by * 1.5 + 6
    extra, uv, itris = [], [], []
    for r_ in range(rows):
        for c_ in range(cols):
            u = (c_ / (cols - 1) - 0.5) * (mouth_w * 1.06)
            v = y0 + (y1 - y0) * r_ / (rows - 1)
            extra.append((mx + u, np.interp(mx + u, seam_x, seam_y) * 0.35 + my * 0.65 + v))
            uv.append((ox + CELL + u, SIZE + 40 + shown + v))
    for r_ in range(rows - 1):
        for c_ in range(cols - 1):
            i = start + r_ * cols + c_
            itris += [[i, i + 1, i + cols], [i + 1, i + cols + 1, i + cols]]
    # In the shadow of the upper lip and towards the corners it is darker.
    yy, xx = np.mgrid[0:CELL, 0:SIZE].astype(np.float32)
    shade = (0.50 + 0.45 * smooth(0, 16, yy - (40 + shown) + 1)) * (1 - 0.65 * smooth(0.45, 1.02, np.abs(xx - (ox + CELL)) / half))
    strip = (strip * shade[..., None]).astype(np.uint8)
    m_n = len(extra)
    near_mouth = int(np.argmin(np.hypot(X - mx, Y - my + 2) + lower * 99))
    for name in moves:
        moves[name] = np.vstack([moves[name], np.zeros((m_n, 2))])
        if name in ('yaw', 'pitch', 'roll', 'sway', 'breath'):
            moves[name][start:] = moves[name][near_mouth] * (0.9 if name in ('yaw', 'pitch') else 1)
            if name == 'roll':
                e = np.array(extra)
                moves[name][start:, 0] = -(e[:, 1] - cy) * r * w[near_mouth]
                moves[name][start:, 1] = (e[:, 0] - cx) * r * w[near_mouth]
    # The tongue and the lower teeth go down with the jaw.
    ev = np.array([p[1] for p in extra]) - my
    moves['jaw'][start:, 1] = open_by * 0.40 * smooth(open_by * 0.35, open_by * 1.2, ev)
    moves['round'][start:, 0] = -(np.array([p[0] for p in extra]) - mx) * 0.18

    XY = np.vstack([V[:, :2], np.array(extra)])
    UV = np.vstack([V[:, :2], np.array(uv)])
    tris = itris + [list(map(int, t)) for t in tris]
    # Same winding everywhere.
    fixed = []
    for a_, b_, c_ in tris:
        ar = cross(UV[b_] - UV[a_], UV[c_] - UV[a_])
        fixed.append([a_, b_, c_] if ar > 0 else [a_, c_, b_])
    atlas = np.vstack([im, strip])
    pack = dict(
        version=1, size=[SIZE, SIZE], picture=[SIZE, SIZE + CELL], unit=UNIT,
        # Where the face is, for cropping to a tall or a wide screen.
        face=[round(float(v)) for v in (oval[:, 0].min(), oval[:, 1].min(), oval[:, 0].max(), oval[:, 1].max())],
        points=[int(round(v / UNIT)) for p in XY for v in p],
        texture=[int(round(v / UNIT)) for p in UV for v in p],
        triangles=[i for t in fixed for i in t],
        moves={},
    )
    for name, m in moves.items():
        i = np.where(np.abs(m).max(1) >= 0.12)[0]
        pack['moves'][name] = dict(i=i.tolist(), d=[int(round(v / UNIT)) for k in i for v in m[k]])
    return atlas, pack


def main():
    people, pics, *outs = sys.argv[1:]
    people = json.load(open(people))
    finder = Finder(pics)
    for p in people['people']:
        atlas, pack = build(finder, cv2.imread(os.path.join(pics, p['portrait'])), cv2.imread(os.path.join(pics, p['laugh'])))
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
        print(p['id'], len(pack['points']) // 2, 'points', len(pack['triangles']) // 3, 'triangles', os.path.getsize(os.path.join(outs[0], p['id'] + '.json')) // 1024, 'KB', os.path.getsize(os.path.join(outs[0], p['id'] + '.jpg')) // 1024, 'KB')
    for out in outs:
        listed = [{k: p[k] for k in ('id', 'name', 'voice', 'look')} for p in people['people']]
        json.dump(listed, open(os.path.join(out, 'people.json'), 'w'), ensure_ascii=False, indent=1)


if __name__ == '__main__':
    main()
