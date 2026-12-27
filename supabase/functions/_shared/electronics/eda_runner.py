"""ARO's electronics checker (docs/ELECTRONICS_AND_CHIPS.md). Runs in the sandbox, next to one design, as the unprivileged user.

It reads design.json, runs the real tools and writes result.json: what each tool said, with its version. Whether a design meets
its requirements is worked out here and in design.ts from those numbers; a model's opinion plays no part in it.

  logic    code check (Verilator), simulation (Icarus Verilog), the same tests in a second simulator (Verilator) and on the
           finished gates (Yosys), a second model of the design in Python, written from its contract alone and compared in every
           clock cycle, proofs for every input (SymbiYosys), deliberate faults that tests and proofs must notice,
           and place and route on a real chip type for the speed (nextpnr).
  circuit  ngspice: every analysis and measurement, at the temperature limits, and 100 builds with random part tolerances.

supabase/functions/_shared/electronics/runner.ts holds a copy of this file (scripts/build_eda_runner.ts; a test compares them).
"""
import base64
import hashlib
import json
import math
import os
import random
import re
import subprocess
import time

# The chip tools of the sandbox image (infra/sandbox/image/fetch_eda.py).
os.environ["PATH"] = (os.environ.get("ARO_EDA_BIN") or "/opt/aro-eda/bin") + os.pathsep + os.environ.get("PATH", "/usr/bin:/bin")
START = time.time()
BUDGET = float(os.environ.get("ARO_EDA_SECONDS") or 200)
FAULTS = 16
BUILDS = 100
MAX_TEXT = 6000
NUM = re.compile(r"^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(t|g|meg|k|mil|m|u|n|p|f)?", re.I)
SCALE = {"t": 1e12, "g": 1e9, "meg": 1e6, "k": 1e3, "mil": 25.4e-6, "m": 1e-3, "u": 1e-6, "n": 1e-9, "p": 1e-12, "f": 1e-15}


def left(most: float) -> float:
    return max(1.0, min(most, BUDGET - (time.time() - START)))


def run(args: list, seconds: float, cwd: str = ".") -> dict:
    began = time.time()
    try:
        p = subprocess.run(args, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, timeout=left(seconds))
        code, out = p.returncode, p.stdout.decode("utf-8", "replace")
    except subprocess.TimeoutExpired as e:
        code, out = 124, (e.stdout or b"").decode("utf-8", "replace") + "\n(stopped: it took too long)"
    except FileNotFoundError:
        return {"code": 127, "out": args[0] + " is not installed", "ms": 0}
    return {"code": code, "out": out, "ms": int((time.time() - began) * 1000)}


def short(text: str, most: int = MAX_TEXT) -> str:
    text = text.strip()
    return text if len(text) <= most else text[: most * 2 // 3] + "\n[...]\n" + text[-most // 3:]


def version(args: list, pattern: str) -> str:
    m = re.search(pattern, run(args, 20)["out"])
    return m.group(1) if m else ""


# -------------------------------------------------------------------------------------------------------------------- logic

CHECK = re.compile(r"^ARO_CHECK\s+(PASS|FAIL)\s+(.+?)\s*$", re.M)
SLANG = "plugin -i slang; read_slang --top %s %s; "


def verdict(ran: dict) -> dict:
    """A test bench passed when it reached its end, made checks, and every one of them passed."""
    checks = [{"ok": a == "PASS", "name": b[:200]} for a, b in CHECK.findall(ran["out"])]
    ended = "ARO_END" in ran["out"]
    return {"compiled": True, "log": short(ran["out"]), "checks": checks[:300], "ended": ended, "timed_out": ran["code"] == 124,
            "passed": ended and bool(checks) and all(c["ok"] for c in checks) and ran["code"] == 0}


def simulate(sources: list, bench: str, out: str, seconds: float, extra: list = ()) -> dict:
    """Icarus Verilog: knows 0, 1, unknown and unconnected, so a register that was never reset shows up."""
    made = run(["iverilog", "-g2012", "-o", out, "-s", bench, *extra, *sources], 60)
    if made["code"] != 0:
        return {"compiled": False, "passed": False, "log": short(made["out"]), "checks": [], "ended": False, "timed_out": False}
    ran = run(["vvp", "-N", out], seconds)
    return {**verdict(ran), "ms": ran["ms"]}


def second_simulator(d: dict, rtl: list) -> dict:
    """Verilator: another simulator by other people. The same tests must give the same answers; it also counts the lines they reach."""
    made = run(["verilator", "--binary", "--timing", "--coverage-line", "-Wno-fatal", "-Wno-lint", "-O1", "-j", "2", "--top-module", d["bench"],
                "--Mdir", "second", *rtl, d["bench_file"]], 120)
    if made["code"] != 0:
        return {"compiled": False, "passed": False, "log": short(made["out"], 1500)}
    ran = run(["./second/V" + d["bench"]], 60)
    got = verdict(ran)
    out = {"compiled": True, "passed": got["passed"], "log": "" if got["passed"] else got["log"][-1500:],
           "checks": len(got["checks"]), "failed": [c["name"] for c in got["checks"] if not c["ok"]][:10]}
    if run(["verilator_coverage", "--write-info", "lines.info", "coverage.dat"], 30)["code"] == 0:
        file, hit, all_lines, missed = "", 0, 0, []
        for line in open("lines.info"):
            if line.startswith("SF:"):
                file = os.path.basename(line[3:].strip())
            elif line.startswith("DA:") and file in rtl:
                number_, times = line[3:].strip().split(",")[:2]
                all_lines += 1
                hit += int(times) > 0
                if int(times) == 0:
                    missed.append("%s:%s" % (file, number_))
        if all_lines:
            out["coverage"] = {"lines": all_lines, "reached": hit, "missed": missed[:15]}
    if got["passed"]:
        # Real registers wake up with anything in them. Simulators hide that: one starts at 0, the other lets "unknown" take the harmless branch.
        # A long test is started once more only, and gets three times as long as before: a hang is a fault too, being slow is not.
        starts = [verdict(run(["./second/V" + d["bench"], "+verilator+rand+reset+2", "+verilator+seed+%d" % n], 10 + 3 * ran["ms"] / 1000)) for n in range(1, 5 if ran["ms"] < 5000 else 2)]
        bad = next((v for v in starts if not v["passed"]), None)
        out["power_up"] = {"tried": len(starts), "passed": not bad, "failed": [c["name"] for c in bad["checks"] if not c["ok"]][:10] if bad else [],
                           "log": bad["log"][-1000:] if bad else ""}
    return out


def clocks(top: str, sources: list, tag: str = "design") -> int:
    """How many different clock edges the registers really use. The proof tool treats all of them as one unless it is told otherwise,
    and then it can call something proven that is false."""
    name = "%s_clocks.json" % tag
    if run(["yosys", "-q", "-p", SLANG % (top, " ".join(sources)) + "hierarchy -top %s; proc; flatten; opt_clean; write_json %s" % (top, name)], 60)["code"] != 0:
        return 1
    edges = set()
    for m in json.load(open(name))["modules"].values():
        for c in m["cells"].values():
            for port, value in c["connections"].items():
                if port in ("CLK", "WR_CLK", "RD_CLK") and value:
                    polarity = str(c["parameters"].get(port.replace("CLK", "CLK_POLARITY"), "1"))
                    if port != "RD_CLK" or "1" in str(c["parameters"].get("RD_CLK_ENABLE", "0")):
                        edges |= {(str(b), polarity[-1:]) for b in value}
    return max(1, len(edges))


def crossings(top: str, sources: list) -> list:
    """Where a value goes from one clock to another. A register that is read just while it changes can hang between 0 and 1 for a moment, and
    two readers can then see different values. No simulator shows that, so the wires are followed instead. For each crossing, its kind:
    safe   two registers one after the other, and nothing else looks at the first one
    bus    several bits of one value, each made safe for itself: right only when one bit changes at a time (Gray code)
    held   taken over while a signal of the reader's own clock says so: right only when the value stands still then
    bare   nothing protects it"""
    if run(["yosys", "-q", "-p", SLANG % (top, " ".join(sources)) + "hierarchy -top %s; proc; flatten; opt; memory_collect; opt_clean; techmap; simplemap; opt_clean; write_json crossings.json" % top], 60)["code"] != 0:
        raise RuntimeError("Yosys could not read the wires")
    m = json.load(open("crossings.json"))["modules"][top]
    called, comes, regs, stores, readers = {}, {}, {}, {}, {}
    for n, w in m["netnames"].items():
        for i, b in enumerate(w["bits"]):
            if "$" not in n and len(n) < len(called.get(b, ("x" * 999,))[0]):
                called[b] = (n, i if len(w["bits"]) > 1 else None)
    for c in m["cells"].values():
        q = c["connections"]
        inputs = [b for k, v in q.items() if c.get("port_directions", {}).get(k) == "input" for b in v if isinstance(b, int)]
        if re.match(r"\$_\w*DFF", c["type"]):
            regs[q["Q"][0]] = {"clock": q["C"][0], "d": q["D"][0], "e": q.get("E", [None])[0], "r": q.get("R", [None])[0], "sync": "SDFF" in c["type"]}
        elif c["type"].startswith("$mem"):
            for b in q["RD_DATA"]:
                stores[b], comes[b] = q["WR_CLK"][0], [x for x in q["RD_ADDR"] if isinstance(x, int)]
                called.setdefault(b, (str(c.get("parameters", {}).get("MEMID", "a memory")).lstrip("\\"), None))
        else:
            for k, v in q.items():
                if c.get("port_directions", {}).get(k) == "output":
                    for b in v:
                        comes.setdefault(b, []).extend(inputs)
        for b in inputs:
            readers.setdefault(b, []).append((c["type"], q.get("D", [None])[0] == b, q.get("C", [None])[0]))
    for p in m["ports"].values():
        if p["direction"] == "output":
            for b in p["bits"]:
                readers.setdefault(b, []).append(("port", False, None))
    seen = {}

    def origin(bit) -> frozenset:
        """The registers and memories that a wire depends on, with their clocks."""
        if not isinstance(bit, int):
            return frozenset()
        todo, been, out = [bit], set(), set()
        if bit in seen:
            return seen[bit]
        while todo:
            b = todo.pop()
            if b in been:
                continue
            been.add(b)
            if b in regs:
                out.add((b, regs[b]["clock"]))
                continue
            if b in stores:
                out.add((b, stores[b]))
            todo += comes.get(b, [])
        seen[bit] = frozenset(out)
        return seen[bit]
    word = lambda b: called.get(b, ("a signal without a name", None))[0]  # noqa: E731
    found = {}
    for q, r in regs.items():
        other = lambda bit: [x for x in origin(bit) if x[1] != r["clock"]]  # noqa: E731, B023
        data, control = other(r["d"]), other(r["e"]) + (other(r["r"]) if r["sync"] else [])
        if not data and not control:
            continue
        mine = [x for x in origin(r["e"]) if x[1] == r["clock"]]
        after = readers.get(q, [])
        if control:
            kind = "bare"
        elif r["d"] in regs:
            kind = "safe" if len(after) == 1 and after[0][1] and after[0][2] == r["clock"] and "DFF" in after[0][0] else "held" if mine else "bare"
        else:
            kind = "held" if mine else "bare"
        for b, clock in (control or data)[:8]:
            one = found.setdefault((word(b), word(q), kind), {"from": word(b), "from_clock": word(clock), "to": word(q), "to_clock": word(r["clock"]), "kind": kind, "bits": set()})
            one["bits"].add(q)
    out = []
    for x in found.values():
        bits = len(x["bits"])
        out.append({**x, "bits": bits, "kind": "bus" if x["kind"] == "safe" and bits > 1 else x["kind"]})
    return sorted(out, key=lambda x: (["bare", "bus", "held", "safe"].index(x["kind"]), x["from"], x["to"]))[:40]


def ports(top: str, sources: list, tag: str) -> dict:
    name = "%s_ports.json" % tag
    if run(["yosys", "-q", "-p", SLANG % (top, " ".join(sources)) + "write_json " + name], 60)["code"] != 0:
        return {}
    return json.load(open(name))["modules"].get(top, {}).get("ports", {})


def prove(d: dict, rtl: list, folder: str, seconds: float, full: bool = True) -> dict:
    """SymbiYosys: a proof looks at every input and every state, not at examples.
    proven = always true. bounded = true for the first cycles after start, for all inputs. failed = a counterexample exists.
    idle = the assumptions leave no way for the design to run, so a proof under them says nothing."""
    top, sources = d["formal"], [*rtl, d["formal_file"]]

    def sby(name: str, options: str, engine: str, limit: float, files: list = (), module: str = "") -> tuple:
        everything = [*sources, *files]
        with open("%s_%s.sby" % (folder, name), "w") as f:
            f.write("[options]\n%s\ntimeout %d\n%s[engines]\n%s\n[script]\nplugin -i slang\nread_slang --top %s %s\nprep -top %s\n[files]\n%s\n" % (
                options, int(left(limit)), "multiclock on\n" if many else "", engine, module or top, " ".join(everything), module or top, "\n".join(everything)))
        out = run(["sby", "-f", "-d", "%s_%s" % (folder, name), "%s_%s.sby" % (folder, name)], limit + 10)["out"]
        m = re.search(r"DONE \((\w+)", out)
        return (m.group(1) if m else "ERROR"), out

    many = d.get("clock_edges")
    if many is None:
        many = clocks(top, sources, folder)
    many = many > 1
    # Two methods side by side: the first is good at control logic, the second at arithmetic. The first to settle it decides.
    status, log = sby("prove", "mode prove\ndepth 20", "abc pdr\nsmtbmc yices", seconds)
    r = {"status": "proven" if status == "PASS" else "failed" if status == "FAIL" else "error", "log": "", "many_clocks": many}
    if status in ("UNKNOWN", "TIMEOUT"):
        depth = 20
        status, log = sby("bounded", "mode bmc\ndepth %d" % depth, "smtbmc yices", seconds)
        r.update({"status": "bounded" if status == "PASS" else "failed" if status == "FAIL" else "unknown", "cycles": depth})
    if r["status"] == "failed" and full:
        if "counterexample trace" not in log:
            log += sby("trace", "mode bmc\ndepth 40", "smtbmc yices", seconds)[1]
        # A step the second method could not take is no counterexample.
        parts = [x for x in re.split(r"(?=counterexample trace)", log)[1:] if not x.startswith("counterexample trace [induction]")]
        r["broken"] = sorted({x.split(".")[-1] for p in parts for x in re.findall(r"failed assertion (\S+)", p)})[:10]
        trace = re.search(r"counterexample trace[^:]*: (\S+\.vcd)", "".join(parts))
        if trace and os.path.exists(trace.group(1)):
            r["trace"] = table(trace.group(1), None)
    if r["status"] in ("error", "failed", "unknown"):
        r["log"] = short("\n".join(re.sub(r"^SBY [\d:]+ ", "", x) for x in log.splitlines() if re.search(r"error|assert|failed|unsupported", x, re.I)), 2000)
    if full and r["status"] in ("proven", "bounded"):
        # Can the design run at all under the assumptions? Twelve clock cycles must be possible.
        p = ports(top, sources, folder)
        inputs = [(n, len(x["bits"])) for n, x in p.items() if x["direction"] == "input"]
        clock = next((n for n, w in inputs if w == 1 and re.search(r"cl(?:oc)?k", n, re.I)), None)
        with open(folder + "_alive.sv", "w") as f:
            count = "logic [4:0] n = 0;\n  always_ff @(posedge %s) if (n != 12) n <= n + 1'b1;" % clock if clock else "logic [4:0] n;\n  assign n = 12;"
            f.write("module aro_alive(%s);\n  %s aro_u(%s);\n  %s\n  always_comb aro_c: cover (n == 12);\nendmodule\n" % (
                ", ".join("input logic [%d:0] %s" % (w - 1, n) for n, w in inputs), top, ", ".join(".%s(%s)" % (n, n) for n, _ in inputs), count))
        _, log = sby("alive", "mode cover\ndepth %d" % (40 if many else 16), "smtbmc yices", seconds, [folder + "_alive.sv"], "aro_alive")
        # The proof counts only when the tool says that these twelve cycles are possible.
        r["idle"] = not re.search(r"summary:\s+reached cover statement aro_alive\.aro_c\b", log)
        if d.get("covers"):
            status, log = sby("cover", "mode cover\ndepth %d" % (80 if many else 40), "smtbmc yices", seconds)
            r["reached"] = status == "PASS"
            if status != "PASS":
                r["unreached"] = sorted({x.split(".")[-1] for x in re.findall(r"Unreached cover statement at \S+ (\S+)", log)})[:10]
    return r


def implement(d: dict, rtl: list) -> dict:
    """Yosys and nextpnr: placed and routed on a real chip type, so the speed includes the real distances between the parts."""
    made = run(["yosys", "-q", "-p", SLANG % (d["top"], " ".join(rtl)) + "synth_ecp5 -top %s -json chip.json" % d["top"]], 150)
    if made["code"] != 0:
        return {"ok": False, "log": short(made["out"][-2500:], 2000)}
    ran = run(["nextpnr-ecp5", "--85k", "--speed", "6", "--package", "CABGA756", "--json", "chip.json", "--freq", str(d.get("mhz") or 50), "--seed", "1",
               "--out-of-context", "--lpf-allow-unconstrained", "--timing-allow-fail", "--report", "chip_report.json"], 170)
    if ran["code"] != 0 or not os.path.exists("chip_report.json"):
        errors = "\n".join(re.findall(r"^ERROR.*$", ran["out"], re.M)) or ran["out"][-800:]
        return {"ok": False, "stopped": ran["code"] == 124, "log": short(errors, 1500)}
    rep = json.load(open("chip_report.json"))
    used = {k: rep["utilization"].get(v, {}) for k, v in (("logic cells", "TRELLIS_COMB"), ("flip-flops", "TRELLIS_FF"), ("multipliers", "MULT18X18D"), ("memory blocks", "DP16KD"))}
    clocks = {k: round(v["achieved"], 1) for k, v in rep.get("fmax", {}).items()}
    return {"ok": True, "device": "Lattice ECP5 LFE5U-85F, speed grade 6", "mhz": min(clocks.values()) if clocks else None,
            "used": {k: [v.get("used", 0), v.get("available", 0)] for k, v in used.items()}, **slowest(rep)}


def slowest(rep: dict) -> dict:
    """The path that limits the clock: where it starts and ends, and how much of its time is logic and how much is wire."""
    paths = [p for p in rep.get("critical_paths", []) if "posedge" in p.get("from", "") and "posedge" in p.get("to", "") and p.get("path")]
    if not paths:
        return {}
    steps = max(paths, key=lambda p: sum(x["delay"] for x in p["path"]))["path"]
    name = lambda x: re.sub(r"(?:_(?:TRELLIS_FF|LUT\d|CCU2C|PFUMX|L6MUX21|MULT18X18D|DP16KD)\w*|\$\w+)+", "", x.get("cell", "")).strip("._") or x.get("cell", "")
    total = lambda *kinds: round(sum(x["delay"] for x in steps if x["type"] in kinds), 2)
    return {"path": {"from": name(steps[0]["from"])[:80], "to": name(steps[-1]["to"])[:80], "ns": round(sum(x["delay"] for x in steps), 2),
                     "logic_ns": total("logic", "clk-to-q", "setup"), "wire_ns": total("routing"), "steps": sum(x["type"] == "logic" for x in steps)}}


def logic(d: dict) -> dict:
    from concurrent.futures import ThreadPoolExecutor
    top, bench, rtl = d["top"], d["bench"], d["files"]
    r = {"tools": {"Verilator": version(["verilator", "--version"], r"Verilator (\S+)"), "Icarus Verilog": version(["iverilog", "-V"], r"version (\S+)"),
                   "Yosys": version(["yosys", "-V"], r"Yosys (\S+)"), "SymbiYosys": version(["sby", "--version"], r"SBY v?(\S+)"),
                   "nextpnr": version(["nextpnr-ecp5", "--version"], r"Version (?:nextpnr-)?([\w.]+)")}}
    with open("aro_dump.v", "w") as f:
        f.write("`timescale 1ns/1ps\nmodule aro_dump;\n  initial begin $dumpfile(\"wave.vcd\"); $dumpvars(2, %s); end\nendmodule\n" % bench)
    pool = ThreadPoolExecutor(max_workers=max(2, min(4, os.cpu_count() or 2)))
    linting = pool.submit(run, ["verilator", "--lint-only", "-Wall", "--timing", "--top-module", top, *rtl], 60)
    r["simulation"] = simulate([*rtl, d["bench_file"], "aro_dump.v"], bench, "sim.vvp", 60, ["-s", "aro_dump"])
    lint = linting.result()
    r["lint"] = {"errors": len(re.findall(r"^%Error(?!: Exiting)", lint["out"], re.M)), "log": short(lint["out"], 4000),
                 "warnings": sorted(set(re.findall(r"^%Warning-(\w+)", lint["out"], re.M)))}

    synth = run(["yosys", "-p", SLANG % (top, " ".join(rtl)) + "synth -flatten -top " + top + "; check; tee -q -o stat.txt stat; write_verilog -noattr gates.v"], 90)
    s = {"ok": synth["code"] == 0, "problems": [], "gates": 0, "flipflops": 0,
         # read_slang takes a forgotten case for "don't care", so the gates don't show it; Verilator names the signal.
         "latches": len(set(re.findall(r"^%Warning-LATCH: .*?signal '([^']+)'", lint["out"], re.M)))}
    if s["ok"]:
        s["problems"] = sorted(set(re.findall(r"^Warning: (.+)$", synth["out"], re.M)))[:20]
        cells = {}
        for a, b in re.findall(r"^\s+(\$_\w+_|\d+)\s+(?:[\d.e+-]+\s+)?(\$_\w+_|\d+)\s*$", open("stat.txt").read(), re.M):
            name, n = (a, b) if a.startswith("$") else (b, a)
            if name.startswith("$") and n.isdigit():
                cells[name] = int(n)
        s["flipflops"] = sum(n for c, n in cells.items() if "DFF" in c or "_FF_" in c)
        s["gates"] = sum(cells.values()) - s["flipflops"]
        if not any(re.search(r"\balways_latch\b", open(f, encoding="utf-8").read()) for f in rtl):
            s["latches"] += sum(n for c, n in cells.items() if "LATCH" in c)
    else:
        s["log"] = short(synth["out"][-3000:], 2500)
    r["synthesis"] = s
    if not r["simulation"]["passed"]:
        first = re.search(r"^ARO_CHECK FAIL .*?\bat (\d+)", r["simulation"]["log"], re.M)
        r["simulation"]["trace"] = table("wave.vcd", int(first.group(1)) if first else None)
    if not r["simulation"]["compiled"] or not s["ok"]:
        return r

    # The proofs are told even when the simulation failed: a counterexample often names the cause.
    if d.get("formal"):
        d["clock_edges"] = clocks(d["formal"], [*rtl, d["formal_file"]])
    edges = clocks(top, rtl)  # the proof may tie two clocks together, the design itself doesn't
    r["clocks"] = max(edges, d.get("clock_edges", 1))
    try:
        r["crossings"] = crossings(top, rtl) if edges > 1 else []
    except Exception as e:  # noqa: BLE001 - said in the report as "not looked at"
        r["crossings_problem"] = "%s: %s" % (type(e).__name__, str(e)[:200])
    jobs = {"proof": pool.submit(prove, d, rtl, "proof", 60)} if d.get("formal") else {}
    if r["simulation"]["passed"]:
        jobs["second"] = pool.submit(second_simulator, d, rtl)
        jobs["after"] = pool.submit(simulate, ["gates.v", d["bench_file"]], bench, "gates.vvp", 60)
        if d.get("reference"):
            jobs["reference"] = pool.submit(second_opinion, top, rtl, d["reference"], "ref")
        if d.get("implement", True):
            jobs["chip"] = pool.submit(implement, d, rtl)
    again_ = [(b["top"], pool.submit(block_again, b)) for b in d.get("blocks", [])] if r["simulation"]["passed"] else []
    done = {k: j.result() for k, j in jobs.items()}
    if again_:
        r["blocks"] = {name: j.result() for name, j in again_}
    if "proof" in done:
        r["proof"] = done["proof"]
    if "second" in done:
        r["second_simulation"] = done["second"]
    opinion = None
    if "reference" in done:
        r["reference"], opinion = done["reference"]
        if r["reference"]["status"] != "same":
            opinion = None
    if "chip" in done:
        r["chip"] = done["chip"]
    if "after" in done:
        after = done["after"]
        r["gates_simulation"] = {**{k: after[k] for k in ("compiled", "passed", "timed_out")}, "log": "" if after["passed"] else after["log"][-1500:]}
        if after["passed"] and r.get("proof", {}).get("status") != "failed":
            # A fault may make the design hang, and that counts as noticed. A long test that was only cut short must not.
            seconds = max(20.0, 3 * after["ms"] / 1000)
            r["faults"] = faults(d, rtl, pool, seconds, opinion)
            if time.time() - START < BUDGET * 0.85:
                r["earlier"] = list(pool.map(lambda e: earlier_version(d, e, seconds, opinion), d.get("earlier", [])))
    try:
        r["structure"] = structure(d)
        if r["simulation"]["passed"] and r["structure"]:
            r["structure"]["run"] = activity(d, r["structure"])
        r["waves"] = lively(recording("wave.vcd", False))
    except Exception as e:  # noqa: BLE001 - only for explaining the design: it never spoils a checked result
        r["structure_problem"] = "%s: %s" % (type(e).__name__, str(e)[:200])
    return r


# What an explanation of the design may be drawn from (docs/DESIGN_VISUALIZATION.md): the parts and wires as Yosys reads them, and
# what the parts really held, clock by clock, in the simulation that passed. A model has no say in either.

MOST_PARTS, MOST_CYCLES = 40, 16


def structure(d: dict):
    """Every block inside the top one, and the wires between them, without clock and reset."""
    top = d["top"]
    if run(["yosys", "-q", "-p", "plugin -i slang; read_slang --keep-hierarchy --top %s %s; hierarchy -top %s; opt_clean; write_json blocks.json" % (top, " ".join(d["files"]), top)], 60)["code"] != 0:
        return None
    modules = json.load(open("blocks.json"))["modules"]
    main_ = modules.get(top)
    if not main_:
        return None
    inner = {n: c for n, c in main_["cells"].items() if not c["type"].startswith("$")}
    if not inner or len(inner) > MOST_PARTS:
        return None
    out, into, glue = {}, {}, {}
    clean = lambda t: t.lstrip("\\").split("$")[0]
    signs = signed_ports(d["files"])
    for n, c in main_["cells"].items():
        who = n if n in inner else ""
        for port, bits in c["connections"].items():
            for b in bits:
                if isinstance(b, int):
                    (out if c.get("port_directions", {}).get(port) == "output" else into).setdefault(b, set()).add((who, port if who else ""))
    ports = main_["ports"]
    quiet = {b for n, x in ports.items() if re.search(r"cl(?:oc)?k|rst|reset", n, re.I) for b in x["bits"] if isinstance(b, int)}
    for n, x in ports.items():
        for b in x["bits"]:
            if isinstance(b, int):
                (out if x["direction"] == "input" else into).setdefault(b, set()).add(("in" if x["direction"] == "input" else "out", n))
    wires = {}
    for b, sources in out.items():
        if b not in quiet:
            for a in sources:
                for z in into.get(b, ()):
                    if a[0] != z[0]:
                        w = wires.setdefault((a[0], z[0]), {"bits": 0, "by": {}})
                        w["bits"] += 1
                        w["by"][(a[1], z[1])] = w["by"].get((a[1], z[1]), 0) + 1
    return {
        "top": top,
        "parts": [{"id": n, "block": clean(c["type"]), "outputs": [[p, len(b), p in signs.get(clean(c["type"]), ())] for p, b in c["connections"].items() if c.get("port_directions", {}).get(p) == "output"]} for n, c in inner.items()],
        "ports": [[n, x["direction"], len(x["bits"])] for n, x in ports.items()],
        # "" is the logic of the top block itself; "in" and "out" are its pins.
        "wires": [{"from": a, "to": z, "bits": w["bits"], "ports": [[p, q, k] for (p, q), k in sorted(w["by"].items())][:6]} for (a, z), w in sorted(wires.items())][:400],
    }


def signed_ports(files: list) -> dict:
    """{block: the ports declared signed}. Yosys doesn't keep that for ports, and -5 must not be shown as 251."""
    found = {}
    for name in files:
        code = re.sub(r"/\*.*?\*/|//[^\n]*", " ", open(name, encoding="utf-8").read(), flags=re.S)
        for m in re.finditer(r"\bmodule\s+(?:automatic\s+|static\s+)?(\w+)(.*?);", code, re.S):
            sign = False
            for part in re.sub(r"\[[^\[\]]*\]", " ", m.group(2)).split(","):
                if re.search(r"\b(?:input|output|inout)\b", part):
                    sign = bool(re.search(r"\bsigned\b", part))
                port = re.search(r"(\w+)\s*\)?\s*$", re.sub(r"=.*", "", part, flags=re.S))
                if sign and port:
                    found.setdefault(m.group(1), set()).add(port.group(1))
    return found


def activity(d: dict, s: dict):
    """The values at the outputs of every part in each clock cycle, for one lively stretch of the simulation."""
    ports, scope, seen = {p[0] for p in s["ports"]}, [], {}
    for line in open("wave.vcd", errors="replace"):
        w = line.split()
        if line.startswith("$enddefinitions"):
            break
        if line.startswith("$scope"):
            scope.append(w[2])
        elif line.startswith("$upscope"):
            scope.pop()
        elif line.startswith("$var") and len(scope) == 2:
            seen.setdefault(scope[1], set()).add(w[4])
    dut = next((n for n, names in seen.items() if ports <= names), None)
    if not dut or not all(re.fullmatch(r"[\w.\[\]]+", p["id"]) for p in s["parts"]):
        return None
    look = ", ".join(["%s.%s.%s" % (d["bench"], dut, p["id"]) for p in s["parts"]])
    with open("aro_deep.v", "w") as f:
        f.write("`timescale 1ns/1ps\nmodule aro_deep;\n  initial begin $dumpfile(\"deep.vcd\"); $dumplimit(40000000); $dumpvars(1, %s, %s); end\nendmodule\n" % (d["bench"], look))
    if not simulate([*d["files"], d["bench_file"], "aro_deep.v"], d["bench"], "deep.vvp", 60, ["-s", "aro_deep"])["compiled"] or not os.path.exists("deep.vcd"):
        return None
    wanted = {p["id"]: {o[0]: o for o in p["outputs"]} for p in s["parts"]}
    scope, found, clock, now, changes = [], {}, None, 0, []
    for line in open("deep.vcd", errors="replace"):
        w = line.split()
        if not w:
            continue
        if w[0] == "$scope":
            scope.append(w[2])
        elif w[0] == "$upscope":
            scope.pop()
        elif w[0] == "$var":
            inside = ".".join(scope[2:])
            if len(scope) == 1 and int(w[2]) == 1 and re.search(r"cl(?:oc)?k", w[4], re.I) and not clock:
                clock = w[3]
            if inside in wanted and w[4] in wanted[inside] and scope[1] == dut:
                found.setdefault(w[3], []).append((inside, w[4]))
        elif w[0][0] == "#":
            now = int(w[0][1:])
        elif w[0][0] in "01xzXZ":
            if w[0][1:] == clock and w[0][0] == "1":
                changes.append((now, None, None))
            if w[0][1:] in found:
                changes.append((now, w[0][1:], w[0][0].lower()))
        elif w[0][0] in "bB" and len(w) == 2 and w[1] in found:
            changes.append((now, w[1], w[0][1:].lower()))
    if not clock or not found:
        return None
    # The value a part holds in a cycle is the one just before the next rising edge.
    cycles, held, moved, k = [], {}, 0, 0
    while k < len(changes):
        t, code, v = changes[k]
        if code is None:
            cycles.append((t, dict(held), moved)); moved = 0
        elif held.get(code) != v:
            held[code] = v; moved += len(found[code])
        k += 1
    if len(cycles) < 3:
        return None
    busy = [c[2] for c in cycles]
    size = min(MOST_CYCLES, len(cycles))
    # It begins when things start to move after a rest, so the whole story is seen.
    calm = 0.15 * max(busy)
    starts = [i for i in range(1, len(busy) - 1) if busy[i] <= calm < busy[i + 1]] or [0]
    known = lambda i: sum(not set(v) & {"x", "z"} for v in cycles[min(i + size - 1, len(cycles) - 1)][1].values())
    begin = max(starts[:400], key=lambda i: (known(i), sum(busy[i:i + size])))

    def shown(code, v, o):
        if set(v) & {"x", "z"}:
            return "x"
        n = int(v, 2)
        return str(n - (1 << o[1]) if o[2] and len(v) == o[1] and v[0] == "1" else n)
    out = []
    for t, values, _ in cycles[begin:begin + size]:
        row = {}
        for code, v in values.items():
            for part, port in found[code]:
                row.setdefault(part, {})[port] = shown(code, v, wanted[part][port])
        out.append({"t": t, "values": row})
    return {"cycles": out, "tick": tick_seconds("deep.vcd")}


def lively(signals: list):
    """The signals of the test bench over the stretch where most of them move."""
    signals = [x for x in signals if x["kind"] != "integer"][:12]
    changes = sorted({t for x in signals for t, _ in x["at"]})
    if len(changes) < 3:
        return None
    clock = max(signals, key=lambda x: len(x["at"]))
    busy = sorted(t for x in signals if x is not clock for t, _ in x["at"])
    import bisect
    span = min(len(changes) - 1, 44)
    begin = max(range(0, max(1, len(changes) - span), 4), key=lambda k: bisect.bisect(busy, changes[k + span]) - bisect.bisect(busy, changes[k]))
    start, end = changes[begin], changes[begin + span]
    rows = []
    for x in sorted(signals, key=lambda x: (x is not clock, x["bits"] > 1)):
        steps = [p for k, p in enumerate(x["at"]) if p[0] <= end and (k + 1 == len(x["at"]) or x["at"][k + 1][0] != p[0])]
        while len(steps) > 1 and steps[1][0] <= start:
            steps.pop(0)
        rows.append({"name": x["name"][:40], "bits": x["bits"], "at": [[t, shown_value(x, v)[:40]] for t, v in steps]})
    return {"from": start, "to": end, "tick": tick_seconds("wave.vcd"), "signals": rows}


# ---------------------------------------------------------------------------------------------------------------- second opinion
# The tests, the rules and the code come from the same head: a contract that was read wrongly is then wrong in all three, and everything
# passes. So another turn writes a model of the block in Python from its contract alone, without seeing the code. ARO makes the inputs, plays
# them to both and compares every output in every clock cycle. The idea of a reference model in Python next to the design is cocotb's
# (https://github.com/cocotb/cocotb); no code of it is used here.

CYCLES, PLAY_SECONDS = 5000, 10
RESET = re.compile(r"^(?:[a-z]?rst|[a-z]*reset|clear_n|por)(?:_?[a-z0-9]+)*$", re.I)
CLOCK = re.compile(r"^(?:[a-z]*_)?(?:clk|clock|ck)(?:_?i(?:n)?)?$", re.I)

# Runs the model by itself, in an empty folder. It writes, for every cycle, the inputs and what the model expects.
PLAYER = r"""
import ast, builtins, collections, functools, itertools, json, math, random, sys, time
job = json.load(sys.stdin)
real = sys.stdout
def stop(why):
    json.dump({"problem": why}, real); real.flush(); sys.exit(0)
def signed(v, bits):
    v = int(v) & ((1 << bits) - 1)
    return v - (1 << bits) if v >> (bits - 1) else v
def unsigned(v, bits):
    return int(v) & ((1 << bits) - 1)
def split(v, bits, count, sign=False):
    return [(signed if sign else unsigned)(int(v) >> (bits * k), bits) for k in range(count)]
def join(values, bits):
    return sum(unsigned(v, bits) << (bits * k) for k, v in enumerate(values))
class Inputs(dict):
    def __getitem__(self, name):
        if name not in self:
            raise KeyError("there is no input called %r; the inputs are %s" % (name, ", ".join(self)))
        return dict.__getitem__(self, name)
modules = {"math": math, "collections": collections, "itertools": itertools, "functools": functools}
try:
    tree = ast.parse(job["model"])
except SyntaxError as e:
    stop("It is not valid Python: %s (line %s)" % (e.msg, e.lineno))
for x in ast.walk(tree):
    if isinstance(x, (ast.Import, ast.ImportFrom)):
        names = [a.name for a in x.names] if isinstance(x, ast.Import) else [x.module or ""]
        if any(n not in modules for n in names):
            stop("Only math, collections, itertools and functools can be imported (line %d)" % x.lineno)
    word = x.id if isinstance(x, ast.Name) else x.attr if isinstance(x, ast.Attribute) else ""
    if (word.startswith("__") and word != "__init__") or (isinstance(x, ast.Attribute) and word.startswith("_") and not (isinstance(x.value, ast.Name) and x.value.id == "self") and word != "__init__"):
        stop("%s can't be used (line %d)" % (word, x.lineno))
allowed = "abs all any bin bool bytes bytearray dict divmod enumerate filter float frozenset hex int isinstance iter len list map max min next object pow property range reversed round set sorted staticmethod str sum super tuple zip " \
          "ValueError KeyError IndexError Exception StopIteration ZeroDivisionError AssertionError TypeError True False None __build_class__".split()
safe = {n: getattr(builtins, n) for n in allowed}
safe["__import__"] = lambda name, *_: modules[name]
safe["print"] = lambda *_, **__: None
space = {"__builtins__": safe, "__name__": "reference", "signed": signed, "unsigned": unsigned, "split": split, "join": join}
widths = {n: b for n, b, _ in job["inputs"]}
outs = {n: b for n, b, _ in job["outputs"]}
def where(e):
    tb, line = e.__traceback__, None
    while tb:
        if tb.tb_frame.f_code.co_filename == "reference.py":
            line = tb.tb_lineno
        tb = tb.tb_next
    text = job["model"].splitlines()[line - 1].strip() if line else ""
    return "%s: %s%s" % (type(e).__name__, str(e)[:300], " (line %d: %s)" % (line, text[:160]) if line else "")

dice, own = random.Random(job["seed"]), random.Random(job["seed"] + 1)
def wide(b):
    # Anything, the limits, or small pieces that are each at a limit: the cases a sum or a sign goes wrong in.
    kind = dice.random()
    if kind < 0.5:
        return dice.getrandbits(b)
    if kind < 0.75:
        return dice.choice([0, (1 << b) - 1, 1 << (b - 1), (1 << (b - 1)) - 1, 1])
    piece = dice.choice([4, 8, 16])
    same = dice.choice([0, (1 << piece) - 1, 1 << (piece - 1), (1 << (piece - 1)) - 1]) if dice.random() < 0.5 else None
    v = 0
    for k in range(0, b, piece):
        v |= (same if same is not None else dice.choice([0, (1 << piece) - 1, 1 << (piece - 1), (1 << (piece - 1)) - 1, dice.getrandbits(piece)])) << k
    return v & ((1 << b) - 1)

try:
    exec(compile(tree, "reference.py", "exec"), space)
    make = space.get("Reference")
    if not isinstance(make, type):
        stop("There is no class called Reference")
    for need in ("reset", "outputs", *(["clock"] if job["clocked"] else [])):
        if not callable(getattr(make, need, None)):
            stop("The class Reference has no method %s(self%s)" % (need, "" if need == "reset" else ", i"))
    m = make()
    m.reset()
    rows, began = [], time.time()
    often = {n: 0.5 for n in widths}
    hold = 3 if job["reset"] else 0
    for n in range(job["cycles"]):
        if n % 40 == 0:
            often = {k: dice.choice([0.05, 0.3, 0.5, 0.8, 1.0]) for k in widths}
            slow = dice.random() < 0.3
        if job["reset"] and n > 60 and not hold and dice.random() < 1 / 150:
            hold = dice.randint(1, 3)
        i = Inputs((k, (dice.random() < often[k]) * 1 if b == 1 else (rows[-1][0][k] if slow and rows and dice.random() < 0.7 else wide(b))) for k, b, _ in job["inputs"])
        for k, b, sign in job["inputs"]:
            if sign:
                i[k] = signed(dict.__getitem__(i, k), b)
        if hasattr(m, "limit"):
            got = m.limit(i, own)
            i = got if isinstance(got, Inputs) else Inputs(got) if isinstance(got, dict) else i
            if set(i) != set(widths):
                stop("limit(self, i, dice) must give back every input and no other")
        raw = {k: unsigned(dict.__getitem__(i, k), b) for k, b in widths.items()}
        now, expect = hold > 0, {}
        if not now:
            got = m.outputs(i)
            if not isinstance(got, dict):
                stop("outputs(self, i) must give back a dictionary")
            for k, v in got.items():
                if k not in outs:
                    stop("There is no output called %r; the outputs are %s" % (k, ", ".join(outs)))
                if v is not None:
                    expect[k] = unsigned(v, outs[k])
            if job["clocked"]:
                m.clock(i)
        else:
            m.reset()
            hold -= 1
        rows.append((raw, now, expect))
        if time.time() - began > job["seconds"]:
            break
except SystemExit:
    raise
except BaseException as e:
    stop(where(e))
json.dump({"rows": rows}, real)
"""


def play(top: str, rtl: list, p: dict, rows: list, tag: str, seconds: float = 60) -> dict:
    """The same inputs to the design, in Icarus Verilog, which knows "unknown". Inputs change while the clock is low; the outputs are read just before it rises."""
    ins = [(n, len(x["bits"])) for n, x in p["ports"].items() if x["direction"] == "input" and n != p["clock"]]
    outs = [(n, len(x["bits"])) for n, x in p["ports"].items() if x["direction"] == "output"]
    total, at, wires = sum(b for _, b in ins), 0, [".%s(clk)" % p["clock"]] if p["clock"] else []
    for n, b in ins:
        wires.append(".%s(v[%d:%d])" % (n, at + b - 1, at))
        at += b
    with open(tag + "_play.v", "w") as f:
        f.write("`timescale 1ns/1ps\nmodule aro_play;\n  reg [%d:0] v;\n  reg clk = 0;\n%s  integer f, g;\n  %s u(%s);\n  initial begin\n    f = $fopen(\"%s_in.txt\", \"r\");\n    g = $fopen(\"%s_out.txt\", \"w\");\n"
                "    while ($fscanf(f, \"%%h\\n\", v) == 1) begin\n      #4 $fdisplay(g, \"%s\", %s);\n      #1 clk = 1;\n      #4 clk = 0;\n      #1;\n    end\n    $fclose(g);\n    $finish;\n  end\nendmodule\n" % (
                    max(0, total - 1), "".join("  wire [%d:0] o_%d;\n" % (b - 1, k) for k, (_, b) in enumerate(outs)), top,
                    ", ".join([*wires, *(".%s(o_%d)" % (n, k) for k, (n, _) in enumerate(outs))]), p["tag"], tag, " ".join(["%h"] * len(outs)), ", ".join("o_%d" % k for k in range(len(outs)))))
    made = run(["iverilog", "-g2012", "-o", tag + "_play.vvp", "-s", "aro_play", tag + "_play.v", *rtl], 60)
    if made["code"] != 0:
        return {"status": "error", "log": short(made["out"], 1500)}
    ran = run(["vvp", "-N", tag + "_play.vvp"], seconds)
    lines = open(tag + "_out.txt").read().splitlines() if os.path.exists(tag + "_out.txt") else []
    if len(lines) != len(rows):
        return {"status": "error", "log": short("The design stopped after %d of %d clock cycles.\n%s" % (len(lines), len(rows), ran["out"]), 1500)}
    wrong, first, counted, seen = {}, None, {n: 0 for n, _ in outs}, {n: set() for n, _ in outs}
    known = bool(p["reset"])
    got_rows = []
    for n, ((_, _, expect), line) in enumerate(zip(rows, lines)):
        got = dict(zip((x for x, _ in outs), line.split()))
        got_rows.append(got)
        for name, value in expect.items():
            mine = got[name].lower()
            unknown = "x" in mine or "z" in mine
            # Without a reset nothing is promised about a register before something was put into it.
            if unknown and not known:
                continue
            counted[name] += 1
            if len(seen[name]) < 9:
                seen[name].add(value)
            if unknown or int(mine, 16) != value:
                wrong[name] = wrong.get(name, 0) + 1
                first = n if first is None else first
    r = {"status": "different" if wrong else "same", "cycles": len(rows), "resets": sum(1 for a, b in zip([(0, 0, 0), *rows], rows) if b[1] and not a[1]),
         "compared": counted, "never": [n for n, _ in outs if not counted[n]], "values": {n: len(v) for n, v in seen.items()}}
    if wrong:
        r.update({"wrong": wrong, "first": first, "trace": side_by_side(p, rows, got_rows, outs, first)})
    return r


def side_by_side(p: dict, rows: list, got: list, outs: list, first: int) -> str:
    """The cycles before the first difference: what went in, what came out, and what the model expects where that is something else."""
    sign = {n for n, b, s in p["inputs"] if s} | p["signed_out"]
    size = {n: len(x["bits"]) for n, x in p["ports"].items()}

    def say(name: str, v) -> str:
        if isinstance(v, str):
            if set(v.lower()) & {"x", "z"}:
                return "x"
            v = int(v, 16)
        if name in sign and size[name] <= 64:
            return str(v - (1 << size[name]) if v >> (size[name] - 1) else v)
        return str(v) if size[name] <= 16 else "0x%0*x" % ((size[name] + 3) // 4, v)
    out = []
    for n in range(max(0, first - 11), first + 1):
        raw, now, expect = rows[n]
        cells = ["%s=%s" % (k, say(k, v)) for k, v in raw.items()] + (["RESET"] if now else [])
        ends = []
        for name, _ in outs:
            bad = name in expect and (set(got[n][name].lower()) & {"x", "z"} or int(got[n][name], 16) != expect[name])
            ends.append("%s=%s%s" % (name, say(name, got[n][name]), " (the model expects %s)" % say(name, expect[name]) if bad else ""))
        out.append("cycle %d: in %s | out %s" % (n, " ".join(cells), " ".join(ends)))
    return "\n".join(out)[-3500:]


def second_opinion(top: str, rtl: list, model: str, tag: str) -> tuple:
    """(what it found, the inputs and expected outputs for more designs with the same ports)."""
    import sys
    import tempfile
    ports_ = ports(top, rtl, tag)
    if not ports_:
        return {"status": "error", "log": "The ports of the design could not be read."}, None
    if any(x["direction"] == "inout" for x in ports_.values()):
        return {"status": "not_run", "log": "It has a port that is input and output at once."}, None
    one = [n for n, x in ports_.items() if x["direction"] == "input" and len(x["bits"]) == 1]
    clocks_ = [n for n in one if CLOCK.match(n)]
    if clocks(top, rtl, tag) > 1 or len(clocks_) > 1:
        return {"status": "not_run", "log": "It uses more than one clock."}, None
    resets = [n for n in one if RESET.match(n)]
    if len(resets) > 1:
        return {"status": "not_run", "log": "It has more than one reset."}, None
    clock, reset = clocks_[0] if clocks_ else None, resets[0] if resets else None
    low = bool(reset and re.search(r"n$|_b$|_l$", re.sub(r"_in?$", "", reset, flags=re.I), re.I))
    signs = signed_ports(rtl).get(top, set())
    p = {"ports": ports_, "clock": clock, "reset": reset, "tag": tag, "signed_out": signs,
         "inputs": [(n, len(x["bits"]), n in signs) for n, x in ports_.items() if x["direction"] == "input" and n not in (clock, reset)]}
    job = {"model": model, "inputs": p["inputs"], "outputs": [(n, len(x["bits"]), n in signs) for n, x in ports_.items() if x["direction"] == "output"],
           "clocked": bool(clock), "reset": bool(reset), "cycles": CYCLES, "seconds": PLAY_SECONDS, "seed": 11}
    with tempfile.TemporaryDirectory() as empty:
        try:
            ran = subprocess.run([sys.executable, "-I", "-S", "-B", "-c", PLAYER], input=json.dumps(job).encode(), cwd=empty, env={"PATH": ""}, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=left(PLAY_SECONDS + 5))
            got = json.loads(ran.stdout)
        except subprocess.TimeoutExpired:
            got = {"problem": "It never came back: look for a loop without an end."}
        except ValueError:
            got = {"problem": "It stopped: " + ran.stderr.decode("utf-8", "replace")[-300:]}
    if "problem" in got:
        return {"status": "error", "by_model": True, "log": got["problem"][:1200]}, None
    rows = got["rows"]
    order = [(n, len(x["bits"])) for n, x in ports_.items() if x["direction"] == "input" and n != clock]
    with open(tag + "_in.txt", "w") as f:
        for raw, now, _ in rows:
            v, at = 0, 0
            for n, b in order:
                v |= ((int(now) ^ int(low)) if n == reset else raw[n]) << at
                at += b
            f.write("%x\n" % v)
    r = play(top, rtl, p, rows, tag)
    # An input that never moves leaves everything behind it untested.
    r["still"] = [n for n, _, _ in p["inputs"] if len({raw[n] for raw, _, _ in rows[:2000]}) < 2]
    return r, (p, rows)


def block_again(b: dict) -> dict:
    """One block of a larger design: its own tests and proofs, on the files as they are in the end."""
    sim = simulate([*b["files"], b["bench_file"]], b["bench"], "again_%s.vvp" % b["top"], 60)
    out = {"passed": sim["passed"], "checks": len(sim["checks"]), "log": "" if sim["passed"] else sim["log"][-1200:]}
    if b.get("formal"):
        p = prove(b, b["files"], "again_" + b["top"], 40, False)
        out["proof"] = p["status"]
    if b.get("reference") and sim["passed"]:
        out["reference"] = second_opinion(b["top"], b["files"], b["reference"], "again_ref_" + b["top"])[0]["status"]
    return out


def earlier_version(d: dict, e: dict, seconds: float, opinion=None) -> dict:
    """A version that was wrong, given to the tests and rules of the finished one. It shows whether they really see the mistake."""
    sim = simulate([*e["files"], d["bench_file"]], d["bench"], "was%d.vvp" % e["id"], seconds)
    out = {"id": e["id"], "compiled": sim["compiled"], "passed": sim["passed"], "checks": len(sim["checks"]), "failed": [c["name"] for c in sim["checks"] if not c["ok"]][:20],
           "hung": bool(sim["compiled"] and not sim["ended"] and (not sim["timed_out"] or sim["ms"] >= 0.95 * seconds * 1000)),
           "sha256": {n: hashlib.sha256(open(was, "rb").read()).hexdigest() for was, n in e.get("changed", [])}}
    if sim["passed"] and d.get("formal"):
        p = prove(d, e["files"], "was%d" % e["id"], 40)
        out.update({"proof": p["status"], "broken": p.get("broken", [])})
    if sim["passed"] and opinion:
        out["reference"] = play(d["top"], e["files"], opinion[0], opinion[1], "was_ref%d" % e["id"])["status"]
    return out


def faults(d: dict, rtl: list, pool, seconds: float, opinion=None) -> dict:
    """One wrong gate or connection at a time is put into the design. Good tests and proofs notice; what nobody notices was not looked at."""
    read = SLANG % (d["top"], " ".join(rtl)) + "hierarchy -top " + d["top"] + "; proc; flatten; opt; "
    listed = run(["yosys", "-q", "-p", read + "mutate -list %d -seed 7 -o faults.txt; write_rtlil base.il" % FAULTS], 60)
    if listed["code"] != 0:
        return {"tried": 0, "noticed": 0, "by_proof": 0, "by_reference": 0, "missed": []}

    def one(n: int, line: str):
        if time.time() - START > BUDGET * 0.85:
            return None
        name = "fault%d" % n
        if run(["yosys", "-q", "-p", "read_rtlil base.il; %s; opt_clean; write_verilog -noattr %s.v" % (line, name)], 30)["code"] != 0:
            return None
        sim = simulate([name + ".v", d["bench_file"]], d["bench"], name + ".vvp", seconds)
        if not sim["compiled"] or (sim["timed_out"] and sim["ms"] < 0.95 * seconds * 1000):
            return None
        if not sim["passed"]:
            return ("test", "")
        if d.get("formal") and prove(d, [name + ".v"], name, 20, False)["status"] == "failed":
            return ("proof", "")
        if opinion and play(d["top"], [name + ".v"], opinion[0], opinion[1], name + "_ref")["status"] == "different":
            return ("reference", "")
        where = re.search(r"-src (\S+)", line)
        return ("missed", where.group(1)[:120] if where else "")
    got = [x for x in pool.map(lambda x: one(*x), enumerate(open("faults.txt").read().splitlines())) if x]
    return {"tried": len(got), "noticed": sum(k != "missed" for k, _ in got), "by_proof": sum(k == "proof" for k, _ in got), "by_reference": sum(k == "reference" for k, _ in got),
            "missed": sorted({w for k, w in got if k == "missed" and w})}


def recording(name: str, deep: bool) -> list:
    """The signals of a recording: {name, bits, at: [(time, value)]}, the test bench's own first."""
    if not os.path.exists(name) or os.path.getsize(name) > 60_000_000:
        return []
    names, order, scope, now = {}, [], [], 0
    for line in open(name, errors="replace"):
        w = line.split()
        if not w:
            continue
        if w[0] == "$scope":
            scope.append(w[2])
        elif w[0] == "$upscope":
            scope.pop()
        elif w[0] == "$var":
            if w[1] in ("reg", "wire", "logic", "integer") and w[3] not in names and len(scope) <= (2 if deep else 1) and len(order) < 40 and int(w[2]) <= 128 and w[4][0] not in "\\$_":
                names[w[3]] = {"name": ".".join([*scope[1:], w[4]]), "bits": int(w[2]), "at": [], "depth": len(scope), "kind": w[1]}
                order.append(w[3])
        elif w[0][0] == "#":
            now = int(w[0][1:])
        elif w[0][0] in "01xzXZ" and w[0][1:] in names:
            names[w[0][1:]]["at"].append((now, w[0][0].lower()))
        elif w[0][0] in "bB" and len(w) == 2 and w[1] in names:
            names[w[1]]["at"].append((now, w[0][1:].lower()))
    return sorted((names[k] for k in order if names[k]["at"]), key=lambda x: x["depth"])


def shown_value(x: dict, v: str) -> str:
    return v if x["bits"] == 1 else "x" if set(v) & {"x", "z"} else "%x" % int(v, 2)


def table(name: str, end) -> str:
    """The last clock cycles before the fault, one line for each, for whoever has to find the cause."""
    try:
        signals = recording(name, True)
    except (OSError, ValueError, IndexError):
        return ""
    clock = next((x for x in signals if x["bits"] == 1 and re.search(r"cl(?:oc)?k", x["name"], re.I)), None)
    # The proof tool adds signals of its own to a recording.
    signals = [x for x in signals if x is not clock and "_witness_" not in x["name"] and x["name"] != "smt_step"][:16]
    if not signals:
        return ""
    if clock:
        edges = [t for t, v in clock["at"] if v == "1"]
    else:
        edges = sorted({t for x in signals for t, _ in x["at"]})
    edges = [t for t in edges if end is None or t <= end][-14:]
    out = ["time  " + "  ".join(x["name"] for x in signals)]
    for t in edges:
        row = []
        for x in signals:
            before = [v for at, v in x["at"] if at < t or (at == 0 and t == 0)]
            row.append(shown_value(x, before[-1]) if before else "x")
        out.append("%d  %s" % (t, "  ".join(row)))
    return "\n".join(out)[:3500]


# ------------------------------------------------------------------------------------------------------------------ circuit

def number(text: str):
    m = NUM.match(text)
    return float(m.group(1)) * SCALE.get((m.group(2) or "").lower(), 1.0) if m else None


def deck(d: dict, netlist: list, plots: bool) -> str:
    out = ["* ARO", *netlist, ".control", "set noaskquit", "set wr_singlescale", "set numdgt=8"]
    for n, a in enumerate(d["analyses"]):
        kind = a["command"].split()[0].lower()
        out += ["echo ARO_ANALYSIS %d" % n, a["command"]]
        out += ["meas %s %s %s" % (kind, m["name"], m["what"]) for m in a.get("measures", [])] if kind != "op" else \
               ["let %s = %s\nprint %s" % (m["name"], m["what"], m["name"]) for m in a.get("measures", [])]
        if plots and a.get("plot") and kind != "op":
            out.append("wrdata plot%d.txt %s" % (n, " ".join(a["plot"])))
    return "\n".join([*out, "quit 0", ".endc", ".end", ""])


def spice(d: dict, netlist: list, name: str, plots: bool, seconds: float) -> dict:
    with open(name + ".cir", "w") as f:
        f.write(deck(d, netlist, plots))
    ran = run(["ngspice", "-b", name + ".cir"], seconds)
    values = {}
    for a in d["analyses"]:
        for m in a.get("measures", []):
            hit = re.findall(r"^\s*%s\s*=\s*([+-]?[\d.]+(?:e[+-]?\d+)?)" % re.escape(m["name"]), ran["out"], re.M | re.I)
            values[m["name"]] = float(hit[-1]) if hit and math.isfinite(float(hit[-1])) else None
    return {"values": values, "log": ran["out"], "code": ran["code"]}


def vary(netlist: list, tolerance: dict, dice: random.Random) -> list:
    """The same circuit built once from real parts: every resistor, capacitor and coil somewhere inside its tolerance."""
    out = []
    for line in netlist:
        w = line.split()
        t = tolerance.get(w[0][0].upper()) if w and w[0][0].upper() in "RCL" and len(w) >= 4 else None
        v = number(w[3]) if t else None
        if v is not None:
            w[3] = "%.6g" % (v * (1 + dice.uniform(-t, t) / 100))
        out.append(" ".join(w) if v is not None else line)
    return out


def meets(values: dict, needs: list) -> list:
    return [q["measure"] for q in needs if values.get(q["measure"]) is None
            or ("min" in q and values[q["measure"]] < q["min"]) or ("max" in q and values[q["measure"]] > q["max"])]


PINS = {"R": (1, 2), "C": (1, 2), "L": (1, 2), "D": (2, 1), "Q": (1, 3), "M": (1, 3)}
FLOWS = {"D": "@%s[id]", "Q": "@%s[ic]", "M": "@%s[id]", "L": "%s#branch"}


def stress(d: dict, netlist: list) -> list:
    """The voltage, current and heat each rated part sees over time, against its rating. Currents and heat are averages,
    over the whole run or its second half (after start-up), whichever is worse; a coil's current and every voltage are the highest moment."""
    lines = {line.split()[0].lower(): line.split() for line in netlist if line[0].isalpha()}
    parts = [(p, lines[p["ref"].lower()]) for p in d.get("parts", []) if p["ref"].lower() in lines and p["ref"][0].upper() in PINS]
    runs = [a["command"] for a in d["analyses"] if a["command"].split()[0].lower() in ("tran", "op")]
    worst = {}
    for n, command in enumerate(runs[:3]):
        vectors, save = [], []
        for p, w in parts:
            kind = w[0][0].upper()
            nodes = [w[k].lower() for k in PINS[kind]] + ([w[2].lower()] if kind == "M" else [])
            vectors += ["v(%s)" % x for x in nodes if x not in ("0", "gnd")]
            if kind in FLOWS:
                vectors.append(FLOWS[kind] % w[0].lower())
                if kind != "L":
                    save.append(FLOWS[kind] % w[0].lower())
        vectors = sorted(set(vectors))
        if not vectors:
            continue
        with open("stress%d.cir" % n, "w") as f:
            f.write("\n".join(["* ARO", *netlist, ".control", "set noaskquit", "set wr_singlescale", "set numdgt=8", "save all " + " ".join(save), command,
                               "wrdata stress%d.txt %s" % (n, " ".join(vectors)), "quit 0", ".endc", ".end", ""]))
        run(["ngspice", "-b", "stress%d.cir" % n], 60)
        if not os.path.exists("stress%d.txt" % n):
            continue
        rows = [[float(x) for x in line.split()] for line in open("stress%d.txt" % n) if line.strip()]
        rows = [x for x in rows if len(x) == len(vectors) + 1]
        if not rows:
            continue
        at = {v: k + 1 for k, v in enumerate(vectors)}
        time_ = [x[0] for x in rows]
        half = (time_[0] + time_[-1]) / 2

        def series(v):
            return [x[at[v]] for x in rows] if v in at else [0.0] * len(rows)

        def mean(values):
            steps = [(time_[k], time_[k + 1] - time_[k], (values[k] + values[k + 1]) / 2) for k in range(len(rows) - 1)]
            both = []
            for since in (time_[0], half):
                total = sum(t for at_, t, _ in steps if at_ >= since)
                if total > 0:
                    both.append(sum(t * v for at_, t, v in steps if at_ >= since) / total)
            return max(both, key=abs) if both else values[-1]
        for p, w in parts:
            kind = w[0][0].upper()
            a, b = ("v(%s)" % w[k].lower() for k in PINS[kind])
            across = [x - y for x, y in zip(series(a), series(b))]
            seen = {}
            if kind == "R":
                ohms = number(w[3]) if len(w) > 3 else None
                if ohms:
                    seen["watts"] = mean([v * v / ohms for v in across])
                seen["volts"] = max(map(abs, across))
            else:
                # A diode's rating is for the blocking direction: cathode above anode.
                seen["volts"] = max(0.0, max(across)) if kind == "D" else max(map(abs, across))
            if kind in FLOWS:
                flow = series(FLOWS[kind] % w[0].lower())
                seen["amps"] = max(map(abs, flow)) if kind == "L" else abs(mean(flow)) if kind == "D" else math.sqrt(max(0.0, mean([x * x for x in flow])))
                if kind != "L":
                    seen["watts"] = abs(mean([x * y for x, y in zip(across, flow)]))
            if kind == "M":
                gate = [x - y for x, y in zip(series("v(%s)" % w[2].lower()), series(b))]
                seen["gate_volts"] = max(map(abs, gate))
            for what, value in seen.items():
                if p.get(what) and value > worst.get((p["ref"], what), (-1,))[0]:
                    worst[(p["ref"], what)] = (value, p[what])
    return [{"ref": ref, "what": what, "value": float("%.4g" % v), "limit": top, "percent": round(100 * v / top, 1)} for (ref, what), (v, top) in worst.items()]


def circuit(d: dict) -> dict:
    from concurrent.futures import ThreadPoolExecutor
    netlist = [x.rstrip() for x in d["netlist"].splitlines() if x.strip()]
    r = {"tools": {"ngspice": version(["ngspice", "--version"], r"ngspice-(\S+)")}}
    first = spice(d, netlist, "nominal", True, 90)
    errors = [x.strip() for x in first["log"].splitlines() if re.search(r"error|singular|no such|unknown|can't|cannot|failed|too small|aborted", x, re.I)]
    r["simulation"] = {"values": first["values"], "errors": errors[:20], "log": short(first["log"], 3000), "code": first["code"]}
    needs = d.get("needs") or []
    if not needs or meets(first["values"], needs):
        return r
    r["stress"] = stress(d, netlist)
    pool = ThreadPoolExecutor(max_workers=max(2, min(4, os.cpu_count() or 2)))
    own = any(re.match(r"\.(?:temp|options?\b.*\btemp)\b", x, re.I) for x in netlist)
    hot = [] if own else list(pool.map(lambda t: (t, spice(d, [*netlist, ".options temp=%g" % t], "temp%d" % int(t), False, 60)["values"]), d.get("temperatures") or []))
    r["temperatures"] = [{"celsius": t, "values": v, "failed": meets(v, needs)} for t, v in hot]

    def build(n: int):
        if time.time() - START > BUDGET * 0.85:
            return None
        return spice(d, vary(netlist, d.get("tolerance") or {}, random.Random(1000 + n)), "build%d" % n, False, 30)["values"]
    good, bad, low, high = 0, {}, {}, {}
    got = [v for v in pool.map(build, range(BUILDS)) if v]
    for values in got:
        fails = meets(values, needs)
        good += not fails
        for m in fails:
            bad[m] = bad.get(m, 0) + 1
        for k, v in values.items():
            if v is not None:
                low[k], high[k] = min(v, low.get(k, v)), max(v, high.get(k, v))
    r["builds"] = {"tried": len(got), "good": good, "failed": bad, "low": low, "high": high}
    r["earlier"] = [{"id": e["id"], "values": spice(d, [x.rstrip() for x in e["netlist"].splitlines() if x.strip()], "was%d" % e["id"], False, 60)["values"]} for e in d.get("earlier", [])]
    return r


# ------------------------------------------------------------------------------------------------------------------- picture
# One sheet for each design, like the first page of a data sheet: the measured figures, the blocks as they really are in the
# design, and the signals. Every number and line on it comes from the tools' files, none from the model.

INK, SOFT, EDGE, GRID, PAPER, GREEN, RED = "#102414", "#5B6D5F", "#DCE8DE", "#EDF3EE", "#FFFFFF", "#006B24", "#C62828"
LINES = ["#0072B2", "#D55E00", "#009E73", "#CC79A7"]  # Okabe and Ito: told apart by colour-blind readers too
FONTS = "/usr/share/fonts/truetype/noto/Noto%s.ttf"
W, M = 1200, 40


def nice(v: float, unit: str = "") -> str:
    if v == 0:
        return "0" + (" " + unit if unit else "")
    for size, name in ((1e9, "G"), (1e6, "M"), (1e3, "k"), (1, ""), (1e-3, "m"), (1e-6, "µ"), (1e-9, "n"), (1e-12, "p")):
        if abs(v) >= size * 0.9995:
            break
    return ("%.3g" % (v / size)) + (" " + name + unit if name or unit else "")


class Sheet:
    """Drawn at twice the size, so it stays sharp on a phone."""
    def __init__(self, h: int):
        from PIL import Image, ImageDraw, ImageFont
        self.Image, self.Font, self.cache = Image, ImageFont, {}
        self.im = Image.new("RGB", (W * 2, int(h) * 2), PAPER)
        self.d = ImageDraw.Draw(self.im)

    def font(self, size: float, kind: str = "Sans-Regular"):
        key = (size, kind)
        if key not in self.cache:
            self.cache[key] = self.Font.truetype(FONTS % kind, int(size * 2))
        return self.cache[key]

    def width(self, s: str, size: float, kind: str = "Sans-Regular") -> float:
        return self.d.textlength(s, font=self.font(size, kind)) / 2

    def text(self, s: str, x: float, y: float, c: str = INK, size: float = 13, kind: str = "Sans-Regular", anchor: str = "ls", most: float = 0):
        if most:
            while len(s) > 1 and self.width(s, size, kind) > most:
                s = s[:-2].rstrip() + "…"
        self.d.text((x * 2, y * 2), s, fill=c, font=self.font(size, kind), anchor=anchor)

    def line(self, pts: list, c: str, t: float = 1.0):
        self.d.line([(x * 2, y * 2) for x, y in pts], fill=c, width=max(1, round(t * 2)), joint="curve")

    def box(self, x0, y0, x1, y1, fill=None, edge=None, r=6):
        self.d.rounded_rectangle((x0 * 2, y0 * 2, x1 * 2, y1 * 2), r * 2, fill=fill, outline=edge, width=2)

    def save(self, name: str):
        import io
        out = io.BytesIO()
        self.im.save(out, "PNG", optimize=True)
        with open(name, "w") as f:
            f.write(base64.b64encode(out.getvalue()).decode())


def ticks(lo: float, hi: float, n: int = 5) -> list:
    step = 10 ** math.floor(math.log10((hi - lo) / n))
    step *= next(m for m in (1, 2, 5, 10) if (hi - lo) / (step * m) <= n)
    first = math.ceil(lo / step - 1e-9)
    return [k * step for k in range(first, int(math.floor(hi / step + 1e-9)) + 1)]


def facts(d: dict, r: dict) -> list:
    """The figures at the top: (value, what it is, good). good is None when it is only a size."""
    sim, out = r.get("simulation", {}), []
    if d["kind"] == "logic":
        checks = sim.get("checks", [])
        out.append(("%d / %d" % (sum(c["ok"] for c in checks), len(checks)), "checks passed", bool(sim.get("passed"))))
        p = r.get("proof")
        if p:
            word = {"proven": "Proven", "bounded": "First %s cycles" % p.get("cycles"), "failed": "Disproved"}.get(p["status"], "Not settled")
            sure = p["status"] == "proven" and not p.get("idle", True)
            out.append((word if sure or p["status"] != "proven" else "Not valid", "rules, for every input", sure if p["status"] != "bounded" else None))
        f = r.get("faults")
        if f and f["tried"]:
            out.append(("%d / %d" % (f["noticed"], f["tried"]), "planted faults caught", f["noticed"] >= 0.8 * f["tried"]))
        c = r.get("chip")
        if c and c.get("ok"):
            goal = d.get("mhz")
            out.append(("%g MHz" % c["mhz"] if c.get("mhz") else "Fits", "on " + c["device"].split(",")[0], None if not goal or not c.get("mhz") else c["mhz"] >= goal))
        s = r.get("synthesis", {})
        if s.get("ok"):
            out.append(("{:,}".format(s["gates"]), "gates, {:,} flip-flops".format(s["flipflops"]), None))
        return out
    needs, values = d.get("needs") or [], sim.get("values", {})
    bad = meets(values, needs)
    out.append(("%d / %d" % (len(needs) - len(bad), len(needs)), "requirements met", not bad))
    b = r.get("builds")
    if b and b["tried"]:
        out.append(("%d / %d" % (b["good"], b["tried"]), "simulated builds pass", b["good"] >= 0.95 * b["tried"]))
    t = r.get("temperatures")
    if t:
        out.append(("%g to %g °C" % (min(x["celsius"] for x in t), max(x["celsius"] for x in t)), "temperature range", not any(x["failed"] for x in t)))
    if r.get("stress"):
        x = max(r["stress"], key=lambda q: q["percent"])
        out.append(("%g %%" % x["percent"], "of its limit: %s, the hardest worked part" % x["ref"], x["percent"] <= 80))
    return out


def header(s: Sheet, d: dict, r: dict) -> float:
    s.box(M, 34, M + 5, 80, fill=GREEN, r=2)
    s.text(d.get("title") or d.get("top") or "Circuit", M + 18, 58, INK, 23, "Sans-Bold", most=W - 2 * M - 18)
    kind = "Digital design" if d["kind"] == "logic" else "Circuit"
    s.text("%s  ·  every figure on this sheet comes from the tools named below" % kind, M + 18, 79, SOFT, 12.5)
    shown = facts(d, r)[:5]
    y, w = 100, (W - 2 * M - 12 * (len(shown) - 1)) / max(1, len(shown))
    for k, (value, what, good) in enumerate(shown):
        x = M + k * (w + 12)
        s.box(x, y, x + w, y + 74, edge=EDGE, r=8)
        c = INK if good is None else GREEN if good else RED
        s.text(value, x + 14, y + 35, c, 20, "Sans-Bold", most=w - 24)
        s.text(what, x + 14, y + 57, SOFT, 11.5, most=w - 24)
    return y + 74 + 34


def footer(s: Sheet, y: float, r: dict):
    s.line([(M, y), (W - M, y)], EDGE)
    s.text("Checked with " + ", ".join("%s %s" % x for x in r["tools"].items() if x[1]), M, y + 22, SOFT, 11, most=W - 2 * M - 250)
    s.text("ARO  ·  tested in software, not yet built", W - M, y + 22, SOFT, 11, anchor="rs")


def charts(d: dict) -> list:
    out = []
    for n, a in enumerate(d["analyses"]):
        kind = a["command"].split()[0].lower()
        if not a.get("plot") or kind == "op" or not os.path.exists("plot%d.txt" % n):
            continue
        rows = [[float(x) for x in line.split()] for line in open("plot%d.txt" % n) if line.strip()]
        k = len(a["plot"])
        rows = [r for r in rows if len(r) >= k + 1 and all(map(math.isfinite, r))]
        if len(rows) >= 2:
            out.append((a, kind, rows[:: max(1, len(rows) // 4000)]))
    return out[:4]


def few(rows: list, most: int = 240) -> list:
    """Fewer points for a small picture: from each stretch its lowest and its highest, so no peak is lost."""
    if len(rows) <= most:
        return rows
    size, keep = len(rows) / (most / 2), {0, len(rows) - 1}
    for n in range(most // 2):
        part = range(int(n * size), min(len(rows), int((n + 1) * size)))
        if part:
            keep |= {min(part, key=lambda i: rows[i][1]), max(part, key=lambda i: rows[i][1])}
    return [rows[i] for i in sorted(keep)]


def quantity(names: list) -> str:
    kinds = {"dB" if re.match(r"vdb\(", n, re.I) else "V" if re.match(r"v\([^)]*\)$", n, re.I) else "A" if re.match(r"i\(|@|.*#branch$", n, re.I) else "deg" if re.match(r"vp\(", n, re.I) else "" for n in names}
    return kinds.pop() if len(kinds) == 1 else ""


def levels(d: dict, netlist: list, nets: list) -> tuple:
    """The voltage of each net, and what that is: the average over the second half of the first simulation over time, else the voltage at rest."""
    over = next((a for a in d["analyses"] if a["command"].split()[0].lower() == "tran"), None)
    out = ["* ARO", *netlist, ".control", "set noaskquit"]
    if over:
        w = [number(x) for x in over["command"].split()[1:]]
        begin, end = (w[2] or 0) if len(w) > 2 else 0, w[1]
        out += [over["command"], *("meas tran aro%d avg v(%s) from=%.9g to=%.9g" % (n, x, (begin + end) / 2, end * 0.999999) for n, x in enumerate(nets))]
    else:
        out += ["op", *("let aro%d = v(%s)\nprint aro%d" % (n, x, n) for n, x in enumerate(nets))]
    with open("levels.cir", "w") as f:
        f.write("\n".join([*out, "quit 0", ".endc", ".end", ""]))
    ran = run(["ngspice", "-b", "levels.cir"], 40)
    got = {nets[int(m.group(1))]: float(m.group(2)) for m in re.finditer(r"^\s*aro(\d+)\s*=\s*([-+]?[\d.]+(?:e[-+]?\d+)?)", ran["out"], re.M | re.I)}
    return got, "the average voltage in the second half of the simulation over time" if over else "the voltage at rest"


def drawing(d: dict, r: dict):
    """The circuit diagram (aro_schematic.py), only when it says the same circuit as the netlist. A missing one never spoils a checked result."""
    try:
        import aro_schematic as paper
        netlist = [x.rstrip() for x in d["netlist"].splitlines() if x.strip()]
        made = paper.make("\n".join(netlist), d.get("title") or "Circuit", min(12, max(2, BUDGET - 20 - (time.time() - START))))
        volts, made["what"] = levels(d, netlist, list(made["plan"].nets))
        made["volts"] = {n: nice(0 if abs(v) < 1e-4 else v, "V") for n, v in volts.items() if abs(v) < 1e6}
        with open("aro-circuit.sch", "w") as f:
            f.write(made["sch"])
        r["schematic"] = {"ok": True, "parts": made["parts"], "nets": made["nets"]}
        return made
    except Exception as e:  # noqa: BLE001
        r["schematic"] = {"ok": False, "why": str(e)[:300] or type(e).__name__}
        return None


def draw_circuit(d: dict, r: dict, made: dict | None = None) -> bool:
    shown = charts(d)
    if not shown and not made:
        return False
    each, high_ = 300, 0
    if made:
        import aro_schematic as paper
        x0, y0, x1, y1 = paper.size(made)
        k = min(1.3, (W - 2 * M - 20) / (x1 - x0), 760 / (y1 - y0))
        high_ = (y1 - y0) * k + 84
    s = Sheet(208 + high_ + each * len(shown) + 50)
    top = header(s, d, r)
    if made:
        s.text("Circuit", M, top + 12, INK, 14.5, "Sans-Bold")
        s.text("drawn from the tested netlist and read back: %d parts, %d nets, the same circuit%s" % (
            made["parts"], made["nets"], ". Grey: " + made["what"] if made["volts"] else ""), M + 62, top + 12, SOFT, 11.5)
        paper.paint(s, made, (W - (x1 - x0) * k) / 2, top + 40, k, made["volts"], (INK, SOFT, PAPER), LINES[0])
        top += high_
    for i, (a, kind, rows) in enumerate(shown):
        y = top + i * each
        x0, x1, y0, y1 = M + 62, W - M - 10, y + 34, y + each - 62
        log = kind == "ac" and rows[0][0] > 0
        xs = [math.log10(q[0]) if log else q[0] for q in rows]
        ys = [v for q in rows for v in q[1:len(a["plot"]) + 1]]
        lo, hi = min(ys), max(ys)
        pad = (hi - lo) * 0.08 or abs(hi) * 0.1 or 1
        lo, hi, xa, xb = lo - pad, hi + pad, min(xs), max(xs)
        if xb <= xa:
            continue
        px, py = lambda v: x0 + (v - xa) / (xb - xa) * (x1 - x0), lambda v: y1 - (v - lo) / (hi - lo) * (y1 - y0)
        unit = quantity(a["plot"][:4])
        s.text(a.get("title") or a["command"], M, y + 12, INK, 14.5, "Sans-Bold")
        for v in ticks(lo, hi):
            s.line([(x0, py(v)), (x1, py(v))], GRID)
            s.text("%g dB" % round(v, 6) if unit == "dB" else nice(v, unit), x0 - 10, py(v) + 4, SOFT, 11, anchor="rs")
        for v in ([float(e) for e in range(math.ceil(xa), math.floor(xb) + 1)] if log else ticks(xa, xb, 8)):
            s.line([(px(v), y0), (px(v), y1)], GRID)
            s.text(nice(10 ** v if log else v, "Hz" if log else "s" if kind == "tran" else ""), px(v), y1 + 18, SOFT, 11, anchor="ms")
        s.line([(x0, y1), (x1, y1)], "#A9B8AC")
        x = x1
        for j in reversed(range(len(a["plot"][:4]))):
            name = a["plot"][j]
            x -= s.width(name, 12, "SansMono-Regular")
            s.text(name, x, y + 12, INK, 12, "SansMono-Regular")
            s.line([(x - 24, y + 8), (x - 7, y + 8)], LINES[j], 2.5)
            x -= 46
        for j in range(len(a["plot"][:4])):
            s.line([(px(xs[q]), py(v[j + 1])) for q, v in enumerate(rows)], LINES[j], 2)
    footer(s, top + each * len(shown), r)
    s.save("aro-plot.txt")
    return True


def blocks_picture(d: dict):
    """The blocks and the wires between them, read from the synthesised design. Copies of the same block are one box."""
    from PIL import Image
    top = d["top"]
    if run(["yosys", "-q", "-p", "plugin -i slang; read_slang --keep-hierarchy --top %s %s; hierarchy -top %s; opt_clean; write_json blocks.json" % (top, " ".join(d["files"]), top)], 60)["code"] != 0:
        return None
    m = json.load(open("blocks.json"))["modules"]
    main_ = m.get(top)
    if not main_:
        return None
    kind = lambda t: t.lstrip("\\").split("$")[0]
    count, out, into = {}, {}, {}
    for c in main_["cells"].values():
        block = "" if c["type"].startswith("$") else kind(c["type"])
        if block:
            count[block] = count.get(block, 0) + 1
        for port, bits in c["connections"].items():
            way = c.get("port_directions", {}).get(port, "")
            for b in bits:
                if isinstance(b, int):
                    (out if way == "output" else into).setdefault(b, set()).add(block)
    if not count or len(count) > 14:
        return None
    for port, x in main_["ports"].items():
        for b in x["bits"]:
            if isinstance(b, int):
                (out if x["direction"] == "input" else into).setdefault(b, set()).add("in " if x["direction"] == "input" else "out ")
    wires = {}
    clock = {b for n, x in main_["ports"].items() if re.search(r"cl(?:oc)?k|rst|reset", n, re.I) for b in x["bits"] if isinstance(b, int)}
    for b in out:
        if b not in clock:
            for a in out[b]:
                for z in into.get(b, ()):
                    if a != z or count.get(a, 0) > 1:
                        wires[(a, z)] = wires.get((a, z), 0) + 1
    names = {n for w in wires for n in w} | set(count)
    label = {"": "control and\\nconnecting logic", "in ": "inputs", "out ": "outputs"}
    q = lambda n: '"%s"' % n
    g = ["digraph{rankdir=LR;bgcolor=white;nodesep=0.35;ranksep=0.9;node[fontname=\"Noto Sans\",fontsize=13,fontcolor=\"%s\",color=\"%s\",shape=box,style=\"rounded\",penwidth=1.3,margin=\"0.22,0.13\"];"
         "edge[fontname=\"Noto Sans\",fontsize=11,fontcolor=\"%s\",color=\"#7D8F80\",arrowsize=0.7];" % (INK, GREEN, SOFT)]
    for n in sorted(names):
        text = label.get(n, n + ("\\n× %d" % count[n] if count.get(n, 1) > 1 else ""))
        extra = ',color="%s",fontcolor="%s"' % (EDGE if n in ("in ", "out ") else "#A9B8AC", SOFT) if n in label else ',style="rounded,filled",fillcolor="#EAF6EC"'
        g.append('%s[label="%s"%s];' % (q(n), text, extra))
    if "in " in names:
        g.append('{rank=source;"in "}')
    if "out " in names:
        g.append('{rank=sink;"out "}')
    for (a, z), bits in sorted(wires.items()):
        g.append('%s->%s[label=" %d %s ",penwidth=%.1f];' % (q(a), q(z), bits, "bit" if bits == 1 else "bits", min(3, 1 + bits / 128)))
    with open("blocks.dot", "w") as f:
        f.write("\n".join(g) + "}")
    if run(["dot", "-Tpng", "-Gdpi=144", "-o", "blocks.png", "blocks.dot"], 30)["code"] != 0:
        return None
    im = Image.open("blocks.png").convert("RGB")
    most = ((W - 2 * M) * 2, 760)
    k = min(1.0, most[0] / im.width, most[1] / im.height)
    return im.resize((int(im.width * k), int(im.height * k)), Image.LANCZOS) if k < 1 else im


def draw_logic(d: dict, r: dict) -> bool:
    """The figures, the blocks, and the test bench's own signals from the simulator's recording."""
    shown = [x for x in recording("wave.vcd", False) if x["kind"] != "integer"][:14]
    try:
        picture = blocks_picture(d)
    except (OSError, ValueError, KeyError):
        picture = None
    if not shown and not picture:
        return False
    row, high_ = 32, (picture.height / 2 + 62 if picture else 0)
    s = Sheet(208 + high_ + (row * len(shown) + 62 if shown else 0) + 50)
    y = header(s, d, r)
    if picture:
        s.text("Blocks", M, y + 12, INK, 14.5, "Sans-Bold")
        s.text("the wires between them, without clock and reset", M + 62, y + 12, SOFT, 11.5)
        s.im.paste(picture, (int(W - picture.width / 2), int((y + 26) * 2)))
        y += high_
    if shown:
        waves(s, shown, y, row)
        y += row * len(shown) + 62
    footer(s, y, r)
    s.save("aro-plot.txt")
    return True


def waves(s: Sheet, shown: list, top: float, row: int):
    changes = sorted({t for x in shown for t, _ in x["at"]})
    # A long simulation shows its liveliest stretch: where signals other than the clock change most.
    clock = max(shown, key=lambda x: len(x["at"]))
    busy = sorted(t for x in shown if x is not clock or len(shown) == 1 for t, _ in x["at"])
    span, begin = min(len(changes) - 1, 60), 0
    if len(changes) > 61:
        import bisect
        begin = max(range(0, len(changes) - 60, 10), key=lambda k: bisect.bisect(busy, changes[k + 60]) - bisect.bisect(busy, changes[k]))
    start, end = changes[begin], max(changes[begin + span], changes[begin] + 1)
    shown.sort(key=lambda x: (x is not clock, x["bits"] > 1))
    x0, x1 = M + 170, W - M
    px = lambda t: x0 + max(0, min(1, (t - start) / (end - start))) * (x1 - x0)
    s.text("Signals", M, top + 12, INK, 14.5, "Sans-Bold")
    s.text("one part of the simulation" if begin or end < changes[-1] else "the whole simulation", M + 66, top + 12, SOFT, 11.5)
    top += 30
    for v in ticks(start, end, 8):
        s.line([(px(v), top), (px(v), top + row * len(shown))], GRID)
    for i, x in enumerate(shown):
        low, high = top + i * row + 25, top + i * row + 7
        mid = (low + high) / 2
        s.text(x["name"], M, low - 4, INK, 12, "SansMono-Regular", most=130)
        if x["bits"] > 1:
            s.text("[%d]" % x["bits"], M + 158, low - 4, SOFT, 10, anchor="rs")
        steps = [p for k, p in enumerate(x["at"]) if p[0] <= end and (k + 1 == len(x["at"]) or x["at"][k + 1][0] != p[0])]
        while len(steps) > 1 and steps[1][0] <= start:
            steps.pop(0)
        if x["bits"] == 1:
            level = {"0": low, "1": high}
            pts, before = [], None
            for k, (t, v) in enumerate(steps):
                a, b, at = px(t), px(steps[k + 1][0] if k + 1 < len(steps) else end), level.get(v)
                if at is None:
                    s.d.rectangle((a * 2, high * 2, b * 2, low * 2), fill="#FBE3E3")
                    s.line([(a, mid), (b, mid)], RED, 1.5)
                    if pts:
                        s.line(pts, LINES[0], 1.7)
                    pts = []
                else:
                    pts += [(a, at), (b, at)]
                before = v
            if len(pts) > 1:
                s.line(pts, LINES[0], 1.7)
            continue
        for k, (t, v) in enumerate(steps):
            a, b = px(t), px(steps[k + 1][0] if k + 1 < len(steps) else end)
            unknown = bool(set(v) & {"x", "z"})
            slope = min(3.0, (b - a) / 2)
            left_ = a if k == 0 else a + slope
            right_ = b if k + 1 == len(steps) else b - slope
            shape = [(left_, high), (right_, high), *([(b, mid)] if k + 1 < len(steps) else []), (right_, low), (left_, low), *([(a, mid)] if k else [])]
            if b - a >= 1:
                s.d.polygon([(p * 2, q * 2) for p, q in shape], fill="#FBE3E3" if unknown else "#EAF3F9", outline=RED if unknown else LINES[0], width=2)
            value = shown_value(x, v)
            if b - a > s.width(value, 11, "SansMono-Regular") + 10:
                s.text(value, (a + b) / 2, low - 5, INK, 11, "SansMono-Regular", anchor="ms")
    for v in ticks(start, end, 8):
        s.text(nice(v * tick_seconds(), "s"), px(v), top + row * len(shown) + 16, SOFT, 10.5, anchor="ms")


def tick_seconds(name: str = "wave.vcd") -> float:
    with open(name, errors="replace") as f:
        m = re.search(r"\$timescale\s+(\d+)\s*([munpf]?s)", f.read(2000))
    return int(m.group(1)) * {"s": 1, "ms": 1e-3, "us": 1e-6, "ns": 1e-9, "ps": 1e-12, "fs": 1e-15}[m.group(2)] if m else 1.0


def main() -> None:
    with open("design.json") as f:
        d = json.load(f)
    if d["kind"] == "logic":
        result = logic(d)
    else:
        result = circuit(d)
    try:
        made = None if d["kind"] == "logic" else drawing(d, result)
        result["picture"] = draw_logic(d, result) if d["kind"] == "logic" else draw_circuit(d, result, made)
    except Exception as e:  # noqa: BLE001 - a missing picture never spoils a checked result
        result["picture"], result["picture_problem"] = False, "%s: %s" % (type(e).__name__, str(e)[:200])
    if d["kind"] != "logic":
        result["curves"] = [{"title": (a.get("title") or a["command"])[:120], "log": kind == "ac" and rows[0][0] > 0, "xunit": "Hz" if kind == "ac" else "s" if kind == "tran" else "", "unit": quantity(a["plot"][:4]),
                             "x": [float("%.5g" % q[0]) for q in few(rows)], "series": [{"name": n, "y": [float("%.5g" % q[k + 1]) for q in few(rows)]} for k, n in enumerate(a["plot"][:4])]} for a, kind, rows in charts(d)]
    result["sha256"] = {n: hashlib.sha256(open(n, "rb").read()).hexdigest() for n in d.get("record", [])}
    result["seconds"] = round(time.time() - START, 1)
    with open("aro-result.json", "w") as f:
        json.dump(result, f)
    print("checked in %.1f s" % result["seconds"])


if __name__ == "__main__":
    main()
