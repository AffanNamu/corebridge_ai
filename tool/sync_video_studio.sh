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
for DEST in "$ROOT/apps/mobile/assets/video_studio" "$ROOT/apps/web/public/video-editor"; do
  rm -rf "$DEST"
  for f in "${FILES[@]}"; do
    mkdir -p "$DEST/$(dirname "$f")"
    cp "$SRC/$f" "$DEST/$f"
  done
  cat > "$DEST/SOURCE.md" <<NOTE
# Video Studio editor

A copy of the LYRICS Studio web editor, https://github.com/AffanNamu/lyrics at commit \`$COMMIT\`.
Update with \`tool/sync_video_studio.sh <lyrics checkout>\`; do not edit these files here.

Licences: fonts SIL OFL (fonts/OFL-*.txt); vocal model Apache-2.0 (models/NOTICE.md); mediabunny MPL-2.0 (vendor/).
NOTE
done
echo "Video Studio synced from $COMMIT (${#FILES[@]} files)"
