"""Trains the small "is this message English?" model ARO uses (see supabase/functions/_shared/message_language.ts).

Run: xargs -P 8 -n 2 sh -c 'curl -sL -o "$1" "$0"' < urls.txt   (inside an empty data folder)
     python3 -I train.py <data folder> <out.json> [english_requests.txt]
The optional file holds English requests, one a line (the example requests in this repository's tests and docs).

Data (downloaded with urls.txt): Amazon MASSIVE (CC BY 4.0) test split in ~50 languages + English train,
Masakhane InjongoIntent (Apache-2.0) in 16 African languages + English. Every 5th line is held out for testing.
"""
import base64, glob, gzip, json, os, random, re, sys
import numpy as np

D, OUT = sys.argv[1], sys.argv[2]
SIZE = 8192
random.seed(7)

def rows():
    for p in sorted(glob.glob(D + '/mas_*.json.gz')):
        lang = re.search(r'_([a-zA-Z\-]+)\.json', p).group(1)
        for line in gzip.open(p, 'rt'):
            yield lang, json.loads(line)['text']
    for p in sorted(glob.glob(D + '/inj_*.jsonl')):
        lang = p.split('_')[-2]
        for line in open(p):
            try: yield ('en' if lang == 'eng' else lang), json.loads(line)['text']
            except Exception: pass

WORD = re.compile(r"[^\W\d_]+(?:['’][^\W\d_]+)*", re.U)

def h(s):
    x = 2166136261
    for c in s:
        x = ((x ^ ord(c)) * 16777619) & 0xffffffff
    return x % SIZE

def feats(text):
    out = {}
    for w in WORD.findall(text.lower().replace('’', "'"))[:60]:
        s = '^' + w + '$'
        out[h('w' + w)] = out.get(h('w' + w), 0) + 1
        for n in (2, 3, 4):
            for i in range(len(s) - n + 1):
                k = h(s[i:i + n]); out[k] = out.get(k, 0) + 1
    t = sum(out.values()) or 1
    return {k: v / t for k, v in out.items()}

def latin(t):
    L = [c for c in t if c.isalpha()]
    return bool(L) and sum(ord(c) < 0x250 or 0x1e00 <= ord(c) < 0x1f00 for c in L) / len(L) > .6

by = {}
for lang, t in rows():
    if latin(t): by.setdefault(lang, []).append(t)
by = {l: v for l, v in by.items() if len(v) > 200}
print({l: len(v) for l, v in by.items()})

# How people really write to ARO in English: tech words, product names and requests (written here, not user data).
EXTRA_EN = [l.strip() for l in open(sys.argv[3])] if len(sys.argv) > 3 else []
EXTRA_OTHER = [l.strip() for l in open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'requests_other.txt'))]
train, test = [], []
for l, v in by.items():
    v = list(dict.fromkeys(v))
    for i, t in enumerate(v):
        (test if i % 5 == 0 else train).append((l, t))
en = [t for l, t in train if l == 'en'] + EXTRA_EN * 8
other = [(l, t) for l, t in train if l != 'en']
# Longer messages too: two or three sentences joined, the way chat messages are.
en += [' '.join(random.sample(en, random.randint(2, 3))) for _ in range(6000)]
bl = {}
for l, t in other: bl.setdefault(l, []).append(t)
other = [t for _, t in other] + EXTRA_OTHER * 60 + [' '.join(random.sample(v, random.randint(2, 3))) for l, v in bl.items() for _ in range(300)]
print(len(en), len(other))

X = [(feats(t), 1.0) for t in en] + [(feats(t), 0.0) for t in other]
wpos = len(other) / len(en)
W = np.zeros(SIZE); G = np.full(SIZE, 1e-6); b = 0.0; gb = 1e-6
idx = [np.fromiter(f.keys(), int) for f, _ in X]; val = [np.fromiter(f.values(), float) for f, _ in X]
SC = 20.0
for ep in range(12):
    order = list(range(len(X))); random.shuffle(order)
    for j in order:
        i, v, y = idx[j], val[j] * SC, X[j][1]
        if not len(i): continue
        z = W[i] @ v + b
        p = 1 / (1 + np.exp(-np.clip(z, -30, 30)))
        g = (p - y) * (wpos if y else 1.0)
        gr = g * v + 1e-4 * W[i]
        G[i] += gr * gr; W[i] -= .3 * gr / np.sqrt(G[i])
        gb += g * g; b -= .05 * g / np.sqrt(gb)
S = np.abs(W).max() / 127
Q = np.round(W / S).astype(np.int8)
print('scale', S * SC, 'bias', b)
def score(t):
    f = feats(t); return sum(Q[k] * v for k, v in f.items()) * S * SC + b
res = {}
for l, t in test: res.setdefault(l, []).append(score(t))
for thr in (-1, -.5, 0):
    print('thr', thr, 'EN kept', round(np.mean(np.array(res['en']) > thr), 4), 'others found',
          {l: round(float(np.mean(np.array(v) <= thr)), 3) for l, v in res.items() if l != 'en'})
json.dump({'scale': round(float(S * SC), 6), 'bias': round(float(b), 4), 'size': SIZE, 'weights': base64.b64encode(Q.tobytes()).decode()}, open(OUT, 'w'))
json.dump({l: [t for a, t in test if a == l] for l in res}, open(OUT + '.test.json', 'w'), ensure_ascii=False)
