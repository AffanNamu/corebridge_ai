"""The circuit diagrams (supabase/functions/_shared/electronics/schematic.py): is the drawing the circuit that was simulated?

ARO reads every drawing back from its own lines. Here the program xschem does the same with its own netlister, when it is installed
(apt-get install xschem); then a mistake in ARO's reader can't hide one in ARO's drawer.
"""
import importlib.util
import os
import re
import shutil
import subprocess
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
FILE = os.environ.get("ARO_SCHEMATIC") or os.path.join(HERE, "../../../supabase/functions/_shared/electronics/schematic.py")
spec = importlib.util.spec_from_file_location("aro_schematic", FILE)
paper = importlib.util.module_from_spec(spec)
import sys  # noqa: E402
sys.modules["aro_schematic"] = paper       # the drawer starts several processes, which look it up by name
spec.loader.exec_module(paper)

CIRCUITS = {
    "filter": "V1 in 0 PULSE(0 5 0 1u 1u 5m 10m) AC 1\nR1 in out 1k\nC1 out 0 159n\n",
    "switch": "Vs vs 0 12\nVg in 0 PULSE(0 5 1m 1u 1u 20m 40m)\nRload vs d 12\nM1 d g s 0 power L=1u W=1\nRs s 0 0.1\nRg in g 100\nRp g 0 100k\n.model power NMOS(VTO=2 KP=60u LAMBDA=0.01)\n",
    "amplifier": "Vcc vcc 0 12\nVin in 0 SIN(0 10m 1k) AC 1\nRs in a 1k\nC1 a b 10u\nR1 vcc b 47k\nR2 b 0 10k\nQ1 c b e bc547\nRc vcc c 4.7k\nRe e 0 1k\nCe e 0 100u\nC2 c out 10u\nRL out 0 100k\n.model bc547 NPN(BF=300 IS=1e-14)\n",
    "opamp": "Vp vcc 0 12\nVn vee 0 -12\nV1 in 0 SIN(0 0.1 1k)\nR1 in n 1k\nR2 n out 10k\nC1 n out 1n\nR3 p 0 910\nX1 p n vcc vee out myop\nRL out 0 10k\n.subckt myop inp inn vcc vee out\nE1 x 0 inp inn 100k\nR1 x out 10\n.ends\n",
    "buck": "Vin vin 0 24\nVg g 0 PULSE(0 10 0 20n 20n 2u 5u)\nS1 vin sw g 0 SW1\nD1 0 sw dsch\nL1 sw out 47u\nRl out o2 0.05\nC1 o2 x 100u\nResr x 0 0.02\nRload o2 0 5\nCin vin 0 10u\n.model SW1 SW(VT=5 VH=1 RON=0.02 ROFF=10Meg)\n.model dsch D(IS=1e-6 RS=0.02)\n",
    "supply": "Vac a b SIN(0 17 50)\nD1 a p d1\nD2 b p d1\nD3 0 a d1\nD4 0 b d1\nC1 p 0 1000u\nR1 p z 220\nD5 0 z zen\nQ1 p z out tip\nRL out 0 50\nRg b 0 10Meg\n.model d1 D(IS=1e-9)\n.model zen D(BV=12 IBV=5m)\n.model tip NPN(BF=50)\n",
    "gates": "Vdd vdd 0 1.8\nVin in 0 PULSE(0 1.8 0 1n 1n 5n 10n)\nVb vb 0 0.9\nM1 out in vdd vdd p1 W=2u L=0.18u\nM2 out in 0 0 n1 W=1u L=0.18u\nM3 q out vdd vdd p1 W=2u L=0.18u\nM4 q out s 0 n1 W=1u L=0.18u\nR1 s 0 100\nCl q 0 10f\n.model n1 NMOS(VTO=0.5)\n.model p1 PMOS(VTO=-0.5)\n",
    # Braces, quotes, continued lines and a net called gnd.
    "words": "V1 in GND 1\nE1 out 0 in fb 1e5\nR1 out fb {2*5k}\nR2 fb gnd 1k\nBx y 0 V=v(out)*2+{1}\nBz z 0\n+ V='v(out)'\nR3 y z 1k\n",
}


def lines(text: str) -> list:
    """The parts of a netlist, the same way whoever wrote it."""
    text = re.sub(r"(?ims)^\.subckt.*?^\.ends[^\n]*\n?", "", text)
    return sorted(" ".join(re.sub(r"\s+", " ", w) for w in paper.words(re.sub(r"\bgnd\b", "0", x, flags=re.I))).lower() for x in paper.joined(text) if x[0] not in ".*")


class Schematic(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.made = {n: paper.make(c, n, 6) for n, c in CIRCUITS.items()}

    def test_every_drawing_is_the_circuit(self):
        for name, netlist in CIRCUITS.items():
            with self.subTest(name):
                self.assertEqual(paper.differences(paper.read(netlist), paper.read_back(self.made[name]["sch"])), [])

    @unittest.skipUnless(shutil.which("xschem"), "xschem is not installed")
    def test_xschem_reads_the_same_circuit(self):
        for name, netlist in CIRCUITS.items():
            with self.subTest(name), tempfile.TemporaryDirectory() as d:
                with open(os.path.join(d, "circuit.sch"), "w") as f:
                    f.write(self.made[name]["sch"])
                p = subprocess.run(["xschem", "-n", "-s", "-q", "-x", "-r", "-i", "-o", d, "-N", "out.spice", os.path.join(d, "circuit.sch")], cwd=d, env={**os.environ, "HOME": d}, capture_output=True, text=True, timeout=60)
                with open(os.path.join(d, "out.spice")) as f:
                    self.assertEqual(lines(f.read()), lines(netlist), p.stdout + p.stderr)

    def test_a_drawing_that_lies_is_noticed(self):
        sch, circuit = self.made["amplifier"]["sch"], paper.read(CIRCUITS["amplifier"])
        wires = [x for x in sch.splitlines() if x.startswith("N ")]
        missed = [w for w in wires if not self.wrong(circuit, sch.replace(w + "\n", "", 1))]
        self.assertEqual(missed, [], "a wire was taken out and nothing was said")
        self.assertTrue(self.wrong(circuit, sch.replace('value="47k"', 'value="4.7k"', 1)))
        x = wires[0].split()
        self.assertTrue(self.wrong(circuit, sch.replace(wires[0], wires[0] + "\nN %s %s 5000 %s {}\nN 5000 %s 5000 5000 {}\nC {aro_ground.sym} 5000 5000 0 0 {name=l99 lab=0}" % (x[1], x[2], x[2], x[2]), 1)))

    def wrong(self, circuit: dict, sch: str) -> list:
        try:
            return paper.differences(circuit, paper.read_back(sch))
        except ValueError as e:
            return [str(e)]

    def test_wires_keep_off_the_parts(self):
        for name, made in self.made.items():
            plan = made["plan"]
            for k, p in enumerate(plan.parts):
                w = plan.ways[k][plan.way[k]]
                x0, y0, x1, y1 = (v + (plan.x[k] if i % 2 == 0 else plan.y[k]) for i, v in enumerate(w["body"]))
                pins = {(plan.x[k] + x, plan.y[k] + y) for x, y in w["pins"]}
                for net, ws in made["found"]["wires"].items():
                    for a in ws:
                        inside = max(min(a[0], a[2]), x0 + 1) <= min(max(a[0], a[2]), x1 - 1) and max(min(a[1], a[3]), y0 + 1) <= min(max(a[1], a[3]), y1 - 1)
                        self.assertFalse(inside and not pins & {a[:2], a[2:]}, "%s: a wire of %s runs through %s" % (name, net, p["ref"]))

    def test_what_cannot_be_drawn_is_said(self):
        with self.assertRaisesRegex(ValueError, "too many"):
            paper.make("\n".join("R%d a%d a%d 1k" % (k, k, k + 1) for k in range(80)), "x")
        with self.assertRaisesRegex(ValueError, "can't be drawn"):
            paper.make("P1 a b c 1k\nR1 a b 1k", "x")


if __name__ == "__main__":
    unittest.main()
