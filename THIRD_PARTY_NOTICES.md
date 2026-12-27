# Third-party notices

ARO AI includes material adapted from the projects below, under their licences.

## obra/superpowers (MIT)

ARO Code skills `systematic-debugging`, `test-driven-development`, `verification-before-completion`, `planning-a-change`
and `responding-to-review` (`supabase/functions/_shared/skills/`) are adapted from Superpowers skills
(https://github.com/obra/superpowers): rewritten and shortened for ARO's tools.

```
MIT License

Copyright (c) 2025 Jesse Vincent

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Deep research: GPT Researcher (Apache-2.0)

The method of ARO's deep research (notes kept with their source, new questions from what was learned, a fixed limit, a check of
citations without a model) follows assafelovic/gpt-researcher (https://github.com/assafelovic/gpt-researcher), Apache-2.0. No code of it is used.

## Posters: anthropics/skills `canvas-design` (Apache-2.0)

The way ARO designs posters (`supabase/functions/_shared/poster/`: the idea of the picture first, few elements, then refine) follows
Anthropic's `canvas-design` skill (https://github.com/anthropics/skills/tree/main/skills/canvas-design, Apache License 2.0,
https://www.apache.org/licenses/LICENSE-2.0). Changed: written anew for ARO, with its own drawings, checks and rules. No code, text or
font of the skill is included.

## Interface design skill: anthropics/skills `frontend-design` (Apache-2.0) and Leonxlnx/taste-skill (MIT)

The skill `ui-design` (`supabase/functions/_shared/skills/`) and the DESIGN lines of the browser check
(`infra/sandbox/handler.py`) follow the method of Anthropic's `frontend-design` skill
(https://github.com/anthropics/skills/tree/main/skills/frontend-design, Apache License 2.0,
https://www.apache.org/licenses/LICENSE-2.0): a short plan of colour, type and layout made for the subject, a second look
at it before the code, and a list of what makes a page look generated; and of Taste Skill
(https://github.com/Leonxlnx/taste-skill): checking the finished page in a browser, and its rules for words on buttons,
errors and samples. Changed: rewritten and shortened for ARO, with ARO's own measurements. No code of either is included.

```
MIT License

Copyright (c) 2026 Leonxlnx

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## affaan-m/ECC (MIT)

ARO Code's planner (the detailed `set_plan` fields: size, requirements, patterns to mirror, per-step files and risk,
testing, risks with mitigations, success criteria, and the wait for the user's approval on large or risky plans) and
the `planning-a-change` skill follow the planner agent in ECC (https://github.com/affaan-m/ECC). The skills
`fixing-build-errors`, `search-first`, `api-design`, `database-migrations`, `error-handling`, `flutter-dart`,
`git-workflow` and `reviewing-code` (`supabase/functions/_shared/skills/`) are adapted from ECC's agents and skills of
the same topics, and the pre-commit reviewer uses ECC's code-reviewer checklist: rewritten and shortened for ARO's
tools. The text is ARO's own.

```
MIT License

Copyright (c) 2026 Affaan Mustafa

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## github/spec-kit (MIT)

ARO Code's `spec-driven-development` skill and the Research Studio's "Should I build this?" report follow methods from
Spec Kit (https://github.com/github/spec-kit, Copyright GitHub, Inc., MIT License): spec → plan → tasks → implement →
converge, and idea evaluation with a go / check / stop decision. The text is ARO's own.

## anthropics/claude-cookbooks (MIT)

The Knowledge Base's context line for each passage (`supabase/functions/_shared/knowledge.ts`, `chunkDocument`) follows the idea
of the cookbook's "contextual embeddings" recipe (https://github.com/anthropics/claude-cookbooks, MIT). The code is ARO's own.

## anthropics/claude-code-action (MIT)

The `@aro` GitHub Action (`integrations/github-action/`) follows its workflow (a mention in an issue or pull request →
work on a branch → reply in the thread), https://github.com/anthropics/claude-code-action. No code was copied.

## wshobson/agents and VoltAgent/awesome-claude-code-subagents (MIT)

ARO Code's specialist experts (`supabase/functions/_shared/experts.ts`) follow their idea of task-specific expert roles
(https://github.com/wshobson/agents, https://github.com/VoltAgent/awesome-claude-code-subagents). ARO's guidance and
checklists are written for ARO; no prompts were copied.

## SuperClaude-Org/SuperClaude_Framework (MIT)

Chat modes (Brainstorm, Teach me, Short answers; `supabase/functions/_shared/chat_modes.ts`) follow its idea of behaviour
modes (https://github.com/SuperClaude-Org/SuperClaude_Framework). The instructions are written for ARO; no text was copied.

## microsoft/playwright and playwright-mcp (Apache-2.0)

Browser checks (`check_in_browser`) install Playwright for Python and its headless Chromium in the code sandbox at run
time (https://github.com/microsoft/playwright-python, Apache-2.0); nothing of it is bundled in ARO. The idea of an
agent checking pages in a real browser comes from https://github.com/microsoft/playwright-mcp.

## Agent Skills format (Anthropic, Apache-2.0)

The `SKILL.md` layout (front matter with `name`, `description`, `license`, `metadata`; Markdown body) follows the open
Agent Skills specification (https://agentskills.io/specification, https://github.com/anthropics/skills).

## LYRICS Studio (AffanNamu/lyrics)

The Video Studio editor (`apps/mobile/assets/video_studio/`, `apps/web/public/video-editor/`) is a copy of LYRICS Studio;
its fonts (SIL OFL), vocal model (Apache-2.0, derived from YAMNet) and mediabunny (MPL-2.0) keep their own licence files there.

## ARO Video 1.0 (docs/VIDEO_PIPELINE.md)

**HyperFrames** (https://github.com/heygen-com/hyperframes), Apache-2.0, © HeyGen. This is the renderer. The sandbox installs the
unmodified npm package `hyperframes@0.9.64` at render time; its code is not included in this repository.
Licence: https://www.apache.org/licenses/LICENSE-2.0

**FFmpeg** (https://ffmpeg.org), LGPL-2.1+/GPL. It is used as a separate program (installed from Debian in the sandbox) and is not linked into ARO.

**cinetic** (https://github.com/Leonxlnx/cinetic), MIT, Copyright (c) 2026 Leonxlnx. The storyboard method in
`supabase/functions/_shared/video/storyboard.ts` follows ideas from cinetic: story first, one idea per beat, a new beat every few
seconds, ending on the payoff. The wording and code are ARO's own.

**Hallmark** (https://github.com/Nutlope/hallmark), MIT, Copyright (c) 2026 Hallmark contributors. The curated themes and
quality-floor ideas inform ARO's motion kit (`supabase/functions/_shared/video/compose.ts`).

The MIT licence text for cinetic and Hallmark is the same as the one reproduced above for obra/superpowers, with the copyright lines given here.

**unslop** (https://github.com/heydamir/unslop) by Damir Sokolovsky (@heydamir), licensed under Creative Commons Attribution 4.0
International (https://creativecommons.org/licenses/by/4.0/). ARO's motion-kit rules adapt ideas from unslop's catalogue of
"AI-looking" design patterns (purple gradients, glows, emoji labels). No text was copied verbatim, and ARO's code is ARO's own.

**Impeccable** (https://github.com/pbakaus/impeccable), Apache-2.0, © Paul Bakaus. Its design vocabulary and anti-slop rules inform
ARO's taste rules for video. No code is included.

Fonts used in videos (Fraunces, Inter Tight, Space Grotesk, EB Garamond, Barlow, Barlow Condensed, IBM Plex Sans and Mono, and Noto Sans,
Serif and Sans Mono as fallbacks for letters the others lack) are under the SIL Open Font License 1.1. The sandbox image
(`infra/sandbox/image`) bakes them in from the pinned Fontsource packages (`@fontsource/*` 5.3.0, MIT packaging); the OFL text ships
inside each package. The image also installs Debian's ffmpeg (LGPL/GPL, run as a separate program), Noto fonts (OFL), Node.js (MIT),
Playwright's Chromium headless shell (Apache-2.0 / BSD) and HyperFrames (Apache-2.0).

**Noto Sans** (https://github.com/notofonts), © The Noto Project Authors, SIL Open Font License 1.1 (https://openfontlicense.org). ARO
Vision's PDF reports embed regular and bold, cut down to Latin, Greek, Cyrillic and common signs
(`supabase/functions/_shared/visual/report_font.ts`).

## ARO Video sound, captions and frame check (docs/VIDEO_PIPELINE.md, "Sound, captions and the frame check")

**explainer-video** (https://github.com/kaomei/explainer-video), MIT, Copyright (c) 2026 Crazy Mei (@CrazyKaomei /
github.com/kaomei). ARO's sound, captions and frame check in `infra/sandbox/handler.py` (ARO Sound, `check_frames`) and
`supabase/functions/_shared/video/compose.ts` (`soundCues`), and the retention rules in the director prompt
(`storyboard.ts`), follow ideas from explainer-video: music beds and sound effects made by code instead of samples, the
music ducked by about 9 dB under the voice, a -14 LUFS / -1.5 dBTP loudness master, captions timed word by word to the
narration, a pre-render check of every scene for text off the frame or overlapping (with automatic fixes, up to three
passes), and a hook in the first seconds. No code, sounds, styles or text were copied: the synthesis, the bed designs, the
cue sheet, the caption timing (from ARO Voice's own sentence timings) and the check are ARO's own. Its creator- and
brand-named styles are not used. The MIT licence text is the same as the one reproduced above for obra/superpowers, with
the copyright line given here.

## ARO Voice 1.0 (docs/ARO_VOICE.md)

ARO Voice runs only on ARO's servers (the sandbox image in `infra/sandbox/image`); nothing below ships in the app or website.
What the app uses is in the next part.

**Kokoro-82M** (https://huggingface.co/hexgrad/Kokoro-82M), Apache-2.0, © hexgrad. The ONNX export and voice files come from
onnx-community/Kokoro-82M-v1.0-ONNX (Apache-2.0) at a pinned revision, checked by sha256 (`image/fetch_voice.py`).

**misaki** (https://github.com/hexgrad/misaki), Apache-2.0, © hexgrad: the text-to-phoneme front end.

**AudioSeal** (https://github.com/facebookresearch/audioseal), MIT, © Meta Platforms, Inc. and affiliates. Code and weights. ARO
exports the generator and detector to ONNX at image build time (`image/export_watermark.py`) and marks every ARO Voice clip with them.

**spaCy** and **en_core_web_sm** (MIT, © ExplosionAI GmbH), **onnxruntime** (MIT, © Microsoft), **jieba** (MIT), **pypinyin**
(MIT), **cn2an** (MIT), **ordered-set** (MIT) and **num2words** (LGPL-2.1, used unmodified as a library).

**eSpeak NG** (https://github.com/espeak-ng/espeak-ng), with **espeakng-loader** and **phonemizer-fork**, GPL-3.0-or-later. They run
only inside ARO's server-side sandbox and are not distributed to users. If the sandbox image is ever distributed, its
corresponding source must be offered with it.

## ARO's own voices in the app (docs/LIVE_CONVERSATIONS.md, section 4a)

**Kokoro-82M** (https://huggingface.co/hexgrad/Kokoro-82M), Apache-2.0, © hexgrad. The app downloads the ONNX export with sound
lengths from onnx-community/Kokoro-82M-v1.0-ONNX-timestamped (Apache-2.0) at a pinned revision, checked by sha256. The voices in
`assets/voice/voices.bin` are 18 of Kokoro's, with every fourth row kept in half precision; ARO mixes them.

**Ditto** (https://github.com/antgroup/ditto-talkinghead), Apache-2.0, © Ant Group. Used only to teach ARO's own small mouth model
(`scripts/voice/mouth_examples.py`): `mouth_data.dart` and `mouth-data.ts` hold what that model learned. No file of Ditto is in the app or on
the website, and its face finders, which are not for commercial use, were not used.

**misaki** (https://github.com/hexgrad/misaki), Apache-2.0, © hexgrad: its British and American dictionaries, packed smaller in
`assets/voice/sounds_*.gz`. The text reader and the accents are ARO's own code. eSpeak NG is not used.

**ONNX Runtime** 1.28.0 (https://github.com/microsoft/onnxruntime), MIT, © Microsoft Corporation, unmodified, in the app.

## ARO Clips 1.0 (docs/ARO_CLIPS.md)

ARO Clips runs only on ARO's servers (the sandbox image in `infra/sandbox/image`); nothing below ships in the app or website.
Its code was written for ARO; other open projects were read for ideas only.

**faster-whisper** (https://github.com/SYSTRAN/faster-whisper) 1.2.1, MIT, Copyright (c) 2023 SYSTRAN: speech recognition with
word times.

**Whisper small** (https://github.com/openai/whisper), MIT, Copyright (c) 2022 OpenAI. ARO uses the CTranslate2 conversion
`Systran/faster-whisper-small` (MIT) at a pinned revision, each file checked by sha256 (`image/fetch_clips.py`).

**YuNet** face detector (https://github.com/opencv/opencv_zoo, `opencv/face_detection_yunet`), MIT, Copyright (c) 2020 Shiqi Yu,
at a pinned revision, checked by sha256.

**HiDream-O1-Image** (https://github.com/HiDream-ai/HiDream-O1-Image, `HiDream-ai/HiDream-O1-Image-Dev-2604`), MIT, Copyright (c) 2026
HiDream.ai. ARO Image 2.0's scene painter (`infra/image_worker/scene.py`) downloads its code and weights at a pinned revision, the code
checked by sha256, and turns off flash attention as its makers describe. It also uses YuNet (above) to find faces.

**OpenCV** (`opencv-python-headless` 4.14.0.94, https://opencv.org), Apache-2.0, Copyright (C) OpenCV team and contributors.

The MIT licence text is the same as the one reproduced above for obra/superpowers, with the copyright lines given here.

## Electronics and chips (docs/ELECTRONICS_AND_CHIPS.md)

These programs run only in ARO's server-side sandbox image, unmodified and as separate programs. Nothing below ships in the app or
website. They come from **OSS CAD Suite** (https://github.com/YosysHQ/oss-cad-suite-build), release 2026-12-22, checked by SHA-256
(`infra/sandbox/image/fetch_eda.py`); the licence texts stay in the image under `/opt/aro-eda/license`.

- **Yosys** and **SymbiYosys** (ISC, © Claire Xenia Wolf and contributors), **yosys-slang** (ISC) with **slang** (MIT, © Michael Popoloski)
- **ABC** (University of California, Berkeley; a permissive licence of its own)
- **nextpnr** and **Project Trellis** (ISC)
- **Icarus Verilog** (GPL-2.0-or-later, © Stephen Williams and contributors)
- **Verilator** (LGPL-3.0-only or Artistic-2.0, © Wilson Snyder and contributors)
- **Yices 2** (GPL-3.0, © SRI International)
- **Graphviz** (Eclipse Public License)

**ngspice** (https://ngspice.sourceforge.io), mostly BSD-3-Clause with parts under other free licences, from Debian.
**Noto Sans Mono** (SIL Open Font License 1.1), from Debian.

If the sandbox image is ever distributed, the source of the GPL and LGPL programs must be offered with it.

## ARO's parts library (docs/PARTS_LIBRARY.md)

The part names, descriptions, packages, pins and data sheet addresses come from the **KiCad symbol library**
(https://gitlab.com/kicad/libraries/kicad-symbols), release 10.0.9, © the KiCad Library authors and contributors, licensed under
**CC BY-SA 4.0** (https://creativecommons.org/licenses/by-sa/4.0/legalcode) with this exception from the KiCad Library Team: designs
made with the library, and files made from such designs, are free of the licence's conditions.

Changes made here: the drawings were left out, the rest was sorted into database tables and search words were added
(`scripts/build_parts.py`). The collection, as changed, stays under CC BY-SA 4.0 with the same exception; anyone who is given it as a
collection gets it under those terms. ARO shows this source wherever the library can be browsed. A few of its rows are used as test
data in `supabase/functions/tests/fixtures/parts.json`.

The makers' data sheets are not part of the library and are not stored. ARO opens them at the maker's address when a question needs
one, and quotes single figures with the page.

## Circuit boards (docs/BOARDS.md)

Separate programs, started by ARO's board tool in its own image and not changed: **KiCad** 10.0.9 (https://www.kicad.org, GPL-3.0-or-later)
with its symbol, footprint and 3D shape libraries (CC BY-SA 4.0 with the exception quoted above: designs made with them are free of its
conditions), **Freerouting** 2.6.0 (https://github.com/freerouting/freerouting, GPL-3.0), **Eclipse Temurin** 25 (GPL-2.0 with the Classpath
exception), **Blender** 4.2.23 (https://www.blender.org, GPL-3.0-or-later) for the pictures, the font **Inter** (OFL-1.1), and **NumPy**, **SciPy** (BSD-3-Clause) and **Pillow** (MIT-CMU). The image is public; `infra/board/image/SOURCES.md`,
also inside it as `/opt/aro/SOURCES.md`, says where the source of each program is.

For chip layouts (docs/CHIP_LAYOUT.md) the same image holds, as separate programs and unchanged: **LibreLane** 3.0.19 (Apache-2.0,
https://github.com/librelane/librelane), **OpenROAD** (BSD-3-Clause), **OpenSTA** (GPL-3.0), **Yosys** and **yosys-slang** (ISC), **Magic** (its own free licence,
Regents of the University of California), **KLayout** 0.30.7 (GPL-3.0), **Netgen** (GPL-1.0-or-later), **Icarus Verilog** (GPL-2.0-or-later), **Verilator**
(LGPL-3.0 or Artistic-2.0), and the process files and cells of **SKY130** (Copyright The SkyWater PDK Authors, Apache-2.0, https://github.com/google/skywater-pdk). A chip layout made
by ARO contains cells of SKY130; its READ ME names them and their licence.

Reading the finished factory files back and comparing them with the design is an idea of **copperweft**
(https://github.com/tdaira/copperweft, MIT OR Apache-2.0); no code of it is used.

Comparing each block of a digital design with a model of it in Python is an idea of **cocotb** (https://github.com/cocotb/cocotb, BSD-3-Clause); no code of
it is used. The circuit diagrams are written in the file format of **xschem** (https://github.com/StefanSchippers/xschem, GPL-2.0-or-later) with ARO's own symbols;
nothing of xschem is used or shipped, it only checks the drawings in the tests.

The order of work, several checks and the approach of the current calculation in
`supabase/functions/_shared/electronics/pcb_runner.py` follow **kicad-pcb-workflow** (https://github.com/hminhphi/kicad-pcb-workflow):

> MIT License
>
> Copyright (c) 2026 hminhphi
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

The idea of comparing each net's voltage range with what its pins take comes from **PCBL** (https://github.com/dberget/pcbl, Apache-2.0).
No code of it was used.

That a power board needs a check of its heat and a geometric review of its layout, and which places such a review looks at, was learned from
**OpenPE** (https://github.com/Open-Power-Electronics/OpenPE, © 2026 The OpenPE Authors, Apache-2.0). The calculations here are ARO's own; no code of OpenPE was used.

## Trees and grass in Blender films (docs/ARO_ANIMATION.md, "Trees, bushes and grass")

The way the trees grow (branches as chains of sections that wander, twist and bend towards the light, children spread evenly along and around
their parent) and the starting numbers of the oak, ash, birch, pine and bush in `ARO_TREES` (`infra/sandbox/handler.py`) follow **EZ-Tree**
(https://github.com/dgreenheck/ez-tree). It was written again in Python for Blender; the leaves, palm, acacia, baobab, grass and cartoon trees are ARO's own.

> MIT License
>
> Copyright (c) 2024 Daniel Greenheck
>
> Permission is hereby granted, free of charge, to any person obtaining a copy
> of this software and associated documentation files (the "Software"), to deal
> in the Software without restriction, including without limitation the rights
> to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
> copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all
> copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
> IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
> FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
> AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
> LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
> OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
> SOFTWARE.

The bark pictures are `bark_brown_02` and `pine_bark` from **Poly Haven** (https://polyhaven.com, CC0).

## The look of an old video tape (docs/VIDEO_PIPELINE.md)

The order of the steps and the bandwidths of brightness and colour in `TAPES` and `tape_frame` (`infra/sandbox/handler.py`) follow the core library of
**ntsc-rs** (https://github.com/valadaptive/ntsc-rs, MIT OR ISC OR Apache-2.0; used here under MIT). It was written again in Python with NumPy. Nothing of
its program and command line (`crates/gui`, GPL-3.0) was used.

> Copyright © valadaptive
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
