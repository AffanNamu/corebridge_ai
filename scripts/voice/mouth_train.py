#!/usr/bin/env python3
"""Teaches the small model that moves the mouths of ARO Live Practice (docs/LIVE_CONVERSATIONS.md, section 4a).

It learns from examples: ARO's own voices say a sentence, and a large model that has seen many people talk (Ditto,
Apache-2.0, Ant Group) moves a face to that sound. What is learned is only the movement of the lips and the jaw, never
anybody's face. The result is small enough for a phone and needs no sound, only the sounds of speech and their lengths.

  python mouth_train.py <folder with examples (*.npz)> <mouth.json> <mouth_data.dart> <mouth-data.ts>

An example: sounds (one letter each), lengths (seconds, with the silence before and after), wave (24,000 a second, with
0.3 s of silence on both sides), motion (25 a second, 265 numbers of LivePortrait: the last 63 are the expression).
Needs numpy and torch.
"""
import base64
import glob
import json
import os
import sys

import numpy as np
import torch
from torch import nn

# The sounds the model tells apart; the space is silence. Others count as the one they look like.
KINDS = ' aæɐɑʌeɛAəɪiIWYOQoɔɒuʊɜwjɹmbpfvszʃʒʧʤθðtdnlkɡŋh'
LIKE = {'ᵊ': 'ə', 'ᵻ': 'ɪ', 'ʋ': 'v', 'ɾ': 't', 'ʈ': 't', 'ɖ': 'd', 'ʔ': 't', 'T': 't'}
VOWELS = 'aæɐɑʌeɛAəɪiIWYOQoɔɒuʊɜ'
LEAD, FPS, BEFORE, AFTER = 0.055, 25, 4, 8
LIPS = [6, 12, 14, 17, 19, 20]
WIDE, REACH, SOFT = 40, 7, 0.22
# The large model learned from people who speak to a public. In a talk at a table the mouth opens about 15 mm at most.
CALM = np.array([0.7, 0.85, 0.85])


def parts(sounds, lengths, wave, base):
    """The sounds with their beginning, length and loudness, as lips.dart makes them."""
    out, t, waiting = [], base + lengths[0] - LEAD, 0.0
    loud = lambda a, b: float(np.sqrt(np.mean(wave[int(a * 24000):max(int(a * 24000) + 1, int(b * 24000))] ** 2)))
    for s, long in zip(sounds, lengths[1:]):
        s = LIKE.get(s, s)
        if s == 'ː' and out:
            out[-1][2] += long
        elif s in 'ˈˌ' or (s not in KINDS or s == ' ') and long < 0.09:
            waiting += long
        else:
            out.append([s if s in KINDS else ' ', t - waiting, long + waiting])
            waiting = 0
        t += long
    size = [loud(a, a + b) for _, a, b in out]
    usual = np.median([x for x, p in zip(size, out) if p[0] in VOWELS] or [1])
    return [(s, a, b, float(np.clip(x / usual, 0.25, 2)) if s in VOWELS else 1.0) for (s, a, b), x in zip(out, size)]


def frames(p, start, n):
    """How much of every picture (1/25 s) belongs to every sound; the last column is the loudness."""
    x = np.zeros((n, len(KINDS) + 1), np.float32)
    for s, a, b, size in p:
        for i in range(max(0, int((a - start) * FPS - 1)), min(n, int((a + b - start) * FPS + 2))):
            part = min((a + b - start) * FPS, i + 0.5) - max((a - start) * FPS, i - 0.5)
            if part > 0:
                x[i, KINDS.index(s)] += part
                x[i, -1] += part * np.log2(size)
    x[:, 0] += np.maximum(0, 1 - x[:, :-1].sum(1))
    return x


class Mouth(nn.Module):
    def __init__(self):
        super().__init__()
        self.sounds = nn.Linear(len(KINDS) + 1, 16, bias=False)
        self.a, self.b, self.c = nn.Conv1d(16, WIDE, REACH), nn.Conv1d(WIDE, WIDE, REACH), nn.Conv1d(WIDE, WIDE, REACH)
        self.out = nn.Linear(WIDE, 3)

    def forward(self, x):
        y = self.sounds(x).transpose(1, 2)
        for layer in (self.a, self.b, self.c):
            y = nn.functional.dropout(torch.relu(layer(nn.functional.pad(y, (REACH // 2, REACH // 2), mode='replicate'))), 0.2, self.training)
        y = self.out(y.transpose(1, 2))
        # A little of the pictures before and after: a jaw is heavy and never jumps.
        z = torch.cat([y[:, :1], y, y[:, -1:]], 1)
        return SOFT * z[:, :-2] + (1 - 2 * SOFT) * z[:, 1:-1] + SOFT * z[:, 2:]


def main():
    folder, about, dart, ts = sys.argv[1:]
    files = [np.load(f) for f in sorted(glob.glob(folder + '/*.npz'))]
    lips = [f['motion'][:, 202:].reshape(-1, 21, 3)[:, LIPS].reshape(-1, 18) for f in files]
    rest = np.mean([m[0] for m in lips], 0)
    every = np.concatenate(lips) - rest
    # The movements a mouth is made of: first the jaw, then the biggest of what is left, and the next.
    v = np.linalg.svd(every - every.mean(0), full_matrices=False)[2][0]
    v = v * np.sign(v[4 * 3 + 1])
    left = every - np.outer(every @ v, v)
    w = np.linalg.svd(left - left.mean(0), full_matrices=False)[2]
    axes = np.stack([v, w[0] * np.sign(w[0][5 * 3 + 1]), w[1] * np.sign(w[1][4 * 3 + 2])])
    if os.path.exists(about):  # the pictures of all people were made with these movements (scripts/avatars/expressions.py)
        axes = np.array(json.load(open(about))['axes'])
    seen = 1 - ((left - (left @ axes[1:].T) @ axes[1:] - (left - (left @ axes[1:].T) @ axes[1:]).mean(0)) ** 2).sum() / ((every - every.mean(0)) ** 2).sum()
    unit = np.array([20, 8, 5], np.float32) / 1000
    X = [frames(parts(str(f['sounds']), f['lengths'], f['wave'] / 32767, 0.3), 0, len(m)) for f, m in zip(files, lips)]
    Y = [((m - rest) @ axes.T / unit).astype(np.float32) for m in lips]
    print(len(files), 'examples,', round(sum(map(len, Y)) / FPS / 60, 1), 'minutes; three movements show', round(float(seen), 4))
    rng = np.random.default_rng(3)
    order = rng.permutation(len(X))
    test, learn = order[:max(4, len(X) // 10)], order[max(4, len(X) // 10):]
    torch.manual_seed(1)
    torch.set_num_threads(2)
    net = Mouth()
    steps, long = 1200, 96
    opt = torch.optim.AdamW(net.parameters(), 2e-3, weight_decay=2e-2)
    plan = torch.optim.lr_scheduler.OneCycleLR(opt, 6e-3, total_steps=steps)
    firm = torch.tensor([KINDS.index(c) for c in 'mbpfv'])

    def score(which):
        net.eval()
        with torch.no_grad():
            p = [net(torch.tensor(X[i])[None])[0].numpy() for i in which]
        net.train()
        p, y = np.concatenate(p), np.concatenate([Y[i] for i in which])
        return [round(float(np.corrcoef(p[:, k], y[:, k])[0, 1]), 3) for k in range(3)], [round(float(p[:, k].std() / y[:, k].std()), 2) for k in range(3)]

    for n in range(steps):
        xs, ys = [], []
        for i in rng.choice(learn, 24):
            a = rng.integers(0, max(1, len(X[i]) - long))
            x, y = X[i][a:a + long], Y[i][a:a + long]
            x, y = np.pad(x, ((0, long - len(x)), (0, 0)), 'edge'), np.pad(y, ((0, long - len(y)), (0, 0)), 'edge')
            if rng.random() < 0.3:  # the phone's own voices don't tell how loud they are
                x = x.copy()
                x[:, -1] = 0
            xs.append(x), ys.append(y)
        x, y = torch.tensor(np.array(xs)), torch.tensor(np.array(ys))
        p = net(x)
        weight = 1 + 2 * x[..., firm].sum(-1, keepdim=True)
        loss = ((p - y) ** 2 * weight).mean() + 4 * ((p[:, 1:] - p[:, :-1] - y[:, 1:] + y[:, :-1]) ** 2).mean()
        opt.zero_grad(), loss.backward(), opt.step(), plan.step()
        if n % 300 == 299:
            print(n + 1, 'loss', round(float(loss), 3), 'like the teacher (new sentences)', *score(test), flush=True)
    # A small model says the average, so it moves a little too little: every movement gets its size back.
    size = np.array([1 / s for s in score(learn)[1]]) ** 0.85 * CALM
    tables = [net.sounds.weight.T, *[t for c in (net.a, net.b, net.c) for t in (c.weight.transpose(1, 2), c.bias)], net.out.weight * torch.tensor(size, dtype=torch.float32)[:, None], net.out.bias * torch.tensor(size, dtype=torch.float32)]
    data, scales = b'', []
    for t in tables:
        t = t.detach().numpy().astype(np.float64)
        s = np.abs(t).max() / 32767
        scales.append(float(f'{s:.6e}'))
        data += np.round(t / s).astype('<i2').tobytes()
    text = base64.b64encode(data).decode()
    note = 'Made by scripts/voice/mouth_train.py. How a mouth moves for the sounds of speech (docs/LIVE_CONVERSATIONS.md, section 4a).'
    open(dart, 'w').write(f"// {note}\nconst mouthKinds = '{KINDS}';\nconst mouthScales = {scales};\nconst mouthTables =\n    '{text}';\n")
    open(ts, 'w').write(f"// {note}\nexport const KINDS = '{KINDS}';\nexport const SCALES = {scales};\nexport const TABLES =\n  '{text}';\n")
    all_ = np.concatenate(Y)
    json.dump(dict(points=LIPS, scale=round(1 + float(np.mean([f['motion'][:, 0].mean() for f in files])), 5), unit=[round(float(u), 4) for u in unit], axes=[[round(float(v), 5) for v in a] for a in axes], seen={k: [round(float(q), 2) for q in np.percentile(all_[:, i], [0.5, 5, 25, 50, 75, 95, 99.5])] for i, k in enumerate(('jaw', 'shape', 'third'))}), open(about, 'w'), indent=1)
    print(len(data) // 2, 'numbers; size', size.round(2), json.load(open(about))['seen'])


if __name__ == '__main__':
    main()
