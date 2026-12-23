"""The whole way a board takes on RunPod: the job as aro-jobs sends it goes into infra/sandbox/handler.py, and the result, the
pictures and the files come back as texts. Run as root in the board image, or on a computer with the same tools and a user "sandbox".

    python3 -B infra/board/tests/machine.py pcb_runner.py design.json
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
studio = pathlib.Path(sys.argv[1]).with_name("board_studio.py").read_text()
out = handler.run_job({"mode": "repo", "files": {"pcb_runner.py": runner, "board_studio.py": studio, "design.json": design}, "timeout_seconds": 290,
                       "command": "python3 -W ignore -B pcb_runner.py design.json board 265 --pack", "keep_changes": ["board/result.json", "board/sheet.*.b64", "board/files.*.b64"]})
assert "kept" in out, out
got = out["kept"]["changes"]
assert "board/result.json" in got, out
result = json.loads(got["board/result.json"])
print(json.dumps({k: result[k] for k in ("passed", "stage", "problems", "seconds", "tools")}), {k: len(v) for k, v in got.items()}, out["duration_ms"])
assert result["passed"] and result["tools"]["Freerouting"], result["problems"]


def whole(name):
    return base64.b64decode("".join(got["board/%s.%d.b64" % (name, i)].strip() for i in range(sum(k.startswith("board/%s." % name) for k in got))))


assert whole("sheet").startswith(b"\xff\xd8\xff")
files = zipfile.ZipFile(io.BytesIO(whole("files"))).namelist()
assert {"READ ME.txt", "board.kicad_pro", "board.kicad_pcb", "board.kicad_sch", "schematic.pdf", "factory/gerbers.zip", "factory/parts.csv", "factory/positions.csv"} <= set(files), files
assert {"hero.png", "front.png", "back.png"} <= set(result["pictures"]), result["pictures"]
print("The board came back whole.")
