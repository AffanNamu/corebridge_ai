"""The chip tools for real (docs/CHIP_LAYOUT.md): a small design drawn from code to silicon, and then damaged in ways that every check has
to notice. A check that finds nothing in a spoiled chip would be worth nothing.

    python3 -B infra/board/tests/chip.py chip_runner.py infra/board/examples/mac_pe.json [folder of a finished run]
"""
import glob
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

os.environ["ARO_CHIP_KEEP"] = "1"
sys.path.insert(0, os.path.dirname(os.path.abspath(sys.argv[1])))
import chip_runner as chip  # noqa: E402

design = json.load(open(sys.argv[2]))
top, bad = design["top"], []


def check(name, ok, more=""):
    print(("ok    " if ok else "FAILED"), name, "" if ok else more, flush=True)
    if not ok:
        bad.append(name)


def small(d, seconds=100):
    folder = tempfile.mkdtemp()
    return chip.make(d, folder, lambda: seconds)


# 1. Code that can't be right is refused with the tool's own words, before anything is drawn.
wrong = small({**design, "files": {"mac_pe.sv": design["files"]["mac_pe.sv"].replace("endmodule", "always_ff @(posedge clk) nothing <= 1;\nendmodule")}})
check("unknown name in the code", not wrong["passed"] and wrong["stage"] == "synthesis" and "nothing" in " ".join(wrong["problems"]), wrong["problems"])
chip.MOST_CELLS, most = 100, chip.MOST_CELLS
large = small(design)
chip.MOST_CELLS = most
check("too large for the tool", not large["passed"] and "takes up to 100" in " ".join(large["problems"]), large["problems"])

started = small({**design, "files": {"mac_pe.sv": re.sub(r"(output logic signed \[ACC_W-1:0\]\s+acc)\b|(endmodule)", lambda m: m.group(0) if m.group(1) else "logic s = 1'b1;\nalways_ff @(posedge clk) s <= valid_in;\nendmodule", design["files"]["mac_pe.sv"])}})
check("a start value, which silicon doesn't have", not started["passed"] and "a value to start with" in " ".join(started["problems"]), started["problems"])
half = {"top": "divided", "clock": "clk", "mhz": 50, "files": {
    "part.sv": "module part(input logic clk, input logic rst_n, input logic [15:0] a, output logic [15:0] q);\n  always_ff @(posedge clk or negedge rst_n) if (!rst_n) q <= '0; else q <= q + a;\nendmodule\n",
    "divided.sv": "module divided(input logic clk, input logic rst_n, input logic [15:0] a, output logic [15:0] q);\n  logic half;\n  always_ff @(posedge clk or negedge rst_n) if (!rst_n) half <= 1'b0; else half <= !half;\n  part u(.clk(half), .rst_n, .a, .q);\nendmodule\n"}}
inner = small({**design, **half})
check("a clock made inside the design", not inner["passed"] and "is made inside the design" in " ".join(inner["problems"]), inner["problems"])

# 2. The good design becomes silicon.
if len(sys.argv) > 3:
    folder = sys.argv[3]
    good = json.load(open(folder + "/result.json"))
else:
    folder = tempfile.mkdtemp()
    good = chip.main(sys.argv[2], folder, 900, True)
print(json.dumps(good)[:1500])
check("the design is drawn", good["passed"] and good["stage"] == "done" and len(good["checks"]) == 9 and all(c["faults"] == 0 for c in good["checks"]), good["problems"])
check("its own tests pass on the finished gates", good["gates"]["passed"] and good["gates"]["good"] >= 5, good.get("gates"))
check("the speed is measured slow, usual and fast", set(good["speeds"]) == {"slow", "usual", "fast"} and good["speeds"]["slow"]["mhz"] < good["speeds"]["usual"]["mhz"] < good["speeds"]["fast"]["mhz"], good["speeds"])
check("the silicon is proven to be the code", good["same"]["settled"] and good["same"]["same"], good.get("same"))
check("page and package", all(os.path.getsize("%s/%s" % (folder, f)) > 50_000 for f in ("sheet.jpg", "files.zip")) and len(good["pictures"]) == 3, good["pictures"])


def spoiled(name, kind, edit, step, *metrics):
    """A copy of the finished run in which one file of a step's input is damaged; then that step alone runs again."""
    copy = tempfile.mkdtemp() + "/chip"
    shutil.copytree(folder, copy)
    state = pathlib.Path(glob.glob("%s/runs/run/*-%s/state_in.json" % (copy, step.lower().replace(".", "-")))[0])
    s = json.loads(state.read_text())
    path = pathlib.Path(s[kind].replace(os.path.abspath(folder), copy))
    edit(path)
    s[kind] = str(path)
    # What went into the run stays the same but for this one file.
    before = sorted(glob.glob(copy + "/runs/run/*/state_out.json"), key=lambda p: int(p.split("/")[-2].split("-")[0]))
    start = int(state.parent.name.split("-")[0])
    for p in before:
        if int(p.split("/")[-2].split("-")[0]) >= start:
            shutil.rmtree(os.path.dirname(p))
    s["metrics"] = {k: v for k, v in s["metrics"].items() if k not in metrics}
    for p in before:
        if os.path.exists(p):
            pathlib.Path(p).write_text(json.dumps(s))
    code, log = chip.lane(copy, json.load(open(copy + "/config.json")), 300, "spoiled.log", first=step, last=step)
    m = chip.state(copy)
    found = [m.get(x) for x in metrics]
    check(name, code == 0 and any(isinstance(x, (int, float)) and x > 0 for x in found), (code, found, log[-600:]))
    print("      ", dict(zip(metrics, found)))
    shutil.rmtree(os.path.dirname(copy))


def strip(path):
    """A strip of metal 1, thinner than the factory can make, in an empty corner."""
    code = "import klayout.db as k; l=k.Layout(); l.read(%r); c=l.top_cell(); u=l.dbu; b=c.bbox(); c.shapes(l.layer(68,20)).insert(k.Box(b.left+round(1/u), b.bottom+round(1/u), b.left+round(3/u), b.bottom+round(1.05/u))); l.write(%r)" % (str(path), str(path))
    out = subprocess.run(["python3", "-c", code], env=chip.tools_env(), capture_output=True, text=True)
    assert out.returncode == 0, out.stderr


def other(path):
    """One gate becomes another kind in the circuit."""
    text = path.read_text()
    path.write_text(re.sub(r"sky130_fd_sc_hd__nand2_(\d+)", r"sky130_fd_sc_hd__nor2_\1", text, count=1))


# 3. Damage that the checks have to see.
spoiled("a strip of metal too thin to make: KLayout sees it", "gds", strip, "KLayout.DRC", "klayout__drc_error__count")
spoiled("the drawing of one program changed: the comparison sees it", "klayout_gds", strip, "KLayout.XOR", "design__xor_difference__count")
spoiled("another gate in the circuit than in the silicon: Netgen sees it", "pnl", other, "Netgen.LVS", "design__lvs_error__count")

# 4. The design's own tests see a gate that does the wrong thing.
gates = pathlib.Path(folder, "runs/run/final/nl/%s.nl.v" % top)
kept = gates.read_text()
gates.write_text(re.sub(r"sky130_fd_sc_hd__nand2_(\d+)", r"sky130_fd_sc_hd__nor2_\1", kept, count=1))
assert gates.read_text() != kept
r = chip.again(design, folder, 100)
gates.write_text(kept)
check("one wrong gate: the tests see it", r["run"] and not r["passed"], r)
code = chip.logic(folder, "code", "plugin -i slang; read_slang --top %s %s" % (top, " ".join("rtl/" + n for n in design["files"])), top, 60)
gates.write_text(re.sub(r"sky130_fd_sc_hd__nand2_(\d+)", r"sky130_fd_sc_hd__nor2_\1", kept, count=1))
s = chip.same(design, folder, code, 60)
gates.write_text(kept)
check("one wrong gate: the proof sees it", s["settled"] and not s["same"], s)
s = chip.same(design, folder, code, 60)
check("the gates as they were: proven to be the code", s["settled"] and s["same"] and s["matched"] == s["registers"], s)
check("the gates as they were: the tests pass", chip.again(design, folder, 100)["passed"])

# 5. A number that is missing is not a zero.
m = chip.state(folder)
check("all nine numbers are there", all(v == 0 for _, v, _ in chip.verdict(m, True)), chip.verdict(m, True))
check("no number, no pass", all(v is None for _, v, _ in chip.verdict({}, True)), chip.verdict({}, True))

print("%d failed" % len(bad) if bad else "All good.")
sys.exit(bool(bad))
