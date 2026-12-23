# ARO's board machine (docs/BOARDS.md): KiCad and a router without a screen, for supabase/functions/_shared/electronics/pcb_runner.py.
# Apart from the code sandbox (infra/sandbox/image): KiCad 10 is not made for that image's Debian, and only boards need it.
#
#   * KiCad 10.0.9       KiCad's own image with its symbols and footprints (GPL-3.0; the libraries CC BY-SA 4.0 with KiCad's
#                        exception for designs made with them)
#   * the shapes of parts from KiCad's full image, for the pictures (same licence). The large families of pin rows with other
#                        pitches than 2.54 mm are left out (1.5 GB): board_studio.py draws those itself
#   * Blender 4.2.23     a separate program (GPL-3.0) that photographs the finished board (board_studio.py)
#   * Inter              the letters on the pictures (OFL-1.1), from Debian
#   * Freerouting 2.6.0  a separate program (GPL-3.0), started for each board, without any connection to the outside
#   * Temurin 25         the Java runtime Freerouting needs (GPL-2.0 with the Classpath exception)
#   * NumPy, SciPy, Pillow from Debian (BSD, BSD, MIT-CMU), for the current calculation
#   * runpod 1.12.0      the worker's connection (MIT); infra/sandbox/handler.py takes the jobs, as in the code sandbox: each one
#                        runs as the user "sandbox", without keys, and the machine starts new after it
#
# Build context = infra: docker build -f infra/board/image/Dockerfile infra

FROM kicad/kicad:10.0.9-full@sha256:75ea7f8653b64b81df7c48a551b75fc5cc7bb5b477ebd3d7a5eff981763c9178 AS full
USER root
RUN mkdir /shapes && cp -a /usr/share/kicad/3dmodels /shapes/ && cd /shapes/3dmodels \
 && rm -rf Connector_PinHeader_1.00mm.3dshapes Connector_PinHeader_1.27mm.3dshapes Connector_PinHeader_2.00mm.3dshapes \
      Connector_PinSocket_1.00mm.3dshapes Connector_PinSocket_1.27mm.3dshapes Connector_PinSocket_2.00mm.3dshapes \
 && find . -name '*.wrl' -delete && du -sh .

FROM kicad/kicad:10.0.9@sha256:a76312572fee46b01e877c387935de542c5715d5c538ae7a6b3557663e92cc10

USER root
ARG FREEROUTING_SHA256=a2929fe37767a71d119f52ac99a1615a9aa2b0538742fa514ddafd72a7785729
ARG JRE_SHA256=2edef9e4f81ec5ee426d023336d4cfbd7b4644e99884e7a73a6a867b70b17acf
ARG BLENDER_SHA256=bea0eb3146be13eae6225409a117b215184f41b7f79e799f97cb3abb8f6dc404
ENV DEBIAN_FRONTEND=noninteractive PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git python3-venv python3-numpy python3-scipy python3-pil fonts-inter xz-utils \
      libx11-6 libxi6 libxxf86vm1 libxfixes3 libxrender1 libxkbcommon0 libsm6 libice6 libgl1 libegl1 \
 && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /opt/aro-pcb/jre && cd /opt/aro-pcb \
 && curl -fsSL -o jre.tar.gz "https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.5.1%2B2/OpenJDK25U-jre_x64_linux_hotspot_25.0.5.1_2.tar.gz" \
 && echo "$JRE_SHA256  jre.tar.gz" | sha256sum -c - \
 && tar -xzf jre.tar.gz -C jre --strip-components=1 && rm jre.tar.gz \
 && curl -fsSL -o freerouting.jar "https://github.com/freerouting/freerouting/releases/download/v2.6.0/freerouting-2.6.0.jar" \
 && echo "$FREEROUTING_SHA256  freerouting.jar" | sha256sum -c - \
 && echo 2.6.0 > freerouting.version && chmod -R a+rX /opt/aro-pcb && jre/bin/java -version

COPY --from=full /shapes/3dmodels /usr/share/kicad/3dmodels

# download.blender.org sometimes answers 403 under load: then a mirror; the checksum decides.
RUN set -eux; cd /tmp; f=Blender4.2/blender-4.2.23-linux-x64.tar.xz; ok=; \
    for base in https://download.blender.org/release https://mirrors.ocf.berkeley.edu/blender/release https://mirror.clarkson.edu/blender/release; do \
      if curl -fsSL --retry 3 --retry-all-errors --retry-delay 5 -o b.tar.xz "$base/$f" && echo "$BLENDER_SHA256  b.tar.xz" | sha256sum -c -; then ok=1; break; fi; \
    done; test -n "$ok"; mkdir -p /opt/blender; tar -xJf b.tar.xz -C /opt/blender --strip-components=1; rm b.tar.xz; \
    chmod -R a+rX /opt/blender; /opt/blender/blender -b --factory-startup --version | head -1; ls /usr/share/fonts/opentype/inter/Inter-SemiBold.otf

# In a Python of its own: it brings newer copies of packages that Debian's Python here already has.
RUN python3 -m venv /opt/aro/venv && /opt/aro/venv/bin/pip install --no-cache-dir runpod==1.12.0 && useradd -m sandbox
COPY sandbox/handler.py /opt/aro/handler.py
COPY board/image/SOURCES.md /opt/aro/SOURCES.md

RUN /opt/aro/venv/bin/python3 -c "import runpod; print(runpod.__version__)" && /usr/bin/python3 -c "import pcbnew, numpy, scipy, PIL; print(pcbnew.Version(), numpy.__version__, scipy.__version__)" && kicad-cli version
WORKDIR /tmp
# Root only for the handler, which gives every job to the unprivileged user.
CMD ["/opt/aro/venv/bin/python3", "-u", "/opt/aro/handler.py"]
