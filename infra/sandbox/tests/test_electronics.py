"""Good and bad electronics designs, judged by the real tools (supabase/functions/_shared/electronics/eda_runner.py).

A checker that accepts a bad design is worse than none, so most of these designs have one fault on purpose, of a kind that people
make. Runs in the sandbox image (ARO_EDA_RUNNER is the checker's path); skipped where the tools aren't installed.
Local run: ARO_EDA_BIN=<folder of fetch_eda.py>/bin python -m unittest infra/sandbox/tests/test_electronics.py
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
RUNNER = os.environ.get("ARO_EDA_RUNNER") or os.path.join(HERE, "../../../supabase/functions/_shared/electronics/eda_runner.py")
BIN = os.environ.get("ARO_EDA_BIN") or "/opt/aro-eda/bin"
READY = os.path.exists(RUNNER) and os.path.exists(os.path.join(BIN, "yosys")) and shutil.which("ngspice")

FILTER = {
    "kind": "circuit", "title": "1 kHz low-pass filter", "netlist": "V1 in 0 PULSE(0 5 0 1u 1u 5m 10m) AC 1\nR1 in out 1k\nC1 out 0 159n\n",
    "analyses": [{"title": "Frequency response", "command": "ac dec 50 10 100k", "measures": [{"name": "fc", "what": "when vdb(out)=-3"}], "plot": ["vdb(out)"]},
                 {"title": "Step", "command": "tran 5u 10m", "measures": [{"name": "vmax", "what": "max v(out)"}], "plot": ["v(in)", "v(out)"]}],
    "needs": [{"measure": "fc", "min": 850, "max": 1150}, {"measure": "vmax", "min": 4.9, "max": 5.1}],
    "tolerance": {"R": 1, "C": 10, "L": 20}, "temperatures": [0, 70], "parts": [{"ref": "R1", "watts": 0.125}, {"ref": "C1", "volts": 16}],
}
# A MOSFET that switches a 12 V, 1 A lamp from a 5 V signal, through a small resistor that measures the current.
SWITCH = {
    "kind": "circuit", "title": "Lamp switch",
    "netlist": "Vs vs 0 12\nVg in 0 PULSE(0 5 1m 1u 1u 20m 40m)\nRload vs d 12\nM1 d g s 0 power L=1u W=1\nRs s 0 0.1\nRg in g 100\nRp g 0 100k\n.model power NMOS(VTO=2 KP=60u LAMBDA=0.01)\n",
    "analyses": [{"title": "Switching on", "command": "tran 10u 20m", "measures": [{"name": "vlow", "what": "avg v(d) from=10m to=20m"}], "plot": ["v(in)", "v(d)"]}],
    "needs": [{"measure": "vlow", "max": 0.5}], "tolerance": {"R": 1, "C": 10, "L": 20}, "temperatures": [0, 70],
    "parts": [{"ref": "M1", "volts": 30, "amps": 5, "watts": 2, "gate_volts": 10}, {"ref": "Rs", "watts": 0.25}, {"ref": "Rg", "watts": 0.125}, {"ref": "Rp", "watts": 0.125}],
}


def read(name: str) -> str:
    with open(os.path.join(HERE, "electronics", name), encoding="utf-8") as f:
        return f.read()


def check(spec: dict, files: dict) -> dict:
    """One design through the checker, as the sandbox's own unprivileged user when there is one."""
    with tempfile.TemporaryDirectory() as folder:
        for name, text in {**files, "design.json": json.dumps(spec)}.items():
            with open(os.path.join(folder, name), "w", encoding="utf-8") as f:
                f.write(text)
        shutil.copy(RUNNER, os.path.join(folder, "aro_eda_runner.py"))
        shutil.copy(os.path.join(os.path.dirname(os.path.abspath(RUNNER)), "schematic.py"), os.path.join(folder, "aro_schematic.py"))
        who = {}
        if os.geteuid() == 0 and subprocess.run(["id", "sandbox"], capture_output=True).returncode == 0:
            subprocess.run(["chown", "-R", "sandbox", folder], check=True)
            who = {"user": "sandbox", "env": {**os.environ, "HOME": "/home/sandbox"}}
        p = subprocess.run([sys.executable, "-B", "aro_eda_runner.py"], cwd=folder, capture_output=True, text=True, timeout=300, **who)
        with open(os.path.join(folder, "aro-result.json"), encoding="utf-8") if os.path.exists(os.path.join(folder, "aro-result.json")) else open(os.devnull) as f:
            got = f.read()
        if not got:
            raise AssertionError("no result: " + p.stdout[-2000:] + p.stderr[-2000:])
        return json.loads(got)


def names(block: str) -> dict:
    return {"top": block, "bench": "tb_" + block, "bench_file": "tb_%s.sv" % block, "formal": "fv_" + block, "formal_file": "fv_%s.sv" % block}


def logic(block: str, edit=lambda files: None, **more) -> dict:
    """A block of the accelerator in tests/electronics, with a fault put in by `edit`."""
    inner = ["mac_pe"] if block == "systolic" else []
    files = {n: read(n) for b in [*inner, block] for n in (b + ".sv", "tb_%s.sv" % b, "fv_%s.sv" % b)}
    before = dict(files)
    edit(files)
    if edit.__code__.co_code and edit.__name__ != "<lambda>" and files == before:
        raise AssertionError("the fault was not put in")
    return check({"kind": "logic", "title": block, "files": [b + ".sv" for b in [*inner, block]], "covers": True, "mhz": 100, "implement": False, **names(block), **more}, files)


def swap(name: str, old: str, new: str):
    def edit(files):
        if files[name].count(old) != 1:
            raise AssertionError("not found once: " + old)
        files[name] = files[name].replace(old, new)
    return edit


SMALL_TEST = """module tb_x; logic clk=0; logic y; x u(.*); always #5 clk=~clk;
  initial begin repeat (4) @(negedge clk); $display("ARO_CHECK PASS runs"); $display("ARO_END"); $finish; end endmodule
"""


def small(code: str, bench: str, rules: str) -> dict:
    return check({"kind": "logic", "title": "x", "files": ["x.sv"], "covers": False, "implement": False, **names("x")}, {"x.sv": code, "tb_x.sv": bench, "fv_x.sv": rules})


def earlier():
    """The finished block, and three versions before it: one that the tests see, one that hangs nothing and breaks nothing, one that can't be compiled."""
    def put(files):
        good = files["mac_pe.sv"]
        files["was1_mac_pe.sv"] = good.replace("ACC_W'(product)", "ACC_W'($unsigned(product))")
        files["was2_mac_pe.sv"] = "// only a remark is different\n" + good
        files["was3_mac_pe.sv"] = good.replace("endmodule", "")
    return logic("mac_pe", put, earlier=[{"id": n, "files": ["was%d_mac_pe.sv" % n], "changed": [["was%d_mac_pe.sv" % n, "mac_pe.sv"]]} for n in (1, 2, 3)])


CASES = {
    "earlier": earlier,
    "filter_earlier": lambda: check({**FILTER, "earlier": [{"id": 1, "netlist": FILTER["netlist"].replace("159n", "220n")}]}, {}),
    "accelerator": lambda: logic("systolic", implement=True, reference=read("ref_systolic.py"), blocks=[{**names("mac_pe"), "files": ["mac_pe.sv", "systolic.sv"], "reference": read("ref_mac_pe.py")}], record=["mac_pe.sv", "systolic.sv"]),
    "too_early": lambda: logic("systolic", swap("systolic.sv", "2*N - 1)) state <= FINISH", "2*N - 3)) state <= FINISH"), reference=read("ref_systolic.py")),
    "unsigned": lambda: logic("mac_pe", swap("mac_pe.sv", "ACC_W'(product)", "ACC_W'($unsigned(product))")),
    "no_reset": lambda: logic("mac_pe", swap("mac_pe.sv", "      acc       <= '0;\n", "")),
    "overflow": lambda: logic("mac_pe", swap("mac_pe.sv", "acc <= acc + ACC_W'(product)", "acc <= acc + ACC_W'(product[14:0])")),
    # Two counters on different clocks are not equal. A tool that takes both for one clock calls this proven.
    "two_clocks": lambda: small(
        "module x(input logic clk, input logic clk2, output logic y);\n  logic [1:0] a = 0, b = 0;\n  always_ff @(posedge clk) a <= a + 1'b1;\n  always_ff @(posedge clk2) b <= b + 1'b1;\n  assign y = a == b;\nendmodule\n",
        SMALL_TEST.replace("logic clk=0;", "logic clk=0; wire clk2 = clk;"),
        "module fv_x(input logic clk, input logic clk2);\n  logic y;\n  x u(.*);\n  always_comb always_equal: assert (y);\nendmodule\n"),
    # One bit goes over unprotected, the other one through two registers.
    "crossing": lambda: small(
        "module x(input logic clk, input logic clk2, output logic y, output logic z);\n  logic [1:0] a = 0;\n  logic s1 = 0, s2 = 0;\n  always_ff @(posedge clk) a <= a + 1'b1;\n"
        "  always_ff @(posedge clk2) begin y <= a[0] ^ s2; s1 <= a[1]; s2 <= s1; end\n  assign z = s2;\nendmodule\n",
        SMALL_TEST.replace("logic clk=0;", "logic clk=0; wire clk2 = clk; logic z;"),
        "module fv_x(input logic clk, input logic clk2);\n  logic y, z;\n  x u(.*);\n  always_comb fine: assert (z || !z);\nendmodule\n"),
    # Never reset. One simulator lets "unknown" take the harmless branch, the other one starts at 0: both find nothing.
    "no_start": lambda: small(
        "module x(input logic clk, output logic y);\n  logic [1:0] s;\n  always_ff @(posedge clk) if (s == 2'd3) s <= 2'd3; else s <= 2'd0;\n  assign y = s == 2'd3;\nendmodule\n",
        SMALL_TEST.replace('$display("ARO_CHECK PASS runs");', 'if (y) $display("ARO_CHECK FAIL off"); else $display("ARO_CHECK PASS off");'),
        "module fv_x(input logic clk);\n  logic y;\n  x u(.*);\n  always_comb fine: assert (y || !y);\nendmodule\n"),
    "contradiction": lambda: small(
        "module x(input logic clk, output logic y);\n  logic [3:0] n = 0;\n  always_ff @(posedge clk) n <= n + 1'b1;\n  assign y = n == 3;\nendmodule\n", SMALL_TEST,
        "module fv_x(input logic clk, input logic in);\n  logic y;\n  x u(.*);\n  always_ff @(posedge clk) begin\n    assume (in);\n    assume (!in);\n    never_three: assert (!y);\n  end\nendmodule\n"),
    "latch": lambda: small(
        "module x(input logic clk, output logic y);\n  logic d = 0;\n  always_ff @(posedge clk) d <= !d;\n  always_comb if (clk) y = d;\nendmodule\n", SMALL_TEST,
        "module fv_x(input logic clk);\n  logic y;\n  x u(.*);\n  always_comb fine: assert (y || !clk);\nendmodule\n"),
    "filter": lambda: check(FILTER, {}),
    "filter_off": lambda: check({**FILTER, "netlist": FILTER["netlist"].replace("159n", "220n")}, {}),
    "filter_loose": lambda: check({**FILTER, "tolerance": {"R": 5, "C": 40, "L": 20}}, {}),
    "switch": lambda: check(SWITCH, {}),
    "switch_weak": lambda: check({**SWITCH, "parts": [{"ref": "M1", "volts": 10, "amps": 0.5, "watts": 2, "gate_volts": 4}, {"ref": "Rs", "watts": 0.06}]}, {}),
    # Models that are wrong themselves, lazy, or want more than they may.
    "model_wrong": lambda: logic("mac_pe", reference=read("ref_mac_pe.py").replace('i["a_in"] * i["b_in"]', 'abs(i["a_in"]) * i["b_in"]')),
    "model_lazy": lambda: logic("mac_pe", reference=read("ref_mac_pe.py").replace(', "acc": self.total', '')),
    "model_reads_files": lambda: logic("mac_pe", reference="import os\n" + read("ref_mac_pe.py")),
    "model_never_ends": lambda: logic("mac_pe", reference=read("ref_mac_pe.py").replace("        if i[", "        while True: pass\n        if i[", 1)),
    "diode_heat": lambda: check({
        "kind": "circuit", "title": "Diode", "netlist": "V1 a 0 5\nR1 a k 1k\nD1 k 0 d\n.model d D(IS=1e-14)\n", "analyses": [{"title": "Rest", "command": "op", "measures": [{"name": "vd", "what": "v(k)"}], "plot": []}],
        "needs": [{"measure": "vd", "min": 0.6, "max": 0.75}], "tolerance": {"R": 1}, "temperatures": [0, 125], "parts": [{"ref": "R1", "watts": 0.125}, {"ref": "D1", "volts": 50, "amps": 0.1}]}, {}),
    "broken_netlist": lambda: check({**FILTER, "netlist": "V1 in 0 5\nR1 in out 1k\nD1 out 0 missing\n"}, {}),
}


@unittest.skipUnless(READY, "the electronics tools are not installed here")
class Electronics(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs = {name: pool.submit(run) for name, run in CASES.items()}
            cls.got = {name: job.result() for name, job in jobs.items()}

    def test_a_good_accelerator_passes_every_step(self):
        r = self.got["accelerator"]
        self.assertTrue(r["simulation"]["passed"] and len(r["simulation"]["checks"]) == 24, r["simulation"]["log"])
        self.assertTrue(r["second_simulation"]["passed"], r["second_simulation"])
        self.assertGreater(r["second_simulation"]["coverage"]["reached"], 30)
        self.assertTrue(r["gates_simulation"]["passed"])
        self.assertEqual((r["proof"]["status"], r["proof"]["idle"], r["proof"]["reached"]), ("proven", False, True), r["proof"])
        self.assertEqual((r["lint"]["errors"], r["lint"]["warnings"], r["synthesis"]["latches"]), (0, [], 0))
        self.assertGreaterEqual(r["faults"]["noticed"], 14, r["faults"])
        self.assertTrue(r["chip"]["ok"] and r["chip"]["mhz"] > 80 and r["chip"]["used"]["multipliers"][0] == 16, r["chip"])
        path = r["chip"]["path"]
        self.assertTrue(path["steps"] > 3 and abs(path["ns"] - path["logic_ns"] - path["wire_ns"]) < 0.1 and abs(1000 / path["ns"] - r["chip"]["mhz"]) < 1, path)
        self.assertEqual(r["blocks"]["mac_pe"]["proof"], "proven")
        self.assertTrue(r["picture"], r.get("picture_problem"))
        self.assertEqual(len(r["sha256"]["systolic.sv"]), 64)

    def test_what_an_explanation_may_draw_from(self):
        """The blocks and wires as Yosys reads them, and what they held in the simulation: signed numbers with their sign."""
        s = self.got["accelerator"]["structure"]
        self.assertEqual([len(s["parts"]), {p["block"] for p in s["parts"]}], [16, {"mac_pe"}])
        wires = {(w["from"], w["to"]): w["bits"] for w in s["wires"]}
        self.assertEqual([wires.get(("g_row[0].g_col[0].pe", "g_row[0].g_col[1].pe")), wires.get(("g_row[0].g_col[0].pe", "g_row[1].g_col[1].pe"))], [9, None])
        values = [int(p["acc"]) for c in s["run"]["cycles"] for p in c["values"].values() if p["acc"] != "x"]
        self.assertTrue(len(s["run"]["cycles"]) == 16 and min(values) < 0 < max(values), values[:20])
        w = self.got["accelerator"]["waves"]
        self.assertTrue(w["signals"][0]["name"] == "clk" and all(x["at"] for x in w["signals"]), w["signals"][0])
        curve = self.got["filter"]["curves"][0]
        self.assertTrue(curve["log"] and len(curve["x"]) == len(curve["series"][0]["y"]) <= 260, curve["title"])

    def test_a_wrong_version_is_given_to_the_final_tests(self):
        one, two, three = self.got["earlier"]["earlier"]
        self.assertTrue(one["compiled"] and not one["passed"] and one["failed"] and not one["hung"], one)
        self.assertEqual([two["passed"], two["proof"], two["broken"], three["compiled"]], [True, "proven", [], False])
        self.assertEqual(len({one["sha256"]["mac_pe.sv"], two["sha256"]["mac_pe.sv"], three["sha256"]["mac_pe.sv"]}), 3)
        self.assertTrue(self.got["filter_earlier"]["earlier"][0]["values"]["fc"] < 850 < self.got["filter_earlier"]["simulation"]["values"]["fc"])

    def test_an_independent_model_agrees_with_a_good_design(self):
        r = self.got["accelerator"]
        self.assertEqual((r["reference"]["status"], r["reference"]["cycles"], r["reference"]["never"]), ("same", 5000, []), r["reference"])
        self.assertGreater(r["reference"]["resets"], 5)
        self.assertEqual(r["blocks"]["mac_pe"]["reference"], "same")

    def test_an_independent_model_sees_what_the_tests_do_not(self):
        r = self.got["too_early"]
        self.assertTrue(r["simulation"]["passed"])
        self.assertEqual(r["reference"]["status"], "different")
        self.assertIn("done", r["reference"]["wrong"])
        self.assertTrue(r["reference"]["trace"])

    def test_a_bad_model_says_nothing_about_the_design(self):
        self.assertEqual(list(self.got["model_wrong"]["reference"]["wrong"]), ["acc"])
        self.assertEqual((self.got["model_lazy"]["reference"]["status"], self.got["model_lazy"]["reference"]["never"]), ("same", ["acc"]))
        for name in ("model_reads_files", "model_never_ends"):
            r = self.got[name]["reference"]
            self.assertEqual((r["status"], r["by_model"]), ("error", True), r)
            self.assertTrue(self.got[name]["simulation"]["passed"])

    def test_a_circuit_comes_with_its_diagram(self):
        for name in ("filter", "switch", "diode_heat"):
            self.assertTrue(self.got[name]["schematic"]["ok"], self.got[name]["schematic"])
        self.assertEqual((self.got["switch"]["schematic"]["parts"], self.got["switch"]["schematic"]["nets"]), (7, 6))
        self.assertTrue(self.got["switch"]["picture"])

    def test_only_the_proof_sees_a_result_that_is_ready_too_early(self):
        r = self.got["too_early"]
        self.assertTrue(r["simulation"]["passed"] and r["second_simulation"]["passed"] and r["gates_simulation"]["passed"])
        self.assertEqual(r["proof"]["status"], "failed")
        self.assertEqual(r["proof"]["broken"], ["R5_done_exactly_nine_cycles_after_the_last_column"])
        self.assertIn("taken", r["proof"]["trace"])

    def test_the_tests_see_wrong_arithmetic_and_a_missing_reset(self):
        for name in ("unsigned", "no_reset", "overflow"):
            self.assertFalse(self.got[name]["simulation"]["passed"], name)
            self.assertTrue(any(not c["ok"] for c in self.got[name]["simulation"]["checks"]), name)
            self.assertEqual(self.got[name]["proof"]["status"], "failed", name)

    def test_two_clocks_are_not_taken_for_one(self):
        r = self.got["two_clocks"]
        self.assertEqual((r["clocks"], r["proof"]["status"]), (2, "failed"), r["proof"])

    def test_signals_between_clocks_are_followed(self):
        r = self.got["crossing"]
        self.assertEqual([(x["from"], x["to"], x["kind"]) for x in r["crossings"]], [("a", "y", "bare"), ("a", "s1", "safe")], r)

    def test_registers_that_wake_up_with_anything(self):
        r = self.got["no_start"]
        self.assertTrue(r["simulation"]["passed"] and r["second_simulation"]["passed"])
        self.assertEqual((r["second_simulation"]["power_up"]["passed"], r["second_simulation"]["power_up"]["failed"]), (False, ["off"]))
        self.assertTrue(self.got["accelerator"]["second_simulation"]["power_up"]["passed"])

    def test_a_proof_under_impossible_assumptions_does_not_count(self):
        self.assertTrue(self.got["contradiction"]["proof"]["idle"], self.got["contradiction"]["proof"])

    def test_a_latch_is_seen(self):
        self.assertEqual(self.got["latch"]["synthesis"]["latches"], 1)

    def test_circuits(self):
        r = self.got["filter"]
        # 1 / (2 pi R C), and -3 dB is a little under 1/sqrt(2).
        self.assertAlmostEqual(r["simulation"]["values"]["fc"], 998.6, delta=3)
        self.assertEqual((r["builds"]["tried"], r["builds"]["good"]), (100, 100), r["builds"])
        self.assertEqual([t["failed"] for t in r["temperatures"]], [[], []])
        self.assertTrue(r["picture"], r.get("picture_problem"))
        self.assertLess(self.got["filter_off"]["simulation"]["values"]["fc"], 850)
        self.assertNotIn("builds", self.got["filter_off"])
        self.assertLess(self.got["filter_loose"]["builds"]["good"], 80)
        self.assertIsNone(self.got["broken_netlist"]["simulation"]["values"]["fc"])

    def test_the_load_on_the_parts(self):
        load = {(x["ref"], x["what"]): x for x in self.got["switch"]["stress"]}
        # Nearly 1 A through 0.1 ohm: about 0.09 W. The transistor blocks 12 V.
        self.assertAlmostEqual(load[("Rs", "watts")]["value"], 0.09, delta=0.02)
        self.assertAlmostEqual(load[("M1", "volts")]["value"], 12, delta=0.1)
        self.assertAlmostEqual(load[("M1", "amps")]["value"], 0.95, delta=0.08)
        self.assertAlmostEqual(load[("M1", "gate_volts")]["value"], 5, delta=0.2)
        self.assertLess(max(x["percent"] for x in load.values()), 80)
        weak = {(x["ref"], x["what"]): x["percent"] for x in self.got["switch_weak"]["stress"]}
        self.assertTrue(all(weak[k] > 100 for k in (("M1", "volts"), ("M1", "amps"), ("M1", "gate_volts"), ("Rs", "watts"))), weak)

    def test_heat_changes_a_diode(self):
        hot = {t["celsius"]: t for t in self.got["diode_heat"]["temperatures"]}
        self.assertEqual(hot[125]["failed"], ["vd"])
        self.assertLess(hot[125]["values"]["vd"], hot[0]["values"]["vd"] - 0.15)


if __name__ == "__main__":
    unittest.main()
