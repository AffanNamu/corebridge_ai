"""ARO's chip layout tool (docs/CHIP_LAYOUT.md): a tested Verilog design in, drawn silicon out, with the checks a chip factory asks for.

    python3 chip_runner.py design.json folder [seconds] [--pack]

LibreLane (OpenROAD, Yosys, Magic, KLayout, Netgen) turns the code into cells of the open SKY130 process, places and connects them, and
measures the result. This file chooses size and speed, reads every verdict itself, runs the design's own tests on the gates of the finished
chip, and packs the files. Nothing is passed because a tool ended without an error: each number has to be there and has to be right.

design.json: title, top, clock (port name or null), mhz, files {name.sv: code}, bench {top, file: code} (the tests, optional)."""
import base64
import json
import math
import os
import pathlib
import re
import shutil
import signal
import subprocess
import sys
import time
import zipfile

HOME = os.environ.get("ARO_CHIP_HOME", "/opt/aro-chip")
PDK = "sky130A"
BLENDER = os.environ.get("ARO_BLENDER", "/opt/blender/blender")
FONTS = "/usr/share/fonts/opentype/inter"
HERE = os.path.dirname(os.path.abspath(__file__))
MOST_CELLS = int(os.environ.get("ARO_CHIP_CELLS", "25000"))
CORES = max(1, min(8, len(os.sched_getaffinity(0))))
START = time.time()
# Slow, usual and fast silicon; each with thin, usual and thick wires. A chip has to work in all nine.
WEATHER = {"slow": "ss_100C_1v60", "usual": "tt_025C_1v80", "fast": "ff_n40C_1v95"}
WIRES = ("nom", "min", "max")


def tools_env() -> dict:
    read = lambda f: pathlib.Path(HOME, f).read_text().strip() if os.path.exists(HOME + "/" + f) else ""  # noqa: E731
    return {"PATH": read("path") + ":/usr/bin:/bin", "NIX_PYTHONPATH": read("pythonpath"), "HOME": os.environ.get("HOME") or "/tmp", "TMPDIR": os.environ.get("TMPDIR", "/tmp"),
            "LC_ALL": "C.UTF-8", "PYTHONDONTWRITEBYTECODE": "1", "COLUMNS": "200", "NO_COLOR": "1"}


def run(args: list, seconds: float, cwd=None, log=None, env=None):
    """(exit code or None when the time was up, output). The whole family of processes ends with it."""
    with open(log or os.devnull, "wb") as f:
        p = subprocess.Popen(args, cwd=cwd, env=env or tools_env(), stdin=subprocess.DEVNULL, stdout=f if log else subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            out, _ = p.communicate(timeout=max(1, seconds))
            code = p.returncode
        except subprocess.TimeoutExpired:
            os.killpg(p.pid, signal.SIGKILL)
            out, _ = p.communicate()
            code = None
    return code, pathlib.Path(log).read_text(errors="replace") if log else (out or b"").decode(errors="replace")


# ---------------------------------------------------------------------------------------------------------------- the shapes (KLayout's Python)
LAYERS = {"poly": (66, 20), "li1": (67, 20), "met1": (68, 20), "met2": (69, 20), "met3": (70, 20), "met4": (71, 20), "met5": (72, 20)}
PLUGS = {"licon": (66, 44), "mcon": (67, 44), "via": (68, 44), "via2": (69, 44), "via3": (70, 44), "via4": (71, 44)}
SILICON = {"diff": (65, 20), "tap": (65, 44)}


def kind(cell: str) -> str:
    """What a cell of the library does, by its name."""
    b = re.sub(r"_\d+$", "", cell.split("__")[-1])
    if re.match(r"(df|sdf|edf|dl[rx])", b):
        return "register"
    if re.match(r"(fill|decap|tap|diode|macro_sparecell)", b):
        return "fill"
    if re.match(r"(clkbuf|clkinv|clkdly|buf|inv|dly|dlymetal|bufbuf|bufinv|probe)", b):
        return "buffer"
    if re.match(r"(fa|fah|ha|xor|xnor|maj)", b):
        return "arithmetic"
    return "logic"


def shapes(gds: str, folder: str, wide: int) -> None:
    """The finished layout for the pictures: how much of each point every layer covers, all cells, and one small window in full."""
    import klayout.db as db
    ly = db.Layout()
    ly.read(gds)
    o = db.SaveLayoutOptions()
    o.format, o.oasis_compression_level, o.oasis_write_cblocks = "OASIS", 10, True
    ly.write(folder + "/chip.oas", o)
    top, u = ly.top_cell(), ly.dbu
    box = top.dbbox()

    def region(layer, clip=None):
        i = ly.find_layer(*layer)
        if i is None:
            return db.Region()
        return db.Region(top.begin_shapes_rec(i) if clip is None else top.begin_shapes_rec_touching(i, clip)).merged()

    step = max(1, round(box.width() / u / wide))
    nx, ny, full = int(box.width() / u / step), int(box.height() / u / step), step * step
    for n, layer in LAYERS.items():
        rows = region(layer).rasterize(db.Point(round(box.left / u), round(box.bottom / u)), db.Vector(step, step), nx, ny)
        with open("%s/%s.pgm" % (folder, n), "wb") as f:
            f.write(b"P5 %d %d 255\n" % (nx, ny))
            for row in reversed(rows):
                f.write(bytes(min(255, int(255 * v / full)) for v in row))
    cells = []
    for i in top.each_inst():
        if "sky130" in i.cell.name:
            b = i.dbbox()
            cells.append((kind(i.cell.name), round(b.left - box.left, 2), round(b.bottom - box.bottom, 2), round(b.right - box.left, 2), round(b.top - box.bottom, 2)))
    # The close-up: where the two top metals meet, nearest to the middle, else the middle.
    c, crossing = box.center(), region(LAYERS["met5"]) & region(LAYERS["met4"])
    best = min((p.bbox().to_dtype(u).center() for p in crossing.each()), key=lambda q: q.distance(c), default=c)
    w, h = min(34., box.width()), min(24., box.height())
    left, low = (min(max(a, lo), hi - s) for a, lo, hi, s in ((best.x - w * .42, box.left, box.right, w), (best.y - h * .62, box.bottom, box.top, h)))
    clip = db.DBox(left, low, left + w, low + h).to_itype(u)
    near = {n: [[(round(q.x * u - left, 3), round(q.y * u - low, 3)) for q in p.resolved_holes().each_point_hull()] for p in (region(layer, clip) & db.Region(clip)).each()]
            for n, layer in {**SILICON, **LAYERS, **PLUGS}.items()}
    with open(folder + "/chip.json", "w") as f:
        json.dump({"die": [box.width(), box.height()], "cells": cells, "window": [w, h], "near": near}, f)


# ---------------------------------------------------------------------------------------------------------------- the layout
def settings(d: dict, period: float, side: list, density: int) -> dict:
    return {
        "DESIGN_NAME": d["top"], "VERILOG_FILES": ["dir::rtl/" + n for n in d["files"]], "USE_SLANG": True,
        "CLOCK_PORT": d.get("clock") or None, "CLOCK_PERIOD": period, "FP_SIZING": "absolute", "DIE_AREA": [0, 0, *side], "PL_TARGET_DENSITY_PCT": density,
        # More room than usual against paths that are too fast: a slower clock can't cure those later.
        "PL_RESIZER_HOLD_SLACK_MARGIN": .2, "GRT_RESIZER_HOLD_SLACK_MARGIN": .15,
        # The tools repair weak lines as they are in usual silicon. In slow silicon the same gates drive about a third less, so they repair with that much to spare.
        "DESIGN_REPAIR_MAX_SLEW_PCT": 45, "DESIGN_REPAIR_MAX_CAP_PCT": 45,
        "DRT_THREADS": CORES, "KLAYOUT_DRC_THREADS": CORES, "KLAYOUT_XOR_THREADS": CORES,
        "RUN_KLAYOUT_STREAMOUT": True,
    }


def lane(folder: str, config: dict, seconds: float, log: str, first=None, last=None):
    with open(folder + "/config.json", "w") as f:
        json.dump(config, f, indent=1)
    args = ["librelane", "--manual-pdk", "--pdk-root", HOME + "/pdk", "--pdk", PDK, "--run-tag", "run"]
    args += ["--from", first] if first else ["--overwrite"]
    args += ["--to", last] if last else []
    return run(args + ["config.json"], seconds, cwd=folder, log="%s/%s" % (folder, log))


def state(folder: str, step: str = "") -> dict:
    """The numbers after a step, or the last ones there are."""
    done = sorted(pathlib.Path(folder, "runs/run").glob("*%s*/state_out.json" % step), key=lambda p: int(p.parent.name.split("-")[0]))
    for p in reversed(done):
        try:
            return json.loads(p.read_text())["metrics"]
        except (ValueError, KeyError):
            continue
    return {}


def broken(log: str) -> str:
    """The tool's own words about what went wrong."""
    lines = [re.sub(r"^\[[\d:]+\]\s*", "", x).strip() for x in log.splitlines()]
    errors = [x for x in lines if re.search(r"\bERROR\b|%Error|\berror:", x) and "errors: 0" not in x]
    return re.sub(r"\s+", " ", " ".join(errors[:3]))[:600]


def verdict(m: dict, clocked: bool) -> list:
    """(name, faults or None when the check gave no number, what it means). The factory's checks."""
    n = lambda *k: None if any(m.get(x) is None for x in k) else int(sum(m[x] for x in k))  # noqa: E731
    out = [
        ("drc", n("magic__drc_error__count", "klayout__drc_error__count", "route__drc_errors"), "places that break the factory's drawing rules (Magic, KLayout and the router)"),
        ("lvs", n("design__lvs_error__count"), "differences between the drawn silicon and the circuit (Netgen)"),
        ("antenna", n("antenna__violating__nets"), "wires that could damage a gate while the chip is made"),
        ("xor", n("design__xor_difference__count"), "differences between the drawings of two independent programs"),
        ("pins", n("design__critical_disconnected_pin__count"), "pins without a connection"),
        ("load", n("design__max_cap_violation__count"), "gates that drive too much"),
        ("edges", n("design__max_slew_violation__count"), "signals that change too slowly for the cells"),
    ]
    if clocked:
        out += [("setup", n("timing__setup_vio__count"), "paths that are too slow for the clock"), ("hold", n("timing__hold_vio__count"), "paths that are too fast for the clock")]
    return out


def speeds(m: dict, period: float) -> dict:
    """The spare time in each kind of silicon, with the worst wires, in nanoseconds."""
    out = {}
    for name, corner in WEATHER.items():
        s = [m.get("timing__setup__ws__corner:%s_%s" % (w, corner)) for w in WIRES]
        h = [m.get("timing__hold__ws__corner:%s_%s" % (w, corner)) for w in WIRES]
        if all(isinstance(x, (int, float)) and abs(x) < 1e6 for x in s + h):
            out[name] = {"setup": round(min(s), 3), "hold": round(min(h), 3), "mhz": round(1000 / max(.01, period - min(s)), 1)}
    return out


def again(d: dict, folder: str, seconds: float) -> dict:
    """The design's own tests, run on the gates of the finished chip."""
    b, lib = d.get("bench") or {}, HOME + "/pdk/%s/libs.ref/sky130_fd_sc_hd/verilog/" % PDK
    if not b.get("code"):
        return {"run": False, "why": "no test bench came with the design"}
    pathlib.Path(folder, "bench.sv").write_text(b["code"])
    nets = "%s/runs/run/final/nl/%s.nl.v" % (folder, d["top"])
    code, log = run(["iverilog", "-g2012", "-DFUNCTIONAL", "-DUNIT_DELAY=#1", "-s", b["top"], "-o", "gates.vvp", nets, lib + "primitives.v", lib + "sky130_fd_sc_hd.v", "bench.sv"], 90, cwd=folder)
    if code != 0:
        return {"run": False, "why": "the test bench can't be used with the finished gates (it changes a parameter of the top module, or reads an inner signal)", "log": log[-600:]}
    code, log = run(["vvp", "-N", "gates.vvp"], seconds, cwd=folder)
    good, bad = len(re.findall(r"^ARO_CHECK PASS", log, re.M)), re.findall(r"^ARO_CHECK FAIL (.*)", log, re.M)
    return {"run": True, "passed": code == 0 and good > 0 and not bad and "ARO_END" in log, "good": good, "bad": [x.strip()[:160] for x in bad[:8]], "ended": "ARO_END" in log, "in_time": code is not None}


# ---------------------------------------------------------------------------------------------------------------- code and silicon, compared by proof
LIB = "/pdk/%s/libs.ref/sky130_fd_sc_hd/lib/sky130_fd_sc_hd__tt_025C_1v80.lib"
# State machines get other numbers for their states when they become silicon, and a sum of products becomes one block of adders. The code gets
# the same here, by the same program (fsm, alumacc), else no register would match and no multiplier could be compared in reasonable time.
# So the proof covers everything after that; the design's own tests on the finished gates cover all of it, for the cases they try.
PLAIN = "hierarchy -top %s; proc; flatten; opt_expr; opt_clean; opt -nodffe -nosdff; fsm; opt; wreduce; peepopt; opt_clean; alumacc; share; opt; memory -nomap; opt_clean; memory_map; opt -full; dffunmap; simplemap; techmap; simplemap; dffunmap; aigmap; opt_clean; write_json %s"


def logic(folder: str, name: str, read: str, top: str, seconds: float):
    """A design as nothing but ANDs, inverters and registers: {ports, bits: {bit: its names}, gates, registers [(D, clock, kind, Q, reset)], other}.
    The kind is the edge of the clock and, with a reset that needs no clock, its level and the value it leaves: "P", "PN0"."""
    code, log = run(["yosys", "-q", "-p", read + "; " + PLAIN % (top, name + ".json")], seconds, cwd=folder)
    if code != 0:
        return None
    m = json.loads(pathlib.Path(folder, name + ".json").read_text())["modules"][top]
    names, gates, registers, other = {}, [], [], []
    for n, w in m["netnames"].items():
        at = w.get("offset", 0)
        for i, b in enumerate(w["bits"]):
            # A bus is one name with many bits in the code, and many names in the netlist: "q", bit 3, and "q[3]". One bit may go without its [0].
            names.setdefault(b, set()).update([n, n + "[0]"] if len(w["bits"]) == 1 else ["%s[%d]" % (n, i + at)])
    for n, c in m["cells"].items():
        q = {k: v[0] for k, v in c["connections"].items() if v}
        if c["type"] in ("$_AND_", "$_NOT_"):
            gates.append((q["Y"], q["A"], q.get("B")))
        elif re.fullmatch(r"\$_DFF_[PN]([PN][01])?_", c["type"]):
            registers.append((q["D"], q["C"], c["type"][6:-1], q["Q"], q.get("R")))
        elif c["type"] != "$scopeinfo":
            other.append(c["type"])
    ports = {"%s[%d]" % (n, i): (w["direction"], b) for n, w in m["ports"].items() for i, b in enumerate(w["bits"])}
    return {"ports": ports, "names": names, "gates": gates, "registers": registers, "other": sorted(set(other))}


def start_values(folder: str, read: str, top: str) -> list:
    """What the code gives a value before the first clock (logic [3:0] n = 3). An FPGA loads that; in silicon the register wakes up with anything."""
    code, _ = run(["yosys", "-q", "-p", read + "; hierarchy -top %s; proc; flatten; memory_collect; write_json start.json" % top], 60, cwd=folder)
    if code != 0:
        return []
    m = json.loads(pathlib.Path(folder, "start.json").read_text())["modules"][top]
    held = {b for c in m["cells"].values() if "Q" in c["connections"] for b in c["connections"]["Q"]}
    out = {n for n, w in m["netnames"].items() if "$" not in n and re.search("[01]", str(w["attributes"].get("init", ""))) and held & set(w["bits"])}
    out |= {str(c["parameters"].get("MEMID", "a memory")).lstrip("\\") for c in m["cells"].values()
            if c["type"] == "$mem_v2" and re.search("[01]", str(c["parameters"].get("INIT", ""))) and c["connections"].get("WR_EN")}
    return sorted(out)


def own_clocks(d: dict, g: dict) -> list:
    """Registers whose clock is made inside the chip. The speed is measured from the one clock at the edge: what hangs on another one would
    be measured wrongly and still be called good. The name of a port says nothing about it (.clk(half)), so the wires are followed."""
    clock = {b for n, (way, b) in g["ports"].items() if way == "input" and n == "%s[0]" % d.get("clock")}
    lost = {}
    for _, c, _, _, _ in g["registers"]:
        if c not in clock:
            lost[c] = lost.get(c, 0) + 1
    return [(min((x for x in g["names"].get(c, ()) if "$" not in x and not x.endswith("[0]")), key=len, default="a signal without a name"), n) for c, n in lost.items()]


def blif(g: dict, state: dict, chosen: dict, folder: str, name: str, inputs: list, outputs: list) -> None:
    """The logic between the registers. What a register holds comes in, what it takes next goes out, under the same names on both sides."""
    held = {r[3]: "s%d" % state[i] for i, r in enumerate(g["registers"])}
    given = {b: n for n, (way, b) in g["ports"].items() if way == "input"}
    of = lambda b: held.get(b) or given.get(b) or ("zero" if b in ("0", "x", "z") else "one" if b == "1" else "n%s" % b)  # noqa: E731
    lines = [".model m", ".inputs " + " ".join(inputs), ".outputs " + " ".join(outputs), ".names zero", ".names one", "1"]
    for y, a, b in g["gates"]:
        lines += [".names %s n%s" % (of(a), y), "0 1"] if b is None else [".names %s %s n%s" % (of(a), of(b), y), "11 1"]
    out = {"o_" + n: b for n, (way, b) in g["ports"].items() if way != "input"}
    for j, i in chosen.items():
        out["d%d" % j], out["r%d" % j] = g["registers"][i][0], g["registers"][i][4]
    # A reset that needs no clock has to be the same too; which level it acts at is part of the register's kind.
    lines += [x for n in outputs for x in (".names %s %s" % (of(out[n]), n), "1 1")]
    pathlib.Path(folder, name).write_text("\n".join(lines + [".end", ""]))


def twins(g: dict, pairs: dict, lost: list) -> None:
    """Registers that always hold what another one holds are left out of the silicon. This finds which one that could be: all registers start
    in one group, and a group is split as long as the logic in front of its members differs. It is only a guess, and the proof looks at each."""
    gate = {y: (a, b) for y, a, b in g["gates"]}
    group, many = [r[2] for r in g["registers"]], 0
    while lost and len(set(group)) > many:
        many, seen = len(set(group)), {}
        known = lambda *k: seen.setdefault(k, len(seen))  # noqa: E731
        no, yes, inverse = known("0"), known("1"), {}
        inverse.update({no: yes, yes: no})
        held = {None: -1, "0": no, "x": no, "z": no, "1": yes, **{r[3]: known("s", group[i]) for i, r in enumerate(g["registers"])}}
        for bit in [x for r in g["registers"] for x in (r[0], r[4])]:
            todo = [bit]
            while todo:
                b = todo.pop()
                if b in held:
                    continue
                if b not in gate:
                    held[b] = known("in", b)
                    continue
                more = [x for x in gate[b] if x not in held]
                if more:
                    todo += [b, *more]
                    continue
                x, y = (held[q] for q in gate[b])
                if gate[b][1] is None:
                    if x not in inverse:
                        inverse[x] = known("not", x)
                        inverse[inverse[x]] = x
                    held[b] = inverse[x]
                else:
                    held[b] = no if no in (x, y) or inverse.get(x) == y else y if x == yes else x if y in (yes, x) else known("and", min(x, y), max(x, y))
        group = [known("r", group[i], held[r[0]], held[r[4]]) for i, r in enumerate(g["registers"])]
    there = {group[i]: j for i, j in pairs.items()}
    pairs.update({i: there[group[i]] for i in lost if group[i] in there})
    lost[:] = [i for i in lost if i not in pairs]


def same(d: dict, folder: str, code: dict, seconds: float) -> dict:
    """Is the finished netlist the code, for every input and every state? Tests can only try some. Each register of the code is found in the
    silicon by its name; then every register must take the same next value and every output be the same (Yosys, ABC). What can't be settled is said."""
    if not code:
        return {"settled": False, "why": "the code could not be read for it"}
    begun, folder = time.time(), os.path.abspath(folder)
    left = lambda: seconds - (time.time() - begun)  # noqa: E731
    nets = "%s/runs/run/final/nl/%s.nl.v" % (folder, d["top"])
    chip = logic(folder, "silicon", "read_liberty -ignore_miss_func -overwrite %s; read_verilog %s" % (HOME + LIB % PDK, nets), d["top"], min(120, left()))
    if not chip:
        return {"settled": False, "why": "the netlist could not be read for it"}
    if code["other"] or chip["other"]:
        return {"settled": False, "why": "it holds parts this proof can't take apart (%s)" % ", ".join((code["other"] + chip["other"])[:4])}
    if {k: v[0] for k, v in code["ports"].items()} != {k: v[0] for k, v in chip["ports"].items()}:
        return {"settled": True, "same": False, "where": ["the pins are not the same"]}
    where = {n: i for i, x in enumerate(chip["registers"]) for n in chip["names"].get(x[3], ())}
    called = lambda i: min((n for n in code["names"].get(code["registers"][i][3], ()) if "$" not in n), key=len, default="a register without a name")  # noqa: E731
    pairs, lost = {}, []
    for i, (_, _, sort, q, _) in enumerate(code["registers"]):
        mine = {where[n] for n in code["names"].get(q, ()) if n in where}
        if len(mine) == 1:
            pairs[i] = min(mine)
            if chip["registers"][min(mine)][2] != sort:
                return {"settled": True, "same": False, "where": ["the clock edge or the reset of " + called(i)]}
        else:
            lost.append(i)
    twins(code, pairs, lost)
    r = {"registers": len(code["registers"]), "matched": len(pairs)}
    if lost or len(set(pairs.values())) != len(chip["registers"]):
        return {**r, "settled": True, "same": False, "where": ["%s is missing in the silicon" % called(i) for i in lost[:3]] or ["the silicon has registers that the code does not have"]}
    # Two registers of the code that always hold the same may be one in the silicon: both then have to take what that one takes.
    first = {}
    for i, j in pairs.items():
        first.setdefault(j, []).append(i)
    inputs = [n for n, (way, _) in code["ports"].items() if way == "input"] + ["s%d" % j for j in sorted(first)]
    outs = ["o_" + n for n, (way, _) in code["ports"].items() if way != "input"] + ["d%d" % j for j in sorted(first)] + ["r%d" % j for j in sorted(first) if chip["registers"][j][4] is not None]
    blif(chip, {j: j for j in first}, {j: j for j in first}, folder, "silicon.blif", inputs, outs)
    for turn in range(max(len(v) for v in first.values()) if first else 1):
        # All registers of the code hold what their partners hold; each turn looks at the next one of those that share a partner.
        blif(code, pairs, {j: v[turn % len(v)] for j, v in first.items()}, folder, "code.blif", inputs, outs)
        done, log = run(["yosys-abc", "-c", "cec -n -T %d code.blif silicon.blif" % max(5, left())], left() + 5, cwd=folder)
        if re.search(r"NOT EQUIVALENT", log):
            unsure = any("x" in (a, b) for _, a, b in code["gates"]) or any("x" in (x[0], x[4]) for x in code["registers"]) or any(b == "x" for _, b in code["ports"].values())
            bad = [outs[int(n)] for n in re.findall(r"\bpo(\d+)\b", " ".join(re.findall(r"Verification failed.*", log))) if int(n) < len(outs)][:3]
            bad = [n[2:] if n.startswith("o_") else "what %s takes next" % called(first[int(n[1:])][0]) for n in bad]
            if unsure:
                return {**r, "settled": False, "why": "the code leaves some values open, and the silicon chose them"}
            return {**r, "settled": True, "same": False, "where": bad or ["see the log"], "log": log[-600:]}
        if "Networks are equivalent" not in log:
            return {**r, "settled": False, "why": "the proof took too long"}
    return {**r, "settled": True, "same": True, "seconds": round(time.time() - begun, 1)}


def sizes(m: dict, pins: int, density: int) -> list:
    """The chip's sides: room for the cells, for the pins at its edge, and for the power lines."""
    side = max(math.sqrt(m["design__instance__area"] / (density / 100 * .86)) + 12, pins / 4 * 1.45 + 24, 90)
    return [math.ceil(side / 5) * 5] * 2


def measure(d: dict, folder: str, side: list, density: int, period: float, m: dict, seconds: float):
    """The finished silicon once more, against the limits of the cells themselves (the tools aim at half of the time an edge may take), and at
    a clock it can follow: what is a little too slow for the clock aimed at is a good chip for a slower one."""
    slack = m.get("timing__setup__ws")
    if d.get("clock") and isinstance(slack, (int, float)) and slack < 0:
        period = math.ceil((period - slack) * 1.02 * 10) / 10
    step = "OpenROAD.STAPostPNR"
    code, _ = lane(folder, {**settings(d, period, side, density + 8), "MAX_TRANSITION_CONSTRAINT": 1.5}, seconds, "measure.log", first=step, last=step)
    pathlib.Path(folder, "config.json").write_text(json.dumps(settings(d, period, side, density + 8), indent=1))  # for the user: the layout's, not the measuring one's
    return code, period, state(folder)


def make(d: dict, folder: str, left) -> dict:
    r = {"tools": {}, "stage": "synthesis", "passed": False, "problems": [], "process": "SKY130 (130 nm, open)", "wanted_mhz": d.get("mhz")}
    shutil.rmtree(folder + "/runs", ignore_errors=True)
    pathlib.Path(folder, "rtl").mkdir(exist_ok=True)
    for n, code in d["files"].items():
        pathlib.Path(folder, "rtl", n).write_text(code)
    clocked, wanted = bool(d.get("clock")), 1000 / float(d.get("mhz") or 25)
    period = round(wanted, 3)
    code, log = lane(folder, settings(d, period, [500, 500], 55), min(200, left()), "synthesis.log", last="OpenROAD.STAPrePNR")
    m = state(folder)
    if code != 0 or not m.get("design__instance__count"):
        r["problems"] = [("The code could not be turned into cells. " + broken(log)).strip() if code is not None else "Turning the code into cells took too long."]
        return r
    cells = int(m["design__instance__count"])
    r["cells"] = cells
    # Read now and compared with the finished silicon at the end. The names of the clocks are checked before hours of layout, not after.
    read = "plugin -i slang; read_slang --top %s %s" % (d["top"], " ".join("rtl/" + n for n in d["files"]))
    begins = start_values(folder, read, d["top"])
    if begins:
        r["problems"] = ["The code gives %s a value to start with. An FPGA loads such values, silicon can't: the registers wake up with anything in them. Set them with the reset." % ", ".join(begins[:5])]
        return r
    code_logic = logic(folder, "code", read, d["top"], 90)
    if code_logic:
        made = own_clocks(d, code_logic)
        if made:
            r["problems"] = ["%d registers do not run on the clock at the edge but on %s, which is made inside the design. The speed of such registers can't be checked here, so nothing is drawn. Keep every register on the one clock and let it work only when an enable signal says so."
                             % (sum(n for _, n in made), " and ".join(sorted({x for x, _ in made})[:3]))]
            return r
    if cells > MOST_CELLS:
        r["problems"] = ["The design needs %s cells; this tool takes up to %s." % (format(cells, ","), format(MOST_CELLS, ","))]
        return r
    slack = m.get("timing__setup__ws__corner:nom_ss_100C_1v60")
    if clocked and isinstance(slack, (int, float)) and abs(slack) < 1e6:
        # Measured: after placing and repairing, paths take 0.77 to 0.88 of the time they seem to need before. Far below it the tools would try for hours.
        least = (period - slack) * .9
        if least > period:
            period = math.ceil(least * 2) / 2
            r["eased"] = {"asked_mhz": round(1000 / wanted, 1), "tried_mhz": round(1000 / period, 1)}
    pins = int(m.get("design__io") or 0) or sum(int(a or 0) + 1 if a else 1 for a in re.findall(r"^\s*(?:input|output)\b(?:[^\n\[]*\[(\d+):0\])?", "\n".join(d["files"].values()), re.M))
    r["stage"], density = "layout", 55
    for attempt in range(2):
        side = sizes(m, pins, density)
        begun = time.time()
        code, log = lane(folder, settings(d, period, side, density + 8), left() - 90, "layout%d.log" % attempt, first="OpenROAD.CheckSDCFiles")
        got = state(folder)
        if code == 0:
            code, period, got = measure(d, folder, side, density, period, got, left())
        faults = [x for x in verdict(got, clocked) if x[1] is None or x[1]]
        r.setdefault("tries", []).append({"side": side, "density": density, "mhz": round(1000 / period, 1), "seconds": round(time.time() - begun), "faults": {k: v for k, v, _ in faults}})
        if code == 0 and not faults or code is None or left() < (time.time() - begun) * 1.2 + 100:
            break
        density -= 12
    m = got
    r["mhz"], r["period"] = round(1000 / period, 2) if clocked else None, period
    r["checks"] = [{"name": k, "faults": v, "what": w} for k, v, w in verdict(m, clocked)]
    r["problems"] = ["%d %s" % (v, w) if v is not None else "This check gave no result: " + w for _, v, w in verdict(m, clocked) if v is None or v]
    if code is None:
        r["problems"].insert(0, "The time for the layout was up.")
    elif code != 0:
        r["problems"].insert(0, ("The tools stopped. " + broken(log)).strip())
    r["speeds"] = speeds(m, period) if clocked else {}
    if clocked and len(r["speeds"]) < 3:
        r["problems"].append("The speed was not measured in all nine conditions.")
    box = [float(x) for x in str(m.get("design__die__bbox") or "0 0 0 0").split()]
    r["chip"] = {"size_um": [round(box[2] - box[0], 1), round(box[3] - box[1], 1)], "wire_mm": round((m.get("route__wirelength") or 0) / 1000, 1), "vias": m.get("route__vias"),
                 "transistor_cells": m.get("design__instance__count__stdcell"), "power_mw": round((m.get("power__total") or 0) * 1000, 3), "drop_mv": round((m.get("ir__drop__worst") or 0) * 1000, 2)}
    if os.path.exists("%s/runs/run/final/nl/%s.nl.v" % (folder, d["top"])):
        r["gates"] = again(d, folder, min(120, left() - 60))
        if r["gates"]["run"] and not r["gates"]["passed"]:
            r["problems"] += ["The finished chip does not pass the design's own tests: " + ("; ".join(r["gates"]["bad"]) or "they did not come to their end")]
        r["same"] = same(d, folder, code_logic, max(20, min(240, left() - 100)))
        if r["same"]["settled"] and not r["same"]["same"]:
            r["problems"].append("The finished chip is not the same as the code (%s)." % ", ".join(r["same"]["where"]))
    r["passed"] = not r["problems"]
    if r["passed"]:
        r["stage"] = "done"
    return r


def versions() -> dict:
    out = {}
    try:
        out = json.loads(pathlib.Path(HOME, "versions.json").read_text())
    except (OSError, ValueError):
        pass
    return out


# ---------------------------------------------------------------------------------------------------------------- the pictures and the page
KINDS = (("register", "Memory (registers)", (110, 196, 255)), ("arithmetic", "Adders and XOR", (255, 194, 102)), ("logic", "Other logic", (204, 162, 255)), ("buffer", "Drivers and clock", (92, 228, 205)))
METALS = (("Top power lines", (255, 212, 130)), ("Metal 4", (250, 172, 92)), ("Metal 3", (92, 232, 186)), ("Metal 2", (40, 206, 236)), ("Metal 1", (70, 138, 250)), ("First wires", (158, 112, 240)), ("Gates", (226, 88, 144)))


def pictures(d: dict, folder: str, seconds: float) -> None:
    gds = "%s/runs/run/final/klayout_gds/%s.klayout.gds" % (folder, d["top"])
    code, log = run(["python3", os.path.abspath(__file__), "--shapes", gds, folder, "2400"], 120)
    if code != 0 or not os.path.exists(folder + "/chip.json"):
        print("no shapes: " + log[-300:])
        return
    each = max(8, min(30, (seconds - 50) / 2))
    job = {"folder": folder, "out": folder, "views": [{"view": "plan", "w": 1200}, {"view": "hero", "w": 1800, "h": 1060, "seconds": each}, {"view": "near", "w": 1500, "h": 860, "seconds": each}]}
    pathlib.Path(folder, "studio-job.json").write_text(json.dumps(job))
    env = {**os.environ, "HOME": os.environ.get("HOME") or "/tmp"}
    code, log = run([BLENDER, "-b", "--factory-startup", "--python-exit-code", "3", "--python", HERE + "/chip_studio.py", "--", folder + "/studio-job.json"], 2 * each + 90, env=env)
    if code != 0:
        print("the studio stopped: " + log[-500:])


def sheet(d: dict, r: dict, folder: str) -> None:
    from PIL import Image, ImageDraw, ImageFont
    wide, gap, pad = 1800, 40, 70
    dark, card, line, ink, soft, accent = (9, 11, 15), (17, 20, 27), (38, 44, 56), (240, 243, 248), (146, 156, 173), (94, 200, 255)
    good, bad = (72, 214, 150), (255, 176, 66)

    def font(size, weight="Regular"):
        path = "%s/Inter-%s.otf" % (FONTS, weight)
        return ImageFont.truetype(path, size) if os.path.exists(path) else ImageFont.load_default(size)

    def fit(text, size, weight, room):
        while size > 18 and font(size, weight).getlength(text) > room:
            size -= 2
        while text and font(size, weight).getlength(text) > room:
            text = text[:-2].rstrip() + "…" if len(text) > 2 else ""
        return text, font(size, weight)

    def there(file):
        return Image.open("%s/%s" % (folder, file)).convert("RGB") if os.path.exists("%s/%s" % (folder, file)) else None

    def rounded(im, radius=22):
        m = Image.new("L", im.size, 0)
        ImageDraw.Draw(m).rounded_rectangle((0, 0, im.width - 1, im.height - 1), radius, fill=255)
        return m

    page = Image.new("RGB", (wide, 5000), dark)
    pen, y, hero = ImageDraw.Draw(page), pad + 150, there("hero.png")
    if hero:
        h = round(wide * hero.height / hero.width)
        fade = Image.linear_gradient("L").resize((wide, h)).point(lambda v: 255 if v < 190 else round(255 * (255 - v) / 65))
        shade = Image.linear_gradient("L").resize((wide, 360)).point(lambda v: round((255 - v) * .74))
        page.paste(hero.resize((wide, h), Image.LANCZOS), (0, 0), fade)
        page.paste(Image.new("RGB", (wide, 360), dark), (0, 0), shade)
        y = h - 40
    text, f = fit(str(d.get("title") or d["top"]), 62, "SemiBold", wide - 2 * pad)
    pen.text((pad, pad - 10), text, font=f, fill=ink)
    pen.ellipse((pad, pad + 88, pad + 14, pad + 102), fill=good if r["passed"] else bad)
    pen.text((pad + 28, pad + 78), "Drawn silicon. Passed all software checks. Not made or measured yet." if r["passed"] else "Not finished: the checks found faults.", font=font(27), fill=(198, 206, 220))

    c, s = r.get("chip") or {}, r.get("speeds") or {}
    facts = [("%g × %g mm" % tuple(round(x / 1000, 2) for x in c.get("size_um", [0, 0])), "Size"), (format(c.get("transistor_cells") or 0, ","), "Cells"), ("%g m" % round(c.get("wire_mm", 0) / 1000, 2), "Wire inside")]
    if r.get("mhz"):
        facts.append(("%g MHz" % round(r["mhz"], 1), "Clock"))
    facts += [("%g mW" % float("%.2g" % (c.get("power_mw") or 0)), "Power, estimated"), ("130 nm", "Open SKY130 process")]
    each = (wide - 2 * pad) / len(facts)
    for i, (value, name) in enumerate(facts):
        x = pad + i * each
        if i:
            pen.line((x - 14, y + 8, x - 14, y + 84), fill=line, width=2)
        text, f = fit(value, 40, "SemiBold", each - 34)
        pen.text((x + (10 if i else 0), y), text, font=f, fill=ink)
        pen.text((x + (10 if i else 0), y + 56), name, font=font(23), fill=soft)
    y += 84 + gap + 14

    near, plan = there("near.png"), there("plan.png")
    if near:
        w = wide - 2 * pad
        h = round(w * near.height / near.width)
        near = near.resize((w, h), Image.LANCZOS)
        shade = Image.linear_gradient("L").rotate(90).resize((560, h)).point(lambda v: round(v * .86))
        near.paste(Image.new("RGB", (560, h), dark), (w - 560, 0), shade)
        page.paste(near, (pad, y), rounded(near, 28))
        pen.rounded_rectangle((pad, y, pad + w, y + h), 28, outline=line, width=2)
        try:
            size = json.load(open(folder + "/chip.json"))["window"]
        except (OSError, ValueError, KeyError):
            size = [34, 24]
        pen.text((pad + 36, y + 28), "Inside: %g × %g µm of it, layer by layer" % tuple(round(q) for q in size), font=font(26, "Medium"), fill=ink)
        for i, (name, color) in enumerate(METALS):
            ly = y + h - 60 - (len(METALS) - i) * 44
            pen.rounded_rectangle((pad + w - 262, ly + 4, pad + w - 238, ly + 28), 6, fill=color)
            pen.text((pad + w - 222, ly), name, font=font(24), fill=ink)
        y += h + gap

    half = (wide - 2 * pad - gap) // 2
    high = 900 if plan else 640
    if plan:
        pen.rounded_rectangle((pad, y, pad + half, y + high), 28, fill=card, outline=line, width=2)
        pen.text((pad + 36, y + 28), "What sits where", font=font(26, "Medium"), fill=ink)
        k = min((half - 90) / plan.width, 660 / plan.height)
        one = plan.resize((round(plan.width * k), round(plan.height * k)), Image.LANCZOS)
        page.paste(one, (pad + (half - one.width) // 2, y + 84), rounded(one, 14))
        for i, (_, name, color) in enumerate(KINDS):
            x, ly = pad + 60 + (i % 2) * (half // 2 - 20), y + 772 + (i // 2) * 46
            pen.rounded_rectangle((x, ly + 4, x + 24, ly + 28), 6, fill=color)
            pen.text((x + 38, ly), name, font=font(24), fill=ink)
    x0 = pad + half + gap if plan else pad
    room = half if plan else wide - 2 * pad
    pen.rounded_rectangle((x0, y, x0 + room, y + high), 28, fill=card, outline=line, width=2)
    pen.text((x0 + 36, y + 28), "The checks", font=font(26, "Medium"), fill=ink)
    g = r.get("gates") or {}
    names = {"drc": "Factory's drawing rules", "lvs": "Silicon matches the circuit", "antenna": "Safe while it is made", "xor": "Two programs draw the same", "pins": "Every pin connected", "load": "No gate drives too much", "edges": "Signals sharp enough",
             "setup": "Fast enough, in 9 conditions", "hold": "Not too fast, in 9 conditions"}
    rows = [(names[q["name"]], "0 faults" if q["faults"] == 0 else "not checked" if q["faults"] is None else "%s faults" % format(q["faults"], ","), q["faults"] == 0) for q in r.get("checks", [])]
    rows.append(("Own tests on the finished gates", "%d passed" % g["good"] if g.get("passed") else "failed" if g.get("run") else "not run", bool(g.get("passed"))))
    ly = y + 92
    for name, value, ok in rows:
        pen.ellipse((x0 + 38, ly + 9, x0 + 52, ly + 23), fill=good if ok else bad)
        pen.text((x0 + 70, ly), name, font=font(25), fill=ink)
        pen.text((x0 + room - 38, ly), value, font=font(25, "Medium"), fill=good if ok else bad, anchor="ra")
        ly += 46
    if s:
        ly += 22
        pen.line((x0 + 36, ly, x0 + room - 36, ly), fill=line, width=2)
        ly += 26
        pen.text((x0 + 36, ly), "Highest clock, worst wires", font=font(26, "Medium"), fill=ink)
        ly += 52
        top = max(q["mhz"] for q in s.values())
        for key, name in (("slow", "Slow, 100 °C, 1.6 V"), ("usual", "Usual, 25 °C, 1.8 V"), ("fast", "Fast, −40 °C, 1.95 V")):
            pen.text((x0 + 36, ly), name, font=font(23), fill=soft)
            bar0, bar1 = x0 + 310, x0 + room - 190
            pen.rounded_rectangle((bar0, ly + 9, bar1, ly + 21), 6, fill=line)
            pen.rounded_rectangle((bar0, ly + 9, bar0 + max(12, (bar1 - bar0) * s[key]["mhz"] / top), ly + 21), 6, fill=accent)
            pen.text((x0 + room - 38, ly), "%g MHz" % round(s[key]["mhz"]), font=font(24, "Medium"), fill=ink, anchor="ra")
            ly += 46
    y += high + gap
    pen.text((pad, y), "Designed with ARO AI", font=font(24, "Medium"), fill=accent)
    pen.text((wide - pad, y), "Colours tell the layers apart; real metal is grey", font=font(24), fill=soft, anchor="ra")
    page.crop((0, 0, wide, y + 30 + pad // 2)).save(folder + "/sheet.jpg", quality=84, optimize=True, progressive=True)


README = """{title}

This chip layout was made by ARO and checked by software. It was NOT made or measured. Have a chip engineer look at it before money is spent on it.

chip.gds or chip.oas  the drawn silicon (chip.oas is the same in a smaller format); open it with KLayout
gates.v               the cells and wires, for simulation with the SKY130 library
chip.lef              the outline and pins, to place this block in a larger chip
timing.sdc            the clock and the limits it was made for
config.json, rtl/     run it again: librelane --pdk sky130A config.json   (LibreLane {version})
sheet.jpg             the chip on one page
result.json           every number of the checks
{more}
It is one block for the open SKY130 process: 1.8 V, no pads for wires to the outside, no protection against static electricity. To have it made,
it goes into a frame that has them, such as those of the shuttle runs for open chips, and through the factory's own checks.
SKY130 and its cells: Copyright The SkyWater PDK Authors, Apache-2.0.
"""


def pack(d: dict, r: dict, folder: str) -> None:
    """The page and the files as texts: the way back from the machine carries nothing else."""
    try:
        sheet(d, r, folder)
    except Exception as e:  # noqa: BLE001 - a chip without its page is still a chip
        print("no sheet: %r" % e)
    final, top = folder + "/runs/run/final", d["top"]
    files = [("sheet.jpg", folder + "/sheet.jpg"), ("result.json", folder + "/result.json"), ("config.json", folder + "/config.json")] + [("rtl/" + n, "%s/rtl/%s" % (folder, n)) for n in d["files"]]
    if r["passed"]:
        files += [("chip.oas", folder + "/chip.oas"), ("gates.v", "%s/nl/%s.nl.v" % (final, top)), ("chip.lef", "%s/lef/%s.lef" % (final, top)), ("timing.sdc", "%s/sdc/%s.sdc" % (final, top))]
    drawn, out = "%s/klayout_gds/%s.klayout.gds" % (final, top), folder + "/files.zip"
    more = "" if r["passed"] else "\nNOT FINISHED: the tools found faults (see result.json), so there is no layout in here.\n"
    for with_gds in (True, False):
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            z.writestr("READ ME.txt", README.format(title=d.get("title") or top, version=versions().get("LibreLane", ""), more=more))
            for name, path in files + ([("chip.gds", drawn)] if with_gds and r["passed"] else []):
                if os.path.exists(path):
                    z.write(path, name)
        # The way back takes 4 MB of text for everything.
        if sum(os.path.getsize(q) for q in (out, folder + "/sheet.jpg") if os.path.exists(q)) < 2_900_000:
            break
    for f in ("sheet.jpg", "files.zip"):
        if os.path.exists("%s/%s" % (folder, f)):
            text = base64.b64encode(pathlib.Path(folder, f).read_bytes()).decode()
            for i in range(0, len(text), 900_000):
                pathlib.Path("%s/%s.%d.b64" % (folder, f.split(".")[0], i // 900_000)).write_text(text[i:i + 900_000])


def main(source: str, folder: str, budget: float, packed: bool) -> dict:
    folder = os.path.abspath(folder)
    os.makedirs(folder, exist_ok=True)
    for old in ("hero.png", "near.png", "plan.png", "chip.json", "chip.oas", "sheet.jpg"):
        pathlib.Path(folder, old).unlink(missing_ok=True)
    d = json.load(open(source))
    left = lambda: budget - (time.time() - START)  # noqa: E731
    r = make(d, folder, left)
    r["tools"] = versions()
    if os.path.exists("%s/runs/run/final/klayout_gds/%s.klayout.gds" % (folder, d["top"])) and left() > 45:
        try:
            pictures(d, folder, left() - 10)
        except Exception as e:  # noqa: BLE001 - nor do pictures decide anything
            print("no pictures: %r" % e)
        if os.path.exists(folder + "/chip.json"):
            kinds = [q[0] for q in json.load(open(folder + "/chip.json"))["cells"]]
            r["kinds"] = {k: kinds.count(k) for k in sorted(set(kinds))}
    r["pictures"] = [f for f in ("hero.png", "near.png", "plan.png") if os.path.exists("%s/%s" % (folder, f))]
    r["seconds"] = round(time.time() - START, 1)
    pathlib.Path(folder, "result.json").write_text(json.dumps(r, indent=1))
    if packed:
        pack(d, r, folder)
        # The machine looks through everything that is new here; the work itself is hundreds of megabytes.
        if not os.environ.get("ARO_CHIP_KEEP"):
            shutil.rmtree(folder + "/runs", ignore_errors=True)
    return r


if __name__ == "__main__":
    if sys.argv[1] == "--shapes":
        shapes(sys.argv[2], sys.argv[3], int(sys.argv[4]))
    else:
        plain = [a for a in sys.argv[1:] if not a.startswith("--")]
        got = main(plain[0], plain[1], float(plain[2]) if len(plain) > 2 else 1500, "--pack" in sys.argv)
        print(json.dumps({k: got.get(k) for k in ("passed", "stage", "problems", "seconds")}))
