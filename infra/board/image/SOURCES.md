# Programs in this image and where their source is

ARO's board and chip machine starts these programs separately and does not change them. The ones under the GPL come with the right to their source:

| Program | Licence | Source |
|---|---|---|
| KiCad 10.0.9 | GPL-3.0-or-later | https://gitlab.com/kicad/code/kicad (tag 10.0.9); its image: https://gitlab.com/kicad/packaging/kicad-cli-docker |
| KiCad's symbols and footprints | CC BY-SA 4.0 with KiCad's exception for designs | https://gitlab.com/kicad/libraries |
| KiCad's 3D shapes of parts (some families left out) | CC BY-SA 4.0 with KiCad's exception for designs | https://gitlab.com/kicad/libraries/kicad-packages3D (tag 10.0.9) |
| Blender 4.2.23 | GPL-3.0-or-later | https://projects.blender.org/blender/blender (tag v4.2.23), https://download.blender.org/source |
| Inter | OFL-1.1 | https://github.com/rsms/inter |
| Freerouting 2.6.0 | GPL-3.0 | https://github.com/freerouting/freerouting (tag v2.6.0) |
| Eclipse Temurin 25.0.5.1+2 | GPL-2.0 with the Classpath exception | https://github.com/adoptium/temurin25-binaries (release jdk-25.0.5.1+2, with the source archive) |
| LibreLane 3.0.19 | Apache-2.0 | https://github.com/librelane/librelane (tag 3.0.19); its image and the exact version of every program in it: flake.nix there |
| OpenROAD 2026-02-17, OpenSTA | BSD-3-Clause, GPL-3.0 | https://github.com/The-OpenROAD-Project/OpenROAD, https://github.com/parallaxsw/OpenSTA |
| Yosys 0.62 with slang | ISC | https://github.com/YosysHQ/yosys (tag v0.62), https://github.com/povik/yosys-slang |
| Magic 8.3.623 | HPND-like (its own free licence) | https://github.com/RTimothyEdwards/magic (tag 8.3.623) |
| KLayout 0.30.7 | GPL-3.0 | https://github.com/KLayout/klayout (tag v0.30.7) |
| Netgen 1.5.316 | GPL-1.0-or-later | https://github.com/RTimothyEdwards/netgen (tag 1.5.316) |
| Icarus Verilog, Verilator 5.044 | GPL-2.0-or-later; LGPL-3.0 or Artistic-2.0 | https://github.com/steveicarus/iverilog (commit gdb82380ce), https://github.com/verilator/verilator (tag v5.044) |
| Libraries the chip tools need, in /nix/store | each package: its licence in nixpkgs | https://github.com/NixOS/nixpkgs at the revision LibreLane's flake.lock names |
| SKY130 process files and cells (variant A) | Apache-2.0 | https://github.com/google/skywater-pdk, https://github.com/RTimothyEdwards/open_pdks; built files: https://github.com/fossi-foundation/ciel-releases |
| Debian packages, among them git (GPL-2.0) | each package: /usr/share/doc/<package>/copyright | https://sources.debian.org, https://snapshot.debian.org |
| NumPy, SciPy, Pillow, runpod | BSD-3-Clause, BSD-3-Clause, MIT-CMU, MIT | https://pypi.org |

If one of these addresses stops working, open an issue at https://github.com/AffanNamu/corebridge_ai and the source of the version in this image will be provided.

ARO's own files in this image: `/opt/aro/handler.py`, from https://github.com/AffanNamu/corebridge_ai (`infra/sandbox/handler.py`).
