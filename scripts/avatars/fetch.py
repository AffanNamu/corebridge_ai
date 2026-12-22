#!/usr/bin/env python3
"""Downloads what expressions.py and build.py need into a folder: the portraits named in people.json (rows of the openly
licensed dataset named there), Google's face models (MediaPipe, Apache-2.0) and LivePortrait (MIT, Kuaishou Technology) in
ONNX form. Everything is checked against sha256.json.

  python3 fetch.py people.json <folder>          needs: pip install pyarrow
"""
import hashlib
import io
import json
import os
import shutil
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import pyarrow.parquet as pq

MODELS = {
    'face_landmarker.task': 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task',
    'seg.tflite': 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite',
    'face.obj': 'https://raw.githubusercontent.com/google-ai-edge/mediapipe/master/mediapipe/modules/face_geometry/data/canonical_face_model.obj',
}
MODELS.update({f + '.onnx': 'https://huggingface.co/warmshao/FasterLivePortrait/resolve/main/liveportrait_onnx/' + f + '.onnx' for f in (
    'appearance_feature_extractor', 'motion_extractor', 'stitching', 'stitching_eye', 'stitching_lip', 'warping_spade-fix')})
FILES = ['validation-0000%d-of-00002' % i for i in range(2)] + ['test-0000%d-of-00003' % i for i in range(3)]
SHA256 = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sha256.json')))


def ask(url, **headers):
    """Waits when the site says that there were too many questions."""
    for wait in (5, 15, 30, 60, 120, 0):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=300) as r:
                return r.read(), r.headers
        except urllib.error.HTTPError as e:
            if e.code not in (429, 500, 502, 503) or not wait:
                raise
            time.sleep(wait)


class Remote(io.RawIOBase):
    """A file on the web, read in pieces."""

    def __init__(self, url):
        self.url, self.at = url, 0
        self.size = int(ask(url, Range='bytes=0-0')[1]['Content-Range'].split('/')[1])

    readable = seekable = lambda self: True

    def tell(self):
        return self.at

    def seek(self, to, whence=0):
        self.at = to + (0, self.at, self.size)[whence]
        return self.at

    def read(self, n=-1):
        n = self.size - self.at if n < 0 else n
        if not n:
            return b''
        out = ask(self.url, Range=f'bytes={self.at}-{min(self.size, self.at + n) - 1}')[0]
        self.at += len(out)
        return out


def main():
    people = json.load(open(sys.argv[1]))
    folder = sys.argv[2]
    os.makedirs(folder, exist_ok=True)
    # Portraits that are not from the dataset are kept beside this program.
    own = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'portraits')
    for f in os.listdir(own):
        shutil.copy(os.path.join(own, f), folder)
    want = {p['portrait'] for p in people['people']} - set(os.listdir(own))
    have = lambda f: os.path.exists(os.path.join(folder, f)) and hashlib.sha256(open(os.path.join(folder, f), 'rb').read()).hexdigest() == SHA256[f]

    def part(name):
        f = pq.ParquetFile(Remote(f"{people['source']}/resolve/{people['revision']}/data/{name}.parquet"))
        for g in range(f.num_row_groups):
            ids = f.read_row_group(g, columns=['identity', 'var']).to_pylist()
            hits = [i for i, r in enumerate(ids) if f"{r['identity']}_{r['var']}.png" in want and not have(f"{r['identity']}_{r['var']}.png")]
            if hits:
                images = f.read_row_group(g, columns=['image'])['image'].to_pylist()
                for i in hits:
                    open(os.path.join(folder, f"{ids[i]['identity']}_{ids[i]['var']}.png"), 'wb').write(images[i]['bytes'])

    for f, url in MODELS.items():
        if not have(f):
            open(os.path.join(folder, f), 'wb').write(ask(url)[0])
    with ThreadPoolExecutor(2) as pool:
        list(pool.map(part, FILES))
    for f in sorted(want | set(MODELS)):
        print('ok ' if have(f) else 'NOT THE EXPECTED FILE ', f)


if __name__ == '__main__':
    main()
