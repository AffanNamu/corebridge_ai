#!/usr/bin/env python3
"""Makes apps/mobile/assets/voice for ARO's own voices in the app.

  python3 scripts/voice/build.py <misaki data folder> <Kokoro voices folder> <Kokoro tokenizer.json> apps/mobile/assets/voice

sounds_gb.gz, sounds_us.gz: misaki's checked English dictionaries (Apache-2.0), one "word<TAB>sounds" on a line.
voices.bin: Kokoro-82M voices (Apache-2.0), every fourth row as half floats. voices.json: their names, in order, and the model's alphabet.
"""
import gzip, json, sys
from pathlib import Path
import numpy as np

VOICES = ("af_heart af_bella af_sarah af_kore bf_emma bf_isabella am_michael am_fenrir bm_george bm_fable "
          "hf_alpha hf_beta hm_omega hm_psi pf_dora if_sara pm_alex im_nicola").split()
ROWS, STEP = 320, 4

words, voices, alphabet, out = map(Path, sys.argv[1:5])
out.mkdir(parents=True, exist_ok=True)
for side in ("gb", "us"):
    d = json.loads((words / f"{side}_gold.json").read_text(encoding="utf-8"))
    lines = [f"{w}\t{s if isinstance(s, str) else s['DEFAULT']}" for w, s in d.items() if s if isinstance(s, str) or s.get("DEFAULT")]
    (out / f"sounds_{side}.gz").write_bytes(gzip.compress("\n".join(lines).encode(), 9, mtime=0))
    print(side, len(lines), "words")
rows = [np.fromfile(voices / f"{v}.bin", np.float32).reshape(-1, 256)[:ROWS:STEP].astype(np.float16) for v in VOICES]
(out / "voices.bin").write_bytes(np.stack(rows).tobytes())
(out / "voices.json").write_text(json.dumps({"names": VOICES, "rows": ROWS // STEP, "step": STEP,
    "sounds": json.loads(alphabet.read_text(encoding="utf-8"))["model"]["vocab"]}, ensure_ascii=False))
print({p.name: p.stat().st_size for p in sorted(out.iterdir())})
