"""Installs ARO's chip tools into the sandbox image: python fetch_eda.py <folder>

They come from one pinned release of OSS CAD Suite (YosysHQ), whose SHA-256 is checked before anything is unpacked. The suite is
2.2 GB; only what supabase/functions/_shared/electronics/eda_runner.py uses is kept, about 0.4 GB:

  Icarus Verilog (GPL-2.0-or-later)   simulation                  Verilator (LGPL-3.0 or Artistic-2.0)  code check, second simulation
  Yosys, SymbiYosys (ISC)             synthesis and proofs        yosys-slang (ISC, slang is MIT)       reads SystemVerilog
  ABC (MIT-like), Yices 2 (GPL-3.0)   the proof engines           nextpnr (ISC), Project Trellis (ISC)  place and route for the ECP5 FPGA
  Graphviz dot (EPL)                  the block diagram

All of them run as separate programs. Their licence texts stay in <folder>/license; the sources are linked from
https://github.com/YosysHQ/oss-cad-suite-build at the release below.
"""
import hashlib
import os
import re
import sys
import tarfile
import tempfile
import time
import urllib.request

RELEASE = "2026-12-22"
SHA256 = "6a023ae68253755925c649da558f60a2ec11c975f95d70f2430b51f2aae6cf07"
URL = "https://github.com/YosysHQ/oss-cad-suite-build/releases/download/%s/oss-cad-suite-linux-x64-%s.tgz" % (RELEASE, RELEASE.replace("-", ""))

PROGRAMS = "yosys yosys-abc yosys-smtbmc yosys-witness yosys-config sby iverilog vvp verilator verilator_bin verilator_coverage verilator_coverage_bin nextpnr-ecp5 yices yices-smt2 dot tabbypy3".split()
KEEP = re.compile(r"^(?:%s)" % "|".join([
    r"(?:bin|libexec|py3bin)/(?:%s|python3[\w.]*|ivlpp|ivl)$" % "|".join(map(re.escape, PROGRAMS)),
    r"lib/ivl/", r"share/(?:yosys|verilator|graphviz|fontconfig)/", r"etc/", r"license/", r"VERSION$", r"lib/graphviz/",
    r"lib/python3\.11/(?!test/|site-packages/|config-|idlelib/|tkinter/|ensurepip/|lib2to3/|turtledemo/)",
    r"lib/python3\.11/site-packages/(?:click|yaml|_yaml|json5|packaging)\b",
    r"lib/yosys-abc$", r"lib/[^/]+\.so[\w.]*$",
]))
# Large libraries that only the suite's windows and other tools need.
DROP = re.compile(r"^lib/(?:libLLVM|libgallium|libghdl|libclang|libboost_python|libQt6(?!Core|Gui|Widgets|OpenGL|DBus))|\.a$|/__pycache__/")


def main(folder: str) -> None:
    os.makedirs(folder, exist_ok=True)
    with tempfile.NamedTemporaryFile(suffix=".tgz") as f:
        for wait in (5, 20, 60, 0):  # GitHub is sometimes out of reach for a moment
            seen = hashlib.sha256()
            f.seek(0)
            f.truncate()
            try:
                with urllib.request.urlopen(URL, timeout=300) as r:
                    while block := r.read(1 << 20):
                        seen.update(block)
                        f.write(block)
                break
            except OSError as err:
                if not wait:
                    raise
                print("%s; trying again in %d s" % (err, wait), flush=True)
                time.sleep(wait)
        f.flush()
        if seen.hexdigest() != SHA256:
            raise SystemExit("the download is not the pinned release: " + seen.hexdigest())
        size = 0
        with tarfile.open(f.name) as t:
            for m in t:
                name = m.name.removeprefix("./").removeprefix("oss-cad-suite/")
                if KEEP.match(name) and not DROP.search(name):
                    m.name = name
                    size += m.size
                    t.extract(m, folder, filter="tar")
    with open(os.path.join(folder, "SOURCE.txt"), "w") as f:
        f.write("Parts of OSS CAD Suite %s\n%s\nSHA-256 %s\nSources: https://github.com/YosysHQ/oss-cad-suite-build/tree/%s\n" % (RELEASE, URL, SHA256, RELEASE))
    print("chip tools: %.0f MB in %s" % (size / 1e6, folder))


if __name__ == "__main__":
    main(sys.argv[1])
