"""ARO Environments E1 (docs/ARO_ENVIRONMENTS.md): catalogue installs (download, SHA-256 check, unpack, check as the
unprivileged user, PATH) and mode "inspect". Offline: downloads are served from local files. Run in the sandbox image
(.github/workflows/sandbox-image.yml) or locally:

  python -m unittest discover infra/sandbox/tests
"""
import hashlib
import io
import json
import os
import pwd
import shutil
import sys
import tarfile
import tempfile
import types
import unittest
import zipfile

sys.modules.setdefault("runpod", types.ModuleType("runpod"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import handler as H  # noqa: E402

H.USER = pwd.getpwuid(os.getuid()).pw_name
CATALOG = os.path.join(os.path.dirname(__file__), "../../../supabase/functions/_shared/tooling/catalog.json")


def fake_tarball(version: str, prefix: str = "fake-1.0") -> bytes:
    """A vendor-style tarball: <prefix>/bin/fake prints its version."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        script = f"#!/bin/sh\necho fake {version}\n".encode()
        info = tarfile.TarInfo(f"{prefix}/bin/fake")
        info.size, info.mode = len(script), 0o755
        tar.addfile(info, io.BytesIO(script))
    return buf.getvalue()


def fake_wheel(version: str) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr(f"fakew-{version}.data/scripts/fakew", f"#!/bin/sh\necho fakew {version}\n")
        z.writestr(f"fakew-{version}.data/scripts/../evil", "x")  # not a plain name: ignored
        z.writestr("fakew/__init__.py", "")
    return buf.getvalue()


class ToolTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.served = {}
        self._download, self._root = H._download, H.TOOLS_ROOT
        H.TOOLS_ROOT = f"{self.tmp}/aro-tools"

        def download(url, dest, limit=0):
            data = self.served[url]
            if limit and len(data) > limit:
                raise ValueError("download too large")
            with open(dest, "wb") as f:
                f.write(data)
        H._download = download
        H._JOB_INSTALLS.clear(), H._TOOL_PATHS.clear(), H._TOOL_ENV.clear()

    def tearDown(self):
        H._download, H.TOOLS_ROOT = self._download, self._root
        H._JOB_INSTALLS.clear(), H._TOOL_PATHS.clear(), H._TOOL_ENV.clear()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def entry(self, data: bytes, version="1.0", **over):
        url = f"https://nodejs.org/dist/fake-{version}-{len(self.served)}.tar.gz"
        self.served[url] = data
        e = {"id": "fake", "name": "Fake", "version": version, "kind": "tar", "strip": 1, "url": url,
             "sha256": hashlib.sha256(data).hexdigest(), "size": len(data), "bin": ["bin"],
             "env": {"FAKE_HOME": "{root}"}, "verify": {"args": ["fake"], "expect": f"fake {version}"}}
        e.update(over)
        return e


class Provision(ToolTest):
    def test_installs_checks_and_goes_on_path(self):
        e = self.entry(fake_tarball("1.0"))
        r = H.provision_tool(e)
        self.assertEqual(r["status"], "installed", r)
        self.assertTrue(r["verified"])
        self.assertEqual(r["check"], "fake 1.0")
        root = f"{H.TOOLS_ROOT}/fake/1.0"
        self.assertEqual(r["path"], root)
        self.assertIn(f"{root}/bin", H._TOOL_PATHS)
        self.assertEqual(H._env()["FAKE_HOME"], root)
        self.assertTrue(H._env()["PATH"].startswith(f"{root}/bin:"))
        # The same entry again: already there, checked again, not downloaded.
        self.served.clear()
        again = H.provision_tool(e)
        self.assertEqual(again["status"], "present")
        self.assertTrue(again["verified"])

    def test_wrong_checksum_installs_nothing(self):
        e = self.entry(fake_tarball("1.0"))
        e["sha256"] = "0" * 64
        r = H.provision_tool(e)
        self.assertEqual(r["status"], "failed")
        self.assertIn("did not match its SHA-256", r["error"])
        self.assertFalse(os.path.exists(f"{H.TOOLS_ROOT}/fake/1.0"))
        self.assertEqual(H._TOOL_PATHS, [])

    def test_a_tool_that_fails_its_check_is_not_used(self):
        e = self.entry(fake_tarball("1.0"), verify={"args": ["fake"], "expect": "fake 2.0"})
        r = H.provision_tool(e)
        self.assertEqual(r["status"], "failed")
        self.assertIn("check didn't pass", r["error"])
        self.assertEqual(H._TOOL_PATHS, [])

    def test_too_large_a_download_is_refused(self):
        data = fake_tarball("1.0") + os.urandom(2 << 20)  # over the entry's size plus the 5% and 1 MB margin
        e = self.entry(data, size=10)
        r = H.provision_tool(e)
        self.assertEqual(r["status"], "failed")
        self.assertIn("too large", r["error"])

    def test_wheel_puts_only_its_programs_in_bin(self):
        data = fake_wheel("0.5")
        e = self.entry(data, version="0.5", kind="wheel", strip=0, verify={"args": ["fakew"], "expect": "fakew 0.5"})
        r = H.provision_tool(e)
        self.assertEqual(r["status"], "installed", r)
        self.assertEqual(sorted(os.listdir(f"{H.TOOLS_ROOT}/fake/0.5/bin")), ["fakew"])

    def test_bad_entries_are_refused(self):
        good = self.entry(fake_tarball("1.0"))
        bad = [
            {**good, "url": good["url"].replace("https://", "http://")},
            {**good, "url": "https://evil.example/fake.tar.gz"},
            {**good, "sha256": "abc"},
            {**good, "path": "/usr/local"},
            {**good, "path": f"{H.TOOLS_ROOT}/../etc"},
            {**good, "bin": ["../../bin"]},
            {**good, "env": {"PATH": "/tmp"}},
            {**good, "env": {"LD_PRELOAD": "/tmp/x.so"}},
            {**good, "kind": "script"},
            {**good, "id": "Fake;rm"},
            {**good, "verify": {}},
        ]
        for e in bad:
            r = H.provision_tool(e)
            self.assertEqual(r["status"], "failed", e)
        self.assertFalse(os.path.exists(f"{H.TOOLS_ROOT}/fake"))

    def test_run_job_installs_then_runs_the_command_with_it(self):
        e = self.entry(fake_tarball("1.0"))
        out = H.run_job({"mode": "repo", "command": "fake && echo $FAKE_HOME", "provision": [e]})
        self.assertEqual(out.get("exit_code"), 0, out)
        self.assertIn("fake 1.0", out["output"])
        self.assertIn(f"{H.TOOLS_ROOT}/fake/1.0", out["output"])
        self.assertIn("fake 1.0 (installed, checksum checked)", out["setup"])
        self.assertEqual([(i["id"], i["status"]) for i in out["installs"]], [("fake", "installed")])
        # The next job starts with a clean PATH (one job never affects the next).
        out2 = H.run_job({"mode": "repo", "command": "command -v fake || echo none"})
        self.assertIn("none", out2["output"])
        self.assertNotIn("installs", out2)

    def test_a_failed_install_is_reported_and_the_command_still_runs(self):
        e = self.entry(fake_tarball("1.0"))
        e["sha256"] = "1" * 64
        out = H.run_job({"mode": "repo", "command": "echo ran", "provision": [e]})
        self.assertIn("ran", out["output"])
        self.assertIn("fake 1.0 (FAILED)", out["setup"])
        self.assertEqual(out["installs"][0]["status"], "failed")

    def test_inspect_shows_a_provisioned_tool(self):
        e = self.entry(fake_tarball("1.0"))
        out = H.run_job({"mode": "inspect", "provision": [e]})
        self.assertEqual(out["installs"][0]["status"], "installed", out)
        self.assertIn("fake 1.0 (installed, checksum checked)", out["setup"])
        self.assertIn("environment", out)

    def test_provision_must_be_a_list(self):
        out = H.run_job({"mode": "repo", "command": "true", "provision": {"id": "x"}})
        self.assertIn("provision must be a list", out["error"])


class Inspect(unittest.TestCase):
    def test_inspect_reports_the_machine_and_tools(self):
        out = H.run_job({"mode": "inspect"})
        env = out["environment"]
        self.assertEqual(out["exit_code"], 0)
        for key in ("os", "arch", "cpus", "memory_mb", "disk_free_mb", "tools", "missing"):
            self.assertIn(key, env)
        self.assertIn("Python 3", env["tools"]["python"])
        self.assertGreater(env["cpus"], 0)
        self.assertGreater(env["memory_mb"], 0)
        self.assertNotIn("python", env["missing"])
        json.dumps(env)  # goes back in the job result


class Builtins(unittest.TestCase):
    def test_builtin_toolchains_match_the_catalogue(self):
        if not os.path.exists(CATALOG):
            self.skipTest("catalog.json isn't next to the handler here (the image test mounts infra/sandbox only)")
        with open(CATALOG, encoding="utf-8") as f:
            catalog = {t["id"]: t for t in json.load(f)["tools"]}
        for tid, built in H.BUILTIN_TOOLS.items():
            tool = catalog[tid]
            v = next(v for v in tool["versions"] if v.get("default"))
            expect = tool["verify"]["expect"].replace("{version}", v["version"])
            self.assertEqual(
                {k: built.get(k) for k in ("version", "url", "sha256", "size", "path", "kind", "strip", "bin")},
                {"version": v["version"], "url": v["url"], "sha256": v["sha256"], "size": v["size"], "path": v.get("path"),
                 "kind": tool["kind"], "strip": tool.get("strip"), "bin": tool["bin"]}, tid)
            self.assertEqual(built["verify"], {"args": tool["verify"]["args"], "expect": expect}, tid)
            H.check_tool_entry(built)

    def test_every_catalogue_entry_is_acceptable_to_the_handler(self):
        if not os.path.exists(CATALOG):
            self.skipTest("catalog.json isn't next to the handler here")
        with open(CATALOG, encoding="utf-8") as f:
            tools = json.load(f)["tools"]
        for tool in tools:
            for v in tool["versions"]:
                entry = {**{k: tool[k] for k in ("id", "name", "kind", "bin")}, "strip": tool.get("strip", 0),
                         "env": tool.get("env", {}), **v,
                         "verify": {"args": tool["verify"]["args"], "expect": tool["verify"]["expect"].replace("{version}", v["version"])}}
                H.check_tool_entry(entry)


if __name__ == "__main__":
    unittest.main()


class Limits(unittest.TestCase):
    """Inspection reports the container's own limits, not the host's (a RunPod worker on a 256-CPU host has 4)."""

    def test_cgroup_limits_win_over_the_host(self):
        from unittest import mock
        files = {"/sys/fs/cgroup/cpu.max": "400000 100000\n", "/sys/fs/cgroup/memory.max": str(8 * 1024 ** 3) + "\n"}
        real_open = open

        def fake_open(path, *a, **k):
            if path in files:
                import io
                return io.StringIO(files[path])
            return real_open(path, *a, **k)

        with mock.patch("builtins.open", fake_open), mock.patch("os.sched_getaffinity", lambda _: set(range(256))):
            self.assertEqual(H._cpus(), 4.0)
            self.assertEqual(H._memory_mb(), 8192)

    def test_no_limit_falls_back_to_the_machine(self):
        from unittest import mock
        files = {"/sys/fs/cgroup/cpu.max": "max 100000\n", "/sys/fs/cgroup/memory.max": "max\n"}
        real_open = open

        def fake_open(path, *a, **k):
            if path in files:
                import io
                return io.StringIO(files[path])
            return real_open(path, *a, **k)

        with mock.patch("builtins.open", fake_open), mock.patch("os.sched_getaffinity", lambda _: {0, 1}):
            self.assertEqual(H._cpus(), 2)
            self.assertGreater(H._memory_mb(), 0)
