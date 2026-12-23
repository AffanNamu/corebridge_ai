# Programs in this image and where their source is

ARO's board machine starts these programs separately and does not change them. The ones under the GPL come with the right to their source:

| Program | Licence | Source |
|---|---|---|
| KiCad 10.0.9 | GPL-3.0-or-later | https://gitlab.com/kicad/code/kicad (tag 10.0.9); its image: https://gitlab.com/kicad/packaging/kicad-cli-docker |
| KiCad's symbols and footprints | CC BY-SA 4.0 with KiCad's exception for designs | https://gitlab.com/kicad/libraries |
| KiCad's 3D shapes of parts (some families left out) | CC BY-SA 4.0 with KiCad's exception for designs | https://gitlab.com/kicad/libraries/kicad-packages3D (tag 10.0.9) |
| Blender 4.2.23 | GPL-3.0-or-later | https://projects.blender.org/blender/blender (tag v4.2.23), https://download.blender.org/source |
| Inter | OFL-1.1 | https://github.com/rsms/inter |
| Freerouting 2.6.0 | GPL-3.0 | https://github.com/freerouting/freerouting (tag v2.6.0) |
| Eclipse Temurin 25.0.5.1+2 | GPL-2.0 with the Classpath exception | https://github.com/adoptium/temurin25-binaries (release jdk-25.0.5.1+2, with the source archive) |
| Debian packages, among them git (GPL-2.0) | each package: /usr/share/doc/<package>/copyright | https://sources.debian.org, https://snapshot.debian.org |
| NumPy, SciPy, Pillow, runpod | BSD-3-Clause, BSD-3-Clause, MIT-CMU, MIT | https://pypi.org |

If one of these addresses stops working, open an issue at https://github.com/AffanNamu/corebridge_ai and the source of the version in this image will be provided.

ARO's own files in this image: `/opt/aro/handler.py`, from https://github.com/AffanNamu/corebridge_ai (`infra/sandbox/handler.py`).
