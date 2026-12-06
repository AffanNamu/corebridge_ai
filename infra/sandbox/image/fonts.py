"""Build-time: turn the pinned Fontsource packages into /opt/aro-fonts/<id>/ (woff2 files + face.css).

The handler embeds face.css for every family a composition names, so HyperFrames finds the fonts already declared and
never fetches Google Fonts at render time: renders work offline, every glyph of every subset is present (HyperFrames'
own Google fetch asks for a per-page text subset, which no cache can reuse), and the output never depends on a third
party. Only the weights and styles the motion kit uses are kept, to keep the image small."""
import json, os, shutil, sys

SRC, DEST = sys.argv[1], sys.argv[2]
WEIGHTS = (400, 500, 600, 700, 800)
os.makedirs(DEST, exist_ok=True)
index = {}
for pkg in sorted(os.listdir(SRC)):
    root = os.path.join(SRC, pkg)
    meta = json.load(open(os.path.join(root, "metadata.json")))
    ranges = json.load(open(os.path.join(root, "unicode.json")))
    out = os.path.join(DEST, meta["id"])
    os.makedirs(out, exist_ok=True)
    rules = []
    for weight in WEIGHTS:
        if weight not in meta["weights"]:
            continue
        for style in meta["styles"]:
            for subset in meta["subsets"]:
                name = f"{meta['id']}-{subset}-{weight}-{style}.woff2"
                src = os.path.join(root, "files", name)
                if not os.path.isfile(src) or subset not in ranges:
                    continue
                shutil.copy(src, os.path.join(out, name))
                rules.append(f"@font-face{{font-family:'{meta['family']}';font-style:{style};font-weight:{weight};font-display:block;"
                             f"src:url(aro-fonts/{name}) format('woff2');unicode-range:{ranges[subset]};}}")
    if not rules:
        sys.exit(f"{pkg}: no font files found")
    open(os.path.join(out, "face.css"), "w").write("\n".join(rules) + "\n")
    index[meta["family"].lower()] = meta["id"]
    print(f"{meta['family']}: {len(rules)} faces")
json.dump(index, open(os.path.join(DEST, "index.json"), "w"), indent=1, sort_keys=True)
