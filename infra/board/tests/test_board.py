"""ARO's board tool (supabase/functions/_shared/electronics/pcb_runner.py) with the real KiCad and the real router: good boards
pass, wrong designs are refused in words, a damaged board is noticed, and the current calculation agrees with the formula.

  ARO_JAVA=... ARO_FREEROUTING=... python3 -B infra/board/tests/test_board.py       (needs KiCad 10, numpy, scipy, Pillow)
"""

import copy
import json
import math
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
RUNNER = os.environ.get("ARO_BOARD_RUNNER", HERE + "/../../../supabase/functions/_shared/electronics/pcb_runner.py")
sys.path.insert(0, os.path.dirname(os.path.abspath(RUNNER)))
import pcb_runner as r  # noqa: E402
import pcbnew  # noqa: E402

EXAMPLES = pathlib.Path(HERE).parent / "examples"


def example(name):
    return json.loads((EXAMPLES / (name + ".json")).read_text())


def faults(change, name="sensor"):
    d = example(name)
    change(d)
    try:
        r.check(d)
    except r.Wrong as e:
        return str(e)
    return ""


class Current(unittest.TestCase):
    """A track of known size: U = I * rho * l / (w * t)."""

    def track(self, dx, dy, w, via=False, amps=2):
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder)
        b = pcbnew.NewBoard(folder + "/bar.kicad_pcb")
        net = pcbnew.NETINFO_ITEM(b, "/X")
        b.Add(net)

        def at(x, y):
            return pcbnew.VECTOR2I(r.MM(100 + x), r.MM(100 + y))
        for ref, x, y in (("A1", 0, 0), ("B1", dx, dy)):
            f = pcbnew.FOOTPRINT(b)
            f.SetReference(ref)
            p = pcbnew.PAD(f)
            p.SetNumber("1")
            p.SetShape(pcbnew.PAD_SHAPE_CIRCLE)
            p.SetAttribute(pcbnew.PAD_ATTRIB_SMD)
            p.SetSize(pcbnew.VECTOR2I(r.MM(w), r.MM(w)))
            layers = pcbnew.LSET()
            layers.AddLayer(pcbnew.B_Cu if via and ref == "B1" else pcbnew.F_Cu)
            p.SetLayerSet(layers)
            f.Add(p)
            p.SetNet(net)
            b.Add(f)
            f.SetPosition(at(x, y))
        for x0, y0, x1, y1, layer in ([(0, 0, dx / 2, dy / 2, pcbnew.F_Cu), (dx / 2, dy / 2, dx, dy, pcbnew.B_Cu)] if via else [(0, 0, dx, dy, pcbnew.F_Cu)]):
            t = pcbnew.PCB_TRACK(b)
            t.SetStart(at(x0, y0))
            t.SetEnd(at(x1, y1))
            t.SetWidth(r.MM(w))
            t.SetLayer(layer)
            t.SetNet(net)
            b.Add(t)
        if via:
            v = pcbnew.PCB_VIA(b)
            v.SetPosition(at(dx / 2, dy / 2))
            v.SetWidth(r.MM(0.6))
            v.SetDrill(r.MM(0.3))
            v.SetNet(net)
            b.Add(v)
        e = pcbnew.PCB_SHAPE(b, pcbnew.SHAPE_T_RECTANGLE)
        e.SetLayer(pcbnew.Edge_Cuts)
        e.SetStart(at(-5, -5))
        e.SetEnd(at(dx + 5, dy + 5))
        b.Add(e)
        got = r.flow(b, {"net": "X", "from": "A1.1", "to": {"B1.1": amps}}, folder)
        want = 1000 * amps * (r.RHO * math.hypot(dx, dy) / (w * r.OZ_MM) + (r.RHO * 1.6 / (math.pi * 0.3 * r.PLATING) if via else 0))
        return got, want

    def test_straight_tracks(self):
        for w in (0.2, 0.5, 1.4):
            got, want = self.track(40, 0, w)
            self.assertAlmostEqual(got["drop_mv"] / want, 1, delta=0.035, msg=str((w, got, want)))
            self.assertAlmostEqual(got["worst"]["amps"], 2, delta=0.06)

    def test_slanted_tracks_are_never_too_good(self):
        for dx, dy in ((28.3, 28.3), (30, 10)):
            got, want = self.track(dx, dy, 0.5)
            self.assertGreater(got["drop_mv"] / want, 0.99)
            self.assertLess(got["drop_mv"] / want, 1.12)
            self.assertAlmostEqual(got["worst"]["amps"], 2, delta=0.12)

    def test_plated_hole(self):
        got, want = self.track(40, 0, 0.5, via=True)
        self.assertAlmostEqual(got["drop_mv"] / want, 1, delta=0.03)

    def test_too_much_current_is_seen(self):
        got, _ = self.track(20, 0, 0.2, amps=3)
        self.assertGreater(got["worst"]["percent"], 100)

    def test_widths_of_the_standard(self):
        for amps, mm in ((0.5, 0.12), (1, 0.3), (2, 0.79)):  # IPC-2221, 10 degrees, 35 um
            self.assertAlmostEqual(r.width_for(amps), mm, delta=0.02)


class Design(unittest.TestCase):
    def test_the_examples_are_right(self):
        for name in ("sensor", "supply"):
            r.check(example(name))

    def test_wrong_designs_are_refused_in_words(self):
        def two_nets(d):
            d["nets"]["CC1"].append("U1.2")

        def no_pin(d):
            d["nets"]["GND"].append("U1.99")

        def no_footprint(d):
            d["parts"][0]["footprint"] = "Connector_USB:USB_C_Nothing"

        def forgotten(d):
            d["unused"].pop()

        def too_high(d):
            d["volts"]["+3V3"] = [4.8, 5.2]

        def weak_capacitor(d):
            next(p for p in d["parts"] if p["ref"] == "C1")["value"] = "10uF 6.3V"
        self.assertIn("U1.2", faults(two_nets))
        self.assertIn("U1", faults(no_pin))
        self.assertIn("99", faults(no_pin))
        self.assertIn("USB_C", faults(no_footprint))
        self.assertIn("B8 (SBU2)", faults(forgotten))
        self.assertIn("+3V3", faults(too_high))
        self.assertIn("C1", faults(weak_capacitor))


class Boards(unittest.TestCase):
    """The whole way, two boards at once."""

    @classmethod
    def setUpClass(cls):
        cls.root = tempfile.mkdtemp()

        def make(job):
            name, d, seconds = job
            json.dump(d, open("%s/%s.json" % (cls.root, name), "w"))
            subprocess.run([sys.executable, "-B", os.path.abspath(RUNNER), "%s/%s.json" % (cls.root, name), "%s/%s" % (cls.root, name), str(seconds)], check=True, stdout=subprocess.DEVNULL)
            return name, json.load(open("%s/%s/result.json" % (cls.root, name)))
        tiny = copy.deepcopy(example("supply"))
        tiny["size"] = [26, 26]
        with ThreadPoolExecutor(2) as pool:
            cls.done = dict(pool.map(make, [("sensor", example("sensor"), 280), ("supply", example("supply"), 280), ("tiny", tiny, 120)]))

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.root)

    def test_good_boards_pass(self):
        for name, pins in (("sensor", 78), ("supply", 25)):
            x = self.done[name]
            self.assertTrue(x["passed"], x["problems"])
            self.assertEqual((x["erc"]["errors"], x["drc"]["errors"], x["drc"]["open"], x["drc"]["parity"]), ([], [], [], 0))
            self.assertEqual((x["netlist"]["designed"], x["netlist"]["same"]), (pins, pins))
            for c in x["current"]:
                self.assertLessEqual(c["worst"]["percent"], 100)
                self.assertLess(c["left_over"], 1e-6)
            files = " ".join(x["factory"])
            for part in ("F_Cu.gtl", "B_Cu.gbl", "F_Mask", "Edge_Cuts", "PTH.drl", "parts.csv", "positions.csv", "gerbers.zip"):
                self.assertIn(part, files)
            self.assertEqual(set(x["pictures"]), {"schematic.pdf", "top.png", "bottom.png", "copper.svg"})

    def test_a_board_that_does_not_fit_gives_no_factory_files(self):
        x = self.done["tiny"]
        self.assertFalse(x["passed"])
        self.assertTrue(x["problems"])
        self.assertNotIn("factory", x)
        self.assertFalse(os.path.exists(self.root + "/tiny/factory"))

    def test_a_damaged_board_is_noticed(self):
        folder = self.root + "/hurt"
        shutil.copytree(self.root + "/supply", folder)
        path = folder + "/board.kicad_pcb"
        b = pcbnew.LoadBoard(path)
        t = max((t for t in b.GetTracks() if t.GetClass() == "PCB_TRACK" and t.GetNetname() == "/LED"), key=lambda t: t.GetLength())
        b.Delete(t)
        pcbnew.SaveBoard(path, b)
        self.assertTrue(r.drc(folder, "board")["unconnected_items"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
