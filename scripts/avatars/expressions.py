#!/usr/bin/env python3
"""Makes the pictures build.py needs besides the portrait: the same AI-made person with an open mouth, closed eyes, a smile,
the head turned, and so on. It runs once per person, on a computer without a graphics card (about 6 s a picture).

The model is LivePortrait (MIT licence, Kuaishou Technology) in ONNX form. Its own face finder may not be used commercially,
so MediaPipe (Apache-2.0) finds the face here.

  python3 expressions.py people.json <folder with pictures and models>      writes <folder>/made/<id>/*.png

Only for people who do not exist (README.md). Never for a real person's picture.
"""
import json
import os
import sys

import cv2
import numpy as np
import onnx
import onnxruntime as ort

from build import Finder

SIDE = 512
# What is done to the face in every picture. jaw, pout, grin and brow are in thousandths of the model's face size. A jaw
# above 70 looks torn; the numbers here were chosen by eye on six faces.
PICTURES = {
    'rest': {}, 'aa': dict(jaw=62), 'ih': dict(jaw=26), 'eh': dict(jaw=40, grin=8), 'ee': dict(jaw=12, grin=12), 'oh': dict(jaw=45, pout=9), 'oo': dict(jaw=18, pout=16),
    'ss': dict(lip=0.2), 'mm': dict(jaw=-18, grin=6), 'ff': dict(jaw=-12, lip=0.16),
    'smile': dict(smile=0.55), 'shut': dict(eye=0.0), 'brow': dict(brow=11), 'frown': dict(brow=-13),
    'right': dict(yaw=10), 'left': dict(yaw=-10), 'up': dict(pitch=-8), 'down': dict(pitch=8),
}


def moved(*parts):
    """How the model's 21 key points move: (point, axis, amount)."""
    d = np.zeros((21, 3))
    for point, axis, amount in parts:
        d[point, axis] += amount
    return d


def jaw(a):
    a /= 1000
    return moved((19, 1, a), (19, 2, a * 0.1), (17, 1, -a * 0.1))


def pout(a):
    a /= 1000
    return moved((14, 1, a), (3, 1, -a * 0.5), (7, 1, -a * 0.5), (17, 2, -a * 0.5))


def grin(a):
    a /= 1000
    return moved((20, 2, -a), (20, 1, -a), (14, 1, -a))


def smile(s):
    return moved((20, 1, -0.01 * s), (14, 1, -0.02 * s), (17, 1, 0.0065 * s), (17, 2, 0.003 * s), (13, 1, -0.00275 * s), (16, 1, -0.00275 * s), (3, 1, -0.0035 * s), (7, 1, -0.0035 * s))


def brow(b):
    b /= 1000
    return moved((1, 1, b), (2, 1, -b)) if b > 0 else moved((1, 0, -b), (2, 0, b), (1, 1, b * 0.3), (2, 1, -b * 0.3))


def turn(pitch, yaw, roll):
    p, y, r = np.deg2rad([pitch, yaw, roll])
    c, s = np.cos, np.sin
    x = np.array([[1, 0, 0], [0, c(p), -s(p)], [0, s(p), c(p)]])
    y_ = np.array([[c(y), 0, s(y)], [0, 1, 0], [-s(y), 0, c(y)]])
    z = np.array([[c(r), -s(r), 0], [s(r), c(r), 0], [0, 0, 1]])
    return (z @ y_ @ x).T


def usual_operators(path):
    """The published file uses an operator of its own for sampling in 3D. Since version 20 ONNX has it."""
    out = path.replace('-fix.onnx', '-20.onnx')
    if not os.path.exists(out):
        m = onnx.load(path)
        for n in m.graph.node:
            if n.op_type != 'GridSample3D':
                continue
            corners = next((a.i for a in n.attribute if a.name == 'align_corners'), 0)
            n.op_type, n.domain = 'GridSample', ''
            del n.attribute[:]
            n.attribute.extend([onnx.helper.make_attribute('mode', 'linear'), onnx.helper.make_attribute('padding_mode', 'zeros'), onnx.helper.make_attribute('align_corners', corners)])
        del m.opset_import[:]
        m.opset_import.append(onnx.helper.make_opsetid('', 20))
        onnx.save(m, out)
    return out


class Portrait:
    def __init__(self, folder):
        load = lambda f: ort.InferenceSession(f, providers=['CPUExecutionProvider'])
        at = lambda f: os.path.join(folder, f + '.onnx')
        self.look, self.motion, self.stitch, self.eyes, self.lips = [load(at(f)) for f in ('appearance_feature_extractor', 'motion_extractor', 'stitching', 'stitching_eye', 'stitching_lip')]
        self.warp = load(usual_operators(at('warping_spade-fix')))

    def open(self, crop, points):
        x = cv2.resize(crop, (256, 256), interpolation=cv2.INTER_AREA)[..., ::-1].astype(np.float32).transpose(2, 0, 1)[None] / 255
        self.feature = self.look.run(None, {'img': x})[0]
        o = dict(zip([a.name for a in self.motion.get_outputs()], self.motion.run(None, {'img': x})))

        def degrees(v):
            e = np.exp(v - v.max())
            return float((e / e.sum() * np.arange(66)).sum() * 3 - 97.5)

        self.angles = [degrees(o[k][0]) for k in ('pitch', 'yaw', 'roll')]
        self.points, self.shape, self.scale = o['kp'].reshape(21, 3), o['exp'].reshape(21, 3), float(o['scale'][0, 0])
        self.shift = o['t'][0].copy()
        self.shift[2] = 0
        self.source = self.place()
        far = lambda i, j: np.linalg.norm(points[i] - points[j])
        self.lip = far(13, 14) / far(78, 308)
        self.eye = [far(159, 145) / far(33, 133), far(386, 374) / far(263, 362)]

    def place(self, delta=0, pitch=0, yaw=0):
        p, y, r = self.angles
        return self.scale * (self.points @ turn(p + pitch, y + yaw, r) + self.shape + delta) + self.shift

    @staticmethod
    def ask(net, *parts):
        return net.run(None, {net.get_inputs()[0].name: np.concatenate([np.ravel(p) for p in parts])[None].astype(np.float32)})[0].reshape(-1)

    def make(self, **what):
        delta = jaw(what.get('jaw', 0)) + pout(what.get('pout', 0)) + grin(what.get('grin', 0)) + smile(what.get('smile', 0)) + (brow(what['brow']) if 'brow' in what else 0)
        x = self.place(delta, what.get('pitch', 0), what.get('yaw', 0))
        if 'lip' in what:
            x = x + self.ask(self.lips, self.source, [self.lip, what['lip']])[:63].reshape(21, 3)
        if 'eye' in what:
            x = x + self.ask(self.eyes, self.source, self.eye, [what['eye']])[:63].reshape(21, 3)
        s = self.ask(self.stitch, self.source, x)
        x = x + s[:63].reshape(21, 3)
        x[:, :2] += s[63:65]
        feed = {i.name: self.feature if 'feature' in i.name else (x if 'driv' in i.name else self.source)[None].astype(np.float32) for i in self.warp.get_inputs()}
        out = self.warp.run(None, feed)[0][0]
        return (np.clip(out.transpose(1, 2, 0), 0, 1) * 255).round().astype(np.uint8)[..., ::-1].copy()


def crop_of(points):
    """The square around the face the model wants."""
    a, b = points.min(0), points.max(0)
    size = 1.87 * max(b - a)
    cx, cy = (a + b) / 2 - [0, 0.044 * size]
    k = SIDE / size
    return np.array([[k, 0, SIDE / 2 - cx * k], [0, k, SIDE / 2 - cy * k]])


def main():
    people, folder = json.load(open(sys.argv[1]))['people'], sys.argv[2]
    finder, model = Finder(folder), Portrait(folder)
    for p in people:
        out = os.path.join(folder, 'made', p['id'])
        os.makedirs(out, exist_ok=True)
        im = cv2.imread(os.path.join(folder, p['portrait']))
        m = crop_of(finder.points(im)[:, :2])
        crop = cv2.warpAffine(im, m, (SIDE, SIDE), flags=cv2.INTER_AREA, borderMode=cv2.BORDER_REPLICATE)
        model.open(crop, finder.points(crop)[:, :2])
        json.dump(dict(M=m.tolist()), open(os.path.join(out, 'about.json'), 'w'))
        for name, what in PICTURES.items():
            to = os.path.join(out, name + '.png')
            if not os.path.exists(to):
                cv2.imwrite(to, model.make(**what))
        print(p['id'], len(PICTURES), 'pictures')


if __name__ == '__main__':
    main()
