# ARO sandbox worker image: the same python:3.12-bookworm base the endpoint used, with everything a video render needs
# installed ahead of time, so a render no longer spends 2-3 minutes installing it.
#
# Build context = infra/sandbox/image. Built, self-tested offline and published to ghcr.io/affannamu/aro-sandbox by
# .github/workflows/sandbox-image.yml (selftest.py renders a real ARO composition through handler.py with no network);
# the RunPod endpoint runs it by digest. The handler itself is NOT baked in: it still
# arrives through the endpoint's SANDBOX_HANDLER env (checked against SANDBOX_HANDLER_SHA256), so handler changes need no rebuild.
#
# What is installed (the handler's _install() skips anything already present; the paths and versions match it):
#   * Node.js 22.11.0       /opt/node, checked against nodejs.org's SHASUMS256.txt
#   * Playwright 1.49.1     + its headless Chromium shell in /opt/pw-browsers (Apache-2.0)
#   * ffmpeg                from Debian (LGPL/GPL, a separate program), plus Noto fonts for fallback glyphs
#   * HyperFrames 0.9.64    /opt/hyperframes (Apache-2.0), telemetry off
#   * the video fonts       /opt/aro-fonts, full families from pinned Fontsource packages (SIL OFL), embedded by the handler
#                           so a render never fetches a font (works offline, and every subset's glyphs are there)
#   * Noto fonts            fallback glyphs for other scripts (Arabic, Devanagari, CJK, ...) and emoji
#   * Blender 4.2.23 LTS    /opt/blender (GPL, a separate program run headless), for ARO Code's Cloud Blender (mode "blender"),
#                           checked against the pinned SHA-256 the handler also uses, plus the X/GL libraries it loads
#   * Xvfb + Mesa (llvmpipe) a virtual display and software OpenGL, so Blender's EEVEE renders animations without a GPU
#                           (Mesa 25 from bookworm-backports: 22.3 is ~40x slower on the realistic look)
#   * the look kit's assets /opt/aro-assets: 4 HDRIs and 11 PBR materials (CC0, Poly Haven and ambientCG; fetch_assets.py
#                           checks each file's SHA-256), used by aro_hdri / aro_pbr in Blender scripts (KIT_SCRIPT in handler.py)
#   * ARO showcase films    /opt/aro-showcase/showcase.html (handler mode "showcase"), three.js 0.186.1 (MIT) in /opt/three,
#                           and ARO's own vehicles in /opt/aro-showcase/library (SHA-256 checked; licences in CREDITS.txt)
#   * ARO Voice             /opt/aro-voice: Kokoro-82M v1.0 (Apache-2.0) as ONNX with 49 voices in 8 languages
#                           (fetch_voice.py, SHA-256 checked), run by onnxruntime (MIT) on the CPU; the misaki text
#                           front-end (Apache-2.0) with spaCy's small English model (MIT), eSpeak NG through
#                           phonemizer-fork / espeakng-loader (GPL-3, run only on ARO's servers) and jieba / pypinyin
#                           for Chinese (MIT); and Meta's AudioSeal watermarker (MIT) exported to ONNX in the stage below,
#                           so no PyTorch ships in the image.
#   * ARO Clips             /opt/aro-clips: faster-whisper 1.2.1 (MIT) with OpenAI's Whisper small (MIT, Systran's
#                           CTranslate2 conversion) for words with times, and OpenCV 4.14 headless (Apache-2.0) with the
#                           YuNet face detector (MIT); fetch_clips.py pins both models' revisions and SHA-256s. ~0.6 GB.
#   * Chip and circuit tools /opt/aro-eda: Yosys, SymbiYosys, Icarus Verilog, Verilator, nextpnr-ecp5 and the proof engines from
#                           one pinned OSS CAD Suite release (fetch_eda.py, SHA-256 checked, licence texts kept), and ngspice
#                           (BSD) from bookworm-backports. For electronics designs (_shared/electronics/eda_runner.py). ~0.6 GB.

# Stage 1: export AudioSeal (PyTorch) to ONNX. Only the two .onnx files leave this stage.
FROM python:3.12-bookworm@sha256:d1f53c761efb83cc3c238a8ee02e85384c7482f2b282fcbc817e5a38e3d55cd7 AS watermark
RUN pip install --root-user-action=ignore --no-cache-dir torch==2.5.1 --index-url https://download.pytorch.org/whl/cpu \
 && pip install --root-user-action=ignore --no-cache-dir audioseal==0.1.4 onnx==1.23.2 onnxruntime==1.32.0
COPY export_watermark.py /export_watermark.py
RUN mkdir -p /out && python /export_watermark.py /out && ls -la /out

FROM python:3.12-bookworm@sha256:d1f53c761efb83cc3c238a8ee02e85384c7482f2b282fcbc817e5a38e3d55cd7

ARG NODE_VERSION=22.11.0
ARG PLAYWRIGHT_VERSION=1.49.1
ARG HYPERFRAMES_VERSION=0.9.64
ARG BLENDER_VERSION=4.2.23
ARG BLENDER_SHA256=bea0eb3146be13eae6225409a117b215184f41b7f79e799f97cb3abb8f6dc404

ENV DEBIAN_FRONTEND=noninteractive PIP_NO_CACHE_DIR=1 PYTHONUNBUFFERED=1 \
    PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers \
    HYPERFRAMES_NO_TELEMETRY=1 HYPERFRAMES_NO_UPDATE_CHECK=1 DO_NOT_TRACK=1 PUPPETEER_SKIP_DOWNLOAD=1 \
    NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false

RUN useradd -m sandbox \
 && pip install --root-user-action=ignore runpod==1.12.0 "playwright==${PLAYWRIGHT_VERSION}"

RUN set -eux; cd /tmp; \
    curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz"; \
    curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"; \
    grep " node-v${NODE_VERSION}-linux-x64.tar.xz\$" SHASUMS256.txt | sha256sum -c -; \
    mkdir -p /opt/node; tar -xJf "node-v${NODE_VERSION}-linux-x64.tar.xz" -C /opt/node --strip-components=1; \
    rm -f node-v*.tar.xz SHASUMS256.txt; /opt/node/bin/node --version

RUN set -eux; python -m playwright install --with-deps --only-shell chromium; \
    apt-get install -y --no-install-recommends ffmpeg fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji; \
    rm -rf /var/lib/apt/lists/*; chmod -R a+rX /opt/pw-browsers; touch /opt/pw-browsers/.ready

RUN set -eux; mkdir -p /opt/hyperframes; \
    PATH=/opt/node/bin:$PATH npm install --prefix /opt/hyperframes --no-audit --omit=dev "hyperframes@${HYPERFRAMES_VERSION}"; \
    chmod -R a+rX /opt/hyperframes; /opt/hyperframes/node_modules/.bin/hyperframes --version || true

# The motion kit's fonts (SIL OFL, from pinned Fontsource packages): the handler embeds them, so no font is fetched at
# render time. Keep this list in step with TYPE_STYLES and fontStack() in supabase/functions/_shared/video/compose.ts.
# Noto Sans/Serif/Mono are the fallbacks for letters the display faces lack (Hausa ɓ ɗ ƙ, Yoruba ẹ ọ ṣ, ...).
COPY fonts.py /opt/aro-fonts-build.py
RUN set -eux; mkdir -p /tmp/fontsrc; \
    PATH=/opt/node/bin:$PATH npm install --prefix /tmp/fontsrc --no-audit \
      @fontsource/fraunces@5.3.0 @fontsource/inter-tight@5.3.0 @fontsource/space-grotesk@5.3.0 @fontsource/eb-garamond@5.3.0 \
      @fontsource/barlow-condensed@5.3.0 @fontsource/barlow@5.3.0 @fontsource/ibm-plex-sans@5.3.0 @fontsource/ibm-plex-mono@5.3.0 \
      @fontsource/noto-sans@5.3.0 @fontsource/noto-serif@5.3.0 @fontsource/noto-sans-mono@5.3.0; \
    python /opt/aro-fonts-build.py /tmp/fontsrc/node_modules/@fontsource /opt/aro-fonts; \
    rm -rf /tmp/fontsrc /opt/aro-fonts-build.py; chmod -R a+rX /opt/aro-fonts; du -sh /opt/aro-fonts

# Cloud Blender: headless Blender 4.2 LTS (keep BLENDER_VERSION and BLENDER_SHA256 in step with infra/sandbox/handler.py).
# Rendering uses Cycles on the CPU; the X/GL libraries are only loaded, no display is used.
# download.blender.org sometimes answers 403 under load: retry, then try official mirrors (the checksum still decides).
RUN set -eux; apt-get update; \
    apt-get install -y --no-install-recommends libx11-6 libxi6 libxxf86vm1 libxfixes3 libxrender1 libxkbcommon0 \
      libsm6 libice6 libgl1 libegl1; \
    rm -rf /var/lib/apt/lists/*; cd /tmp; \
    f="Blender${BLENDER_VERSION%.*}/blender-${BLENDER_VERSION}-linux-x64.tar.xz"; ok=; \
    for base in https://download.blender.org/release https://mirrors.ocf.berkeley.edu/blender/release \
                https://ftp.halifax.rwth-aachen.de/blender/release https://mirror.clarkson.edu/blender/release; do \
      if curl -fsSL --retry 3 --retry-all-errors --retry-delay 5 -o blender.tar.xz "$base/$f" \
         && echo "${BLENDER_SHA256}  blender.tar.xz" | sha256sum -c -; then ok=1; break; fi; \
      rm -f blender.tar.xz; \
    done; test -n "$ok"; \
    mkdir -p /opt/blender; tar -xJf blender.tar.xz -C /opt/blender --strip-components=1; rm -f blender.tar.xz; \
    chmod -R a+rX /opt/blender; /opt/blender/blender -b --factory-startup --version | head -1

# 3D animation (ARO Animation): EEVEE needs OpenGL. There is no GPU, so Mesa's software renderer (llvmpipe, all CPU
# cores) draws into a virtual X display (Xvfb). Measured on 4 vCPUs: about 6 s a frame at 1920x1080 with 8 samples.
# Mesa comes from bookworm-backports (25.x): bookworm's own Mesa 22.3 renders the realistic look (ray tracing, soft
# shadows, see-through glass) about 40 times slower on llvmpipe. Measured on the same scene in this base image:
# 96.8 s a preview frame with 22.3, 2.3 s with 25.0.
RUN set -eux; echo "deb http://deb.debian.org/debian bookworm-backports main" > /etc/apt/sources.list.d/backports.list; \
    apt-get update; \
    apt-get install -y --no-install-recommends xvfb xauth; \
    apt-get install -y --no-install-recommends -t bookworm-backports libgl1-mesa-dri libegl-mesa0 libglx-mesa0; \
    rm -rf /var/lib/apt/lists/*; xvfb-run --help >/dev/null; dpkg -l libgl1-mesa-dri | tail -1

# ARO Animation's look kit (KIT_SCRIPT in handler.py): real photographed lighting (HDRIs) and materials (PBR textures)
# for realistic scenes, so a render never downloads anything. All CC0; credits in /opt/aro-assets/CREDITS.txt. ~110 MB.
COPY fetch_assets.py /opt/aro-assets-build.py
RUN set -eux; python /opt/aro-assets-build.py /opt/aro-assets; rm -f /opt/aro-assets-build.py; \
    ls /opt/aro-assets/hdri /opt/aro-assets/textures; du -sh /opt/aro-assets

# ARO showcase films (handler.py mode "showcase"): a 3D model filmed like a car advert in headless Chromium with three.js.
# The page is baked in with the three.js version it was written for; the vehicle library lets ARO film "a sports car at
# sunset" without a model from the user. Car Concept is CC BY 4.0: the handler returns its credit with every film.
ARG THREE_VERSION=0.186.1
ARG CONCEPT_CAR_SHA256=c272098089d78c5cd9fd9f24ff50ee8acf8d932c55f2d55fc10adb6c8998966b
COPY showcase.html /opt/aro-showcase/showcase.html
RUN set -eux; mkdir -p /opt/three /opt/aro-showcase/library; \
    PATH=/opt/node/bin:$PATH npm install --prefix /opt/three --no-audit --no-fund "three@${THREE_VERSION}"; \
    curl -fsSL --retry 3 -o /opt/aro-showcase/library/concept_car.glb \
      https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/CarConcept/glTF-Binary/CarConcept.glb; \
    echo "${CONCEPT_CAR_SHA256}  /opt/aro-showcase/library/concept_car.glb" | sha256sum -c -; \
    printf '%s\n' "concept_car.glb: Car Concept by Eric Chadwick, (c) Darmstadt Graphics Group GmbH, CC BY 4.0," \
      "  https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept" > /opt/aro-showcase/library/CREDITS.txt; \
    chmod -R a+rX /opt/three /opt/aro-showcase

# ARO Voice (handler.py, "ARO Voice"): text to speech on the CPU, every voice watermarked. ~420 MB with the model.
RUN pip install --root-user-action=ignore --no-cache-dir onnxruntime==1.32.0 misaki==0.9.4 spacy==3.8.18 num2words==0.5.14 \
      phonemizer-fork==3.3.2 espeakng-loader==0.2.4 jieba==0.42.1 pypinyin==0.55.0 cn2an==0.5.24 ordered-set==4.1.0 \
      "en_core_web_sm @ https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl#sha256=1932429db727d4bff3deed6b34cfc05df17794f4a52eeb26cf8928f7c1a0fb85" \
 && python -c "import jieba; jieba.initialize()"
COPY fetch_voice.py /opt/aro-voice-build.py
COPY --from=watermark /out/aro_wm_gen.onnx /out/aro_wm_det.onnx /opt/aro-voice/
RUN set -eux; python /opt/aro-voice-build.py /opt/aro-voice; rm -f /opt/aro-voice-build.py; chmod -R a+rX /opt/aro-voice; \
    ls /opt/aro-voice /opt/aro-voice/voices | head -5; du -sh /opt/aro-voice

# ARO Clips (handler.py, modes clips_scan and clips_cut): a long video the user uploaded becomes vertical shorts.
# Keep the versions in step with CLIPS_PIP in handler.py (an older image installs them at job time instead).
RUN pip install --root-user-action=ignore --no-cache-dir faster-whisper==1.2.1 opencv-python-headless==4.14.0.94
COPY fetch_clips.py /opt/aro-clips-build.py
RUN set -eux; python /opt/aro-clips-build.py /opt/aro-clips; rm -f /opt/aro-clips-build.py; chmod -R a+rX /opt/aro-clips; \
    python -c "import faster_whisper, cv2; print(faster_whisper.__version__, cv2.__version__, hasattr(cv2, 'FaceDetectorYN'))"; \
    du -sh /opt/aro-clips

# Electronics and chips (supabase/functions/_shared/electronics/eda_runner.py): the real tools that check a design. Verilator
# compiles its simulation with the g++ of the base image. tests/test_electronics.py judges good and bad designs with them.
COPY fetch_eda.py /opt/aro-eda-build.py
RUN set -eux; python /opt/aro-eda-build.py /opt/aro-eda; rm -f /opt/aro-eda-build.py; chmod -R a+rX /opt/aro-eda; \
    apt-get update; apt-get install -y --no-install-recommends -t bookworm-backports ngspice; \
    apt-get install -y --no-install-recommends fonts-noto-mono; ls /usr/share/fonts/truetype/noto/NotoSansMono-Regular.ttf; rm -rf /var/lib/apt/lists/*; \
    pip install --root-user-action=ignore --no-cache-dir pillow==13.0.0; \
    for t in "yosys -V" "sby --version" "iverilog -V" "verilator --version" "nextpnr-ecp5 --version" "ngspice --version" "g++ --version"; do \
      PATH=/opt/aro-eda/bin:$PATH $t 2>&1 | grep -v '^\**$' | head -1; done; du -sh /opt/aro-eda
