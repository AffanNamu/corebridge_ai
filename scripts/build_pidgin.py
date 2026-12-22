#!/usr/bin/env python3
"""The app's Nigerian Pidgin (docs/PIDGIN.md). One list for the website and the app: apps/web/src/lib/pcm.json.
After a change there, run this from the repository root: it writes the app's copy."""
import json

SOURCE = 'apps/web/src/lib/pcm.json'
TARGET = 'apps/mobile/lib/core/l10n/pcm.dart'


def quoted(text: str) -> str:
    text = text.replace('\\', '\\\\').replace('$', '\\$').replace('\n', '\\n')
    return f'"{text}"' if "'" in text and '"' not in text else "'" + text.replace("'", "\\'") + "'"


pairs = json.load(open(SOURCE, encoding='utf-8'))
with open(TARGET, 'w', encoding='utf-8') as out:
    out.write('/// Made by scripts/build_pidgin.py from apps/web/src/lib/pcm.json: change it there.\nlibrary;\n\nconst pcm = <String, String>{\n')
    for english, pidgin in pairs.items():
        out.write(f'  {quoted(english)}: {quoted(pidgin)},\n')
    out.write('};\n')
print(len(pairs), 'texts')
