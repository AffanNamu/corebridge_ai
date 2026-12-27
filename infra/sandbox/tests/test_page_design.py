"""The design facts of a browser check (infra/sandbox/handler.py, DESIGN_FACTS): faults a person would see are named with
their numbers, and a good page gets none. Needs Playwright and Chromium.

  python -m unittest discover infra/sandbox/tests
"""
import json
import os
import subprocess
import sys
import tempfile
import types
import unittest

sys.modules.setdefault("runpod", types.ModuleType("runpod"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import handler as H  # noqa: E402

try:
    import playwright  # noqa: F401
    HAVE = True
except ImportError:
    HAVE = False

GOOD = """<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Baobab Tea</title><style>
body{margin:0;font:17px/1.6 Georgia,serif;color:#22301f;background:#e9efe0}main{padding:24px;max-width:36em}
a.b{display:inline-block;background:#22301f;color:#fff;padding:14px 22px;text-decoration:none}
.photo{background:linear-gradient(#000,#fff);color:#777;padding:20px}.name{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;width:120px}
</style><main><h1>Tea picked before sunrise</h1><p>Leaves from one hill near Mambilla, dried for two days. <a href="#x">How we dry</a> it.</p>
<a class="b" href="#order">Order a box</a><p class="photo">Over a picture nobody can say</p><p class="name">A very long name that ends in dots</p>
<input type="checkbox" id="news"><label for="news" style="display:inline-block;padding:10px">Tell me about new harvests</label>
<button disabled style="font:inherit;color:#ccc;background:#ddd;padding:14px">Sold out</button>
<div style="background:rgba(0,0,0,.8);padding:20px;color:#fff">White on see-through black</div></main></html>"""

BAD = """<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Bad</title><style>
body{margin:0;font:16px sans-serif;background:#fff}.e{text-transform:uppercase;letter-spacing:.1em;font-size:11px;color:#444}
h1 span{background:linear-gradient(90deg,#60f,#f0a);-webkit-background-clip:text;background-clip:text;color:transparent}
.q{color:#aaa}.cut{width:90px;overflow:hidden;white-space:nowrap}button.s{width:18px;height:18px;padding:0;font-size:12px}
@font-face{font-family:Lost;src:url(/lost.woff2)}.l{font-family:Lost,serif}
</style><p class="e">Features</p><h2>One</h2><p class="e">Prices</p><h2>Two</h2><p class="e">Questions</p><h2>Three</h2>
<h1><span>Shiny words</span></h1><p class="q">Grey on white is hard to read</p><p class="cut">Emergency contact number</p>
<button class="s">x</button><button style="padding:14px">\U0001F680 Launch</button><h3>\U0001F512 Safe</h3><p class="l">Lost letters</p>
<p>""" + "word " * 120 + "</p></html>"


@unittest.skipUnless(HAVE, "needs Playwright")
class PageDesign(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.TemporaryDirectory()
        d = cls.dir.name
        for name, text in (("good.html", GOOD), ("bad.html", BAD), ("empty.html", "<!doctype html><title>Empty</title>")):
            with open(f"{d}/{name}", "w", encoding="utf-8") as f:
                f.write(text)
        os.makedirs(f"{d}/tool")
        with open(f"{d}/tool/check.py", "w", encoding="utf-8") as f:
            f.write(H.CHECK_SCRIPT)
        server = subprocess.Popen([sys.executable, "-u", "-c", (
            "import http.server,functools,sys\n"
            "s=http.server.ThreadingHTTPServer(('127.0.0.1',0),functools.partial(http.server.SimpleHTTPRequestHandler,directory=sys.argv[1]))\n"
            "print(s.server_port,flush=True)\ns.serve_forever()"), d], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        try:
            port = server.stdout.readline().strip()
            run = subprocess.run([sys.executable, f"{d}/tool/check.py", port, json.dumps(["/good.html", "/bad.html", "/empty.html"]), f"{d}/out.json"],
                                 capture_output=True, text=True, timeout=180)
        finally:
            server.kill()
            server.wait()
            server.stdout.close()
        assert run.returncode == 0, run.stderr[-2000:]
        with open(f"{d}/out.json", encoding="utf-8") as f:
            cls.pages = json.load(f)["pages"]

    @classmethod
    def tearDownClass(cls):
        cls.dir.cleanup()

    def test_a_good_page_gets_no_advice(self):
        self.assertEqual(H._design_lines(self.pages[0]["design"]), [])
        text, problem = H._report(self.pages[:1])
        self.assertFalse(problem, text)
        self.assertIn("Look: letters in Georgia; page colour #e9efe0", text)

    def test_every_fault_is_named_with_its_numbers(self):
        lines = "\n".join(H._design_lines(self.pages[1]["design"]))
        for part in ('"Grey on white is hard to read" is hard to read: #aaaaaa on #ffffff has contrast 2.3:1, it needs 4.5:1',
                     '3 text(s) under 12 px on a phone, e.g. "Features" at 11 px',
                     '1 button(s) or link(s) too small for a finger (under 24 px), e.g. "x" 18x18',
                     'Words cut off: "Emergency contact number"',
                     "1 paragraph(s) with very long lines", "Fonts that did not load: Lost",
                     "small capital labels over 3 headings", "letters filled with a gradient", "emoji used as icons"):
            self.assertIn(part, lines)

    def test_advice_is_not_a_failure_and_an_empty_page_is(self):
        text, _ = H._report([{**self.pages[1], "bad": [], "failed": [], "console": []}])
        self.assertIn("  DESIGN: ", text)
        self.assertTrue(text.endswith("No problems found."), text)
        self.assertTrue(H._report(self.pages[2:])[1])

    def test_a_page_that_could_not_be_measured_still_reports(self):
        self.assertEqual(H._design_lines({"desktop": None, "phone": None}), [])
        self.assertEqual(H._design_lines({}), [])


if __name__ == "__main__":
    unittest.main()
