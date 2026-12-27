"""The whole way a board or a chip takes on RunPod: the job as aro-jobs sends it goes into infra/sandbox/handler.py, and the result, the
pictures and the files come back as texts. Run as root in the board image, or on a computer with the same tools and a user "sandbox".

    python3 -B infra/board/tests/machine.py pcb_runner.py design.json      (or chip_runner.py)
"""
import base64
import importlib.util
import io
import json
import os
import pathlib
import sys
import zipfile

here = os.environ.get("ARO_HANDLER", "/opt/aro/handler.py")
spec = importlib.util.spec_from_file_location("handler", here)
handler = importlib.util.module_from_spec(spec)
spec.loader.exec_module(handler)

runner, design = (pathlib.Path(x).read_text() for x in sys.argv[1:3])
CHIP = "chip" in os.path.basename(sys.argv[1])
kind, tool, seconds = ("chip", "chip", 1500) if CHIP else ("board", "pcb", 290)
studio = pathlib.Path(sys.argv[1]).with_name(kind + "_studio.py").read_text()
out = handler.run_job({"mode": "repo", "files": {tool + "_runner.py": runner, kind + "_studio.py": studio, "design.json": design}, "timeout_seconds": seconds,
                       "command": "python3 -W ignore -B %s_runner.py design.json %s %d --pack" % (tool, kind, seconds - (60 if CHIP else 25)),
                       "keep_changes": [kind + "/result.json", kind + "/sheet.*.b64", kind + "/files.*.b64"]})
assert "kept" in out, out
got = out["kept"]["changes"]
assert kind + "/result.json" in got, out
result = json.loads(got[kind + "/result.json"])
print(json.dumps({k: result[k] for k in ("passed", "stage", "problems", "seconds", "tools")}), {k: len(v) for k, v in got.items()}, out["duration_ms"])
assert result["passed"], result["problems"]


def whole(name):
    return base64.b64decode("".join(got["%s/%s.%d.b64" % (kind, name, i)].strip() for i in range(sum(k.startswith("%s/%s." % (kind, name)) for k in got))))


assert whole("sheet").startswith(b"\xff\xd8\xff")
files = set(zipfile.ZipFile(io.BytesIO(whole("files"))).namelist())
wanted, pictures = ({"READ ME.txt", "chip.oas", "chip.gds"}, {"hero.png", "near.png", "plan.png"}) if CHIP else (
    {"READ ME.txt", "board.kicad_pro", "board.kicad_pcb", "board.kicad_sch", "schematic.pdf", "factory/gerbers.zip", "factory/parts.csv", "factory/positions.csv"}, {"hero.png", "front.png", "back.png"})
assert CHIP or result["tools"]["Freerouting"], result["tools"]
assert wanted <= files, files
assert pictures <= set(result["pictures"]), result["pictures"]
print("The %s came back whole." % kind)
