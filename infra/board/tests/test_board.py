"""ARO's board tool (supabase/functions/_shared/electronics/pcb_runner.py) with the real KiCad and the real router: good boards
pass, wrong designs are refused in words, a damaged board is noticed, and the current calculation agrees with the formula.

  ARO_JAVA=... ARO_FREEROUTING=... python3 -B infra/board/tests/test_board.py       (needs KiCad 10, numpy, scipy, Pillow)
"""

import base64
import copy
import io
import json
import math
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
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


class Areas(unittest.TestCase):
    """The copper areas of the files, read to the point: a reader that sees copper where there is none would refuse a good board."""
    # A field of copper, 60 x 30, with two holes. One line goes around all of it: cuts lead to each hole and back, as KiCad writes them.
    LINE = [(0, 0), (60, 0), (60, 12), (50, 12), (50, 20), (40, 20), (40, 12), (20, 12), (20, 20), (10, 20), (10, 12), (0, 12), (0, 12),
            (10, 12), (20, 12), (40, 12), (50, 12), (60, 12), (60, 30), (0, 30)]

    def inside(self, x, y):
        return 0 < x < 60 and 0 < y < 30 and not any(a < x < a + 10 and 12 < y < 20 for a in (10, 40))

    def test_a_cut_exactly_on_a_row_fills_no_hole(self):
        import numpy as np
        for dx, dy in ((0, 0), (0.5, 0), (0, 0.5), (0.3, 0.7), (3, 2)):
            for turn in (False, True):
                line = [(y + dx, x + dy) if turn else (x + dx, y + dy) for x, y in self.LINE]
                grid = np.zeros((70, 70), bool)
                r.pour(grid, line, True)
                for row in range(70):
                    for col in range(70):
                        x, y = (row - dy, col - dx) if turn else (col - dx, row - dy)
                        if min([abs(x - v) for v in (0, 10, 20, 40, 50, 60)] + [abs(y - v) for v in (0, 12, 20, 30)]) > 0.01:
                            self.assertEqual(bool(grid[row, col]), self.inside(x, y), (dx, dy, turn, x, y))
                # Not one row or column is filled across a hole, not even the one of the cut itself, a point further in.
                for x, y in ((15, 13), (45, 13), (15, 19), (45, 16)):
                    at = (round(x + dy), round(y + dx)) if turn else (round(y + dy), round(x + dx))
                    self.assertFalse(grid[at])

    def test_areas_that_leave_the_picture(self):
        import numpy as np
        grid = np.zeros((10, 10), np.uint8)
        r.pour(grid, [(-5, -5), (4.5, -5), (4.5, 30), (-5, 30)], 1)
        self.assertEqual(grid.sum(), 50)
        r.pour(grid, [(20, 20), (30, 20), (30, 30)], 1)
        r.pour(grid, [(1, 3), (8, 3)], 1)
        self.assertEqual(grid.sum(), 50)

    def test_a_file_with_such_a_cut(self):
        """The whole way through the reader of the files, with the cut on a row of its grid."""
        import numpy as np
        with tempfile.TemporaryDirectory() as folder:
            path = folder + "/a.gtl"
            body = "\n".join("X%dY%dD0%d*" % (x * 100000, -y * 100000, 1 if k else 2) for k, (x, y) in enumerate(self.LINE))
            pathlib.Path(path).write_text("%FSLAX46Y46*%\n%MOMM*%\n%LPD*%\nG01*\nG36*\n" + body + "\nG37*\nM02*\n")
            seen = np.array(r.gerber(path, 0.025, -1, 1, 320, 200))
        for x, y in ((1.5, 1.6), (4.5, 1.6), (1.5, 1.25), (4.5, 1.25)):
            self.assertFalse(seen[round((1 + y) / 0.025), round((x + 1) / 0.025)], (x, y))
        self.assertTrue(seen[round(2.2 / 0.025), round(4 / 0.025)])
        self.assertAlmostEqual(seen.sum() * 0.025 ** 2, 6 * 3 - 2 * 0.8, delta=0.15)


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


class Heat(unittest.TestCase):
    """Boards whose temperature is known: from the formula, and from what a maker publishes."""

    def plate(self, W, H, copper, pad, at=(0.5, 0.5)):
        self.folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.folder)
        b = pcbnew.NewBoard(self.folder + "/plate.kicad_pcb")

        def spot(x, y):
            return pcbnew.VECTOR2I(r.MM(x), r.MM(y))
        e = pcbnew.PCB_SHAPE(b, pcbnew.SHAPE_T_RECTANGLE)
        e.SetLayer(pcbnew.Edge_Cuts)
        e.SetStart(spot(0, 0))
        e.SetEnd(spot(W, H))
        e.SetWidth(1000)
        b.Add(e)
        net = pcbnew.NETINFO_ITEM(b, "/X")
        b.Add(net)
        for layer, x0, y0, x1, y1 in copper:
            z = pcbnew.ZONE(b)
            z.SetLayer(layer)
            z.SetNet(net)
            o = z.Outline()
            o.NewOutline()
            for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1)):
                o.Append(r.MM(x), r.MM(y))
            z.SetPadConnection(pcbnew.ZONE_CONNECTION_FULL)
            z.SetIslandRemovalMode(pcbnew.ISLAND_REMOVAL_MODE_NEVER)
            z.SetLocalClearance(0)
            z.SetMinThickness(r.MM(0.1))
            b.Add(z)
        f = pcbnew.FOOTPRINT(b)
        f.SetReference("U1")
        p = pcbnew.PAD(f)
        p.SetNumber("1")
        p.SetShape(pcbnew.PAD_SHAPE_RECTANGLE)
        p.SetAttribute(pcbnew.PAD_ATTRIB_SMD)
        p.SetSize(spot(*pad))
        layers = pcbnew.LSET()
        layers.AddLayer(pcbnew.F_Cu)
        p.SetLayerSet(layers)
        f.Add(p)
        p.SetNet(net)
        b.Add(f)
        f.SetPosition(spot(W * at[0], H * at[1]))
        b.BuildConnectivity()
        pcbnew.ZONE_FILLER(b).Fill(b.Zones())
        return b

    def warm(self, board, watts, **more):
        return r.heat(board, {"heat": [{"ref": "U1", "watts": watts, **more}]}, self.folder)

    def test_a_plate_warmed_evenly(self):
        h = self.warm(self.plate(30, 20, [(pcbnew.F_Cu, 0, 0, 30, 20)], (30, 20)), 1)
        self.assertAlmostEqual(h["mean"], 25 + 1 / (2 * r.AIR * 30 * 20 * 1e-6), delta=0.2)
        self.assertLess(h["balance"], 1e-6)

    def test_a_strip_warmed_at_one_end(self):
        h = self.warm(self.plate(60, 10, [(pcbnew.F_Cu, 0, 0, 60, 10)], (1, 10), (0.5 / 60, 0.5)), 0.2)
        k = (r.K_COPPER * r.OZ_MM + r.K_BOARD * 1.6) / 1000 * 0.01
        m = math.sqrt(2 * r.AIR * 0.01 / k)
        self.assertAlmostEqual(h["hottest"] - 25, 0.2 / (k * m * math.tanh(m * 0.06)), delta=0.6)

    def test_never_cooler_than_the_maker_says(self):
        """LM2596S on 2.5 square inches of copper: 30 degrees per watt; on 3 with 16 on the back: 20 (TI SNVS124G, 7.4). Its chip
        is 2 degrees per watt above its pad. The size of TI's board is not given; one of the usual test size is taken."""
        for inches, back, W, H, maker in ((2.5, False, 114.3, 76.2, 30), (3, True, 120, 86, 20)):
            a = math.sqrt(inches) * 25.4
            copper = [(pcbnew.F_Cu, (W - a) / 2, (H - a) / 2, (W + a) / 2, (H + a) / 2)] + ([(pcbnew.B_Cu, 0, 0, W, H)] if back else [])
            h = self.warm(self.plate(W, H, copper, (10.8, 9.4)), 1, inside=2, max=125)
            self.assertGreaterEqual(h["parts"][0]["chip"] - 25, maker)
            self.assertLessEqual(h["parts"][0]["chip"] - 25, maker * 1.35)

    def test_too_warm_is_said_in_words(self):
        said = " ".join(r.too_warm(self.warm(self.plate(30, 20, [(pcbnew.F_Cu, 0, 0, 30, 20)], (10, 10)), 2, inside=2, max=125)))
        self.assertIn("U1 gets about", said)
        self.assertIn("The board gets about", said)
        self.assertEqual(r.too_warm(self.warm(self.plate(60, 60, [(pcbnew.F_Cu, 0, 0, 60, 60)], (10, 10)), 1, inside=2, max=125)), [])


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

        def no_watts(d):
            d["heat"][0]["watts"] = "a lot"

        def half_a_limit(d):
            d["heat"][0].pop("max")

        def strange_net(d):
            d["fast"] = ["CLOCK"]
        self.assertIn("watts", faults(no_watts))
        self.assertIn("belong together", faults(half_a_limit))
        self.assertIn("CLOCK", faults(strange_net))
        self.assertIn("U1.2", faults(two_nets))
        self.assertIn("U1", faults(no_pin))
        self.assertIn("99", faults(no_pin))
        self.assertIn("USB_C", faults(no_footprint))
        self.assertIn("B8 (SBU2)", faults(forgotten))
        self.assertIn("+3V3", faults(too_high))
        self.assertIn("C1", faults(weak_capacitor))

    def test_free_pins_of_a_chip_need_no_word_but_its_inputs_do(self):
        def few_words(d):
            d["unused"] = [u for u in d["unused"] if u["pin"].startswith("J")]

        def free(d):
            few_words(d)
            d["free_io"] = True

        def no_reset(d):
            free(d)
            d["nets"]["EN"].remove("U1.3")
        self.assertIn("nothing is said about pin", faults(few_words))
        self.assertEqual(faults(free), "")
        self.assertIn("U1: nothing is said about pin 3 (EN).", faults(no_reset))
        d = example("sensor")
        free(d)
        self.assertEqual(len(r.check(d)["left"]["U1"]), 27)

    def test_a_part_brings_its_own_footprint(self):
        d = example("sensor")
        for p in d["parts"]:
            if p["ref"][0] == "U":
                p["was"], p["footprint"] = p["footprint"], ""
        r.check(d)
        self.assertEqual([p["footprint"] for p in d["parts"] if "was" in p], [p["was"] for p in d["parts"] if "was" in p])
        self.assertIn("names no footprint", faults(lambda d: d["parts"][5].update(footprint="")))

    def test_every_ordinary_part_fits(self):
        """The table the model chooses from (board_parts.ts): symbol and footprint exist, and every pin has its pad."""
        text = pathlib.Path(RUNNER).with_name("board_parts.ts").read_text()
        rows = re.findall(r"^  (\w+): \['([^']+)', '([^']+)', '([^']+)'\],$", text, re.M)
        self.assertEqual(len(rows), 45)
        jobs = [(k, s, f) for k, s, f, _ in rows]
        jobs += [("HEADER_%d" % n, "Connector_Generic:Conn_01x%02d" % n, "Connector_PinHeader_2.54mm:PinHeader_1x%02d_P2.54mm_Vertical" % n) for n in range(1, 21)]
        jobs += [("HEADER_2x%d" % n, "Connector_Generic:Conn_02x%02d_Odd_Even" % n, "Connector_PinHeader_2.54mm:PinHeader_2x%02d_P2.54mm_Vertical" % n) for n in range(2, 21)]
        jobs += [("SCREW_%d" % n, "Connector:Screw_Terminal_01x%02d" % n, "TerminalBlock_Phoenix:TerminalBlock_Phoenix_MKDS-1,5-%d-5.08_1x%02d_P5.08mm_Horizontal" % (n, n)) for n in range(2, 7)]
        jobs += [("JST_PH_%d" % n, "Connector_Generic:Conn_01x%02d" % n, "Connector_JST:JST_PH_S%dB-PH-K_1x%02d_P2.00mm_Horizontal" % (n, n)) for n in range(2, 9)]
        for name, sym, foot in jobs:
            with self.subTest(name):
                pins = {x[0]: x[1] for rows in r.units(r.symbol(sym)).values() for x in rows}
                self.assertFalse(set(pins) - {p.GetNumber() for p in r.footprint(foot).Pads()})
        say = {k: (s, w) for k, s, _, w in rows}

        def named(key):
            return {x[0]: x[1] for rows in r.units(r.symbol(say[key][0])).values() for x in rows}
        # What the table says about the pins is what KiCad has.
        for key in say:
            if "cathode, 2 the anode" in say[key][1]:
                self.assertEqual(named(key), {"1": "K", "2": "A"}, key)
        usb = named("USB_C")
        self.assertEqual({usb[x] for x in ("A4", "A9", "B4", "B9")}, {"VBUS"})
        self.assertEqual({usb[x] for x in ("A1", "A12", "B1", "B12")}, {"GND"})
        self.assertEqual([usb[x] for x in ("A5", "B5", "A6", "B6", "A7", "B7", "SH")], ["CC1", "CC2", "D+", "D+", "D-", "D-", "SHIELD"])


class Boards(unittest.TestCase):
    """The whole way, two boards at once."""

    @classmethod
    def setUpClass(cls):
        cls.root = tempfile.mkdtemp()

        def make(job):
            name, d, seconds = job
            json.dump(d, open("%s/%s.json" % (cls.root, name), "w"))
            ran = subprocess.run([sys.executable, "-B", os.path.abspath(RUNNER), "%s/%s.json" % (cls.root, name), "%s/%s" % (cls.root, name), str(seconds)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            said = ran.stdout
            if ran.returncode:
                raise AssertionError("%s: the runner stopped with %d: %s" % (name, ran.returncode, said[-3000:]))
            x = json.load(open("%s/%s/result.json" % (cls.root, name)))
            if x["passed"] and "hero.png" not in x["pictures"]:
                print("%s has no photograph after %s s: %s" % (name, x.get("seconds"), said[-1500:]))
            return name, x
        tiny = copy.deepcopy(example("supply"))
        tiny["size"] = [26, 26]
        warm = copy.deepcopy(example("supply"))
        warm["size"] = [55, 41]
        warm["ambient"] = 50
        with ThreadPoolExecutor(2) as pool:
            cls.done = dict(pool.map(make, [("sensor", example("sensor"), 560), ("supply", {**example("supply"), "colour": "blue"}, 560), ("tiny", tiny, 240), ("warm", warm, 560)]))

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
            self.assertLessEqual(x["heat"]["hottest"], r.BOARD_MAX)
            self.assertTrue(all(p["chip"] <= p["max"] for p in x["heat"]["parts"] if "max" in p))
            self.assertTrue(x["layout"]["near"] and x["layout"]["fast"])
            files = " ".join(x["factory"])
            for part in ("F_Cu.gtl", "B_Cu.gbl", "F_Mask", "Edge_Cuts", "PTH.drl", "parts.csv", "positions.csv", "gerbers.zip"):
                self.assertIn(part, files)
            self.assertEqual(set(x["pictures"]), {"schematic.pdf", "copper.svg", "heat.png", "heat-back.png", "hero.png", "front.png", "back.png"})

    def test_the_photograph_shows_every_part_in_the_colour_asked_for(self):
        for name, blue in (("sensor", False), ("supply", True)):
            folder = "%s/%s" % (self.root, name)
            seen = json.load(open(folder + "/studio.json"))
            real = [p for p in json.load(open(folder + "/studio-job.json"))["parts"] if not p["lib"].startswith(("MountingHole", "TestPoint"))]
            tall = {p["ref"]: p["tall"] for p in seen["parts"]}
            self.assertEqual([p["ref"] for p in real if tall[p["ref"]] <= 0], [], "parts without a body")
            self.assertGreaterEqual(seen["marks"], 1)
            from PIL import Image
            rgb = Image.open(folder + "/front.png").convert("RGBA").resize((200, 200)).getdata()
            solid = [q for q in rgb if q[3] > 250]
            self.assertEqual(sum(q[2] > q[0] + 40 for q in solid) > len(solid) * .3, blue, name)
            self.assertGreater(len(set(solid)), 300)

    def test_a_board_that_does_not_fit_gives_no_factory_files(self):
        x = self.done["tiny"]
        self.assertFalse(x["passed"])
        self.assertTrue(x["problems"])
        self.assertNotIn("factory", x)
        self.assertFalse(os.path.exists(self.root + "/tiny/factory"))

    def test_a_board_that_gets_too_warm_gives_no_factory_files(self):
        x = self.done["warm"]
        self.assertFalse(x["passed"])
        self.assertIn("degrees", " ".join(x["problems"]), x)
        self.assertNotIn("factory", x)

    def test_the_files_go_through_as_text(self):
        for name, ready in (("supply", True), ("warm", False)):
            folder = "%s/packed_%s" % (self.root, name)
            shutil.copytree("%s/%s" % (self.root, name), folder)
            shutil.copy("%s/%s.json" % (self.root, name), folder + "/design.json")
            r.pack(folder)
            whole = b"".join([base64.b64decode("".join(p.read_text() for p in sorted(pathlib.Path(folder).glob("files.*.b64"))))])
            z = zipfile.ZipFile(io.BytesIO(whole))
            self.assertEqual("factory/gerbers.zip" in z.namelist(), ready)
            self.assertEqual("NOT FINISHED" in z.read("READ ME.txt").decode(), not ready)
            self.assertIn("board.kicad_pro", z.namelist())
            self.assertTrue(all(p.stat().st_size <= 900_000 for p in pathlib.Path(folder).glob("*.b64")))
            self.assertTrue(pathlib.Path(folder + "/sheet.0.b64").exists())

    def test_a_damaged_board_is_noticed(self):
        folder = self.root + "/hurt"
        shutil.copytree(self.root + "/supply", folder)
        path = folder + "/board.kicad_pcb"
        b = pcbnew.LoadBoard(path)
        t = max((t for t in b.GetTracks() if t.GetClass() == "PCB_TRACK" and t.GetNetname() == "/LED"), key=lambda t: t.GetLength())
        b.Delete(t)
        pcbnew.SaveBoard(path, b)
        self.assertTrue(r.drc(folder, "board")["unconnected_items"])

    def test_damaged_factory_files_are_noticed(self):
        """The board is right, only the files are not. That is what a factory would build."""
        source, c = self.root + "/sensor", r.check(example("sensor"))
        self.assertEqual(r.read_back(source, "board", c)["problems"], [])
        copper = pathlib.Path(source, "factory/gerber/board-F_Cu.gtl").read_text()
        lines = re.findall(r"^X(\d+)Y-(\d+)D02\*\nX(\d+)Y-(\d+)D01\*$", copper, re.M)
        x0, y0, x1, y1 = max(lines, key=lambda q: math.dist((int(q[0]), int(q[1])), (int(q[2]), int(q[3]))))
        longest = "X%sY-%sD02*\nX%sY-%sD01*" % (x0, y0, x1, y1)

        # The opening of a pad, not just the first one in the file: that may belong to a mounting hole, which has nothing to solder.
        pad = next(p for f in pcbnew.LoadBoard(source + "/board.kicad_pcb").GetFootprints() if f.GetReference() == "R1" for p in f.Pads() if p.GetNumber() == "1").GetPosition()

        def edit(file, pattern, to, count=1):
            def change(folder):
                path = folder / file
                was = path.read_text()
                path.write_text(re.sub(pattern, to, was, count=count, flags=re.M))
                self.assertNotEqual(path.read_text(), was)
            return change

        def swap(folder):
            front, back = (folder / "board-F_Cu.gtl").read_text(), (folder / "board-B_Cu.gbl").read_text()
            (folder / "board-F_Cu.gtl").write_text(back)
            (folder / "board-B_Cu.gbl").write_text(front)
        for name, change, words in (
            ("the longest track is missing", edit("board-F_Cu.gtl", re.escape(longest), ""), "missing on the front"),
            ("a line across everything", edit("board-F_Cu.gtl", r"^M02\*$", "G01*\nX104000000Y-75000000D02*\nX155000000Y-75000000D01*\nM02*"), "join nets that must stay apart"),
            ("front and back changed places", swap, "no copper at"),
            ("one hole is missing", edit("board-PTH.drl", r"^X.*\n", ""), "lack 1 holes"),
            ("the holes of one tool are too small", edit("board-PTH.drl", r"^T1C0\.\d+", "T1C0.100"), "The drill files lack"),
            ("a pad under the mask", edit("board-F_Mask.gts", r"^X%dY%dD03\*\n" % (pad.x, -pad.y), ""), "R1.1"),
            ("an outline that ends too early", edit("board-Edge_Cuts.gm1", r"X\d+Y(-\d+)D01", r"X130000000Y\1D01", 9), "The outline"),
        ):
            with self.subTest(name):
                folder = self.root + "/files"
                shutil.rmtree(folder, ignore_errors=True)
                shutil.copytree(source, folder)
                change(pathlib.Path(folder, "factory/gerber"))
                self.assertIn(words, " ".join(r.read_back(folder, "board", c)["problems"]))


if __name__ == "__main__":
    unittest.main(verbosity=2)
