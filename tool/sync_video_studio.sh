#!/usr/bin/env bash
# Copies the LYRICS Studio web editor (github.com/AffanNamu/lyrics) into ARO AI:
#   apps/mobile/assets/video_studio/  (the app serves it to its in-app browser)
#   apps/web/public/video-editor/     (the web app shows it in a frame)
# Usage: tool/sync_video_studio.sh <path to a lyrics checkout>
# The service worker (sw.js) is left out: ARO serves the files itself.
set -euo pipefail
SRC="${1:?path to a checkout of AffanNamu/lyrics}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
COMMIT="$(git -C "$SRC" rev-parse HEAD)"
FILES=(index.html styles.css manifest.webmanifest assets/icon.svg assets/templates/madinah_day.jpg assets/templates/madinah_dusk.jpg
  vendor/mediabunny.min.mjs vendor/mediabunny.LICENSE.txt models/vocal-yamnet-int8.bin models/NOTICE.md models/LICENSE-APACHE-2.0.txt)
for f in "$SRC"/js/*.js "$SRC"/fonts/*; do FILES+=("${f#"$SRC"/}"); done
# ARO's layer (kept in this repository, not in lyrics): its colours from design/tokens.json, and a script that makes the
# editor part of the app (theme from the app, the name "Video Studio", no web-page behaviour).
python3 "$ROOT/tool/video_studio/make_theme.py" >/dev/null
for DEST in "$ROOT/apps/mobile/assets/video_studio" "$ROOT/apps/web/public/video-editor"; do
  rm -rf "$DEST"
  for f in "${FILES[@]}"; do
    mkdir -p "$DEST/$(dirname "$f")"
    cp "$SRC/$f" "$DEST/$f"
  done
  cp "$ROOT/tool/video_studio/aro-theme.css" "$ROOT/tool/video_studio/aro-native.js" "$DEST/"
  python3 - "$DEST/index.html" <<'PY'
import re, sys
p = sys.argv[1]
s = open(p, encoding="utf-8").read()
css = '<link rel="stylesheet" href="styles.css">'
assert css in s, "index.html: styles.css link not found"
s = s.replace(css, css + '\n<link rel="stylesheet" href="aro-theme.css">\n<script src="aro-native.js"></script>', 1)
s, n = re.subn(r"<title>.*?</title>", "<title>Video Studio</title>", s, count=1)
assert n == 1, "index.html: title not found"
open(p, "w", encoding="utf-8").write(s)
PY
  cat > "$DEST/SOURCE.md" <<NOTE
# Video Studio editor

A copy of the LYRICS Studio web editor, https://github.com/AffanNamu/lyrics at commit \`$COMMIT\`.
Update with \`tool/sync_video_studio.sh <lyrics checkout>\`; do not edit these files here.
ARO's layer, from tool/video_studio/: aro-theme.css (ARO colours, generated from design/tokens.json) and aro-native.js
(theme from the app, the name "Video Studio", no web-page behaviour), linked from index.html by the sync script.

Licences: fonts SIL OFL (fonts/OFL-*.txt); vocal model Apache-2.0 (models/NOTICE.md); mediabunny MPL-2.0 (vendor/).
NOTE
done
echo "Video Studio synced from $COMMIT (${#FILES[@]} files)"
