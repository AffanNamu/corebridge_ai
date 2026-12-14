"""Install scripts off (package_policy): the npm, pnpm and yarn wrappers add --ignore-scripts to installs only.

Run: cd infra/sandbox && python3 -B -m unittest tests.test_package_policy
"""

import os
import pwd
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from unittest import mock

sys.modules.setdefault("runpod", types.ModuleType("runpod"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import handler as H  # noqa: E402

H.USER = pwd.getpwuid(os.getuid()).pw_name


def fake_program(folder: str, name: str, version: str = "10.9.0") -> None:
    """A stand-in for npm/pnpm/yarn that prints the arguments it got (and a version)."""
    path = os.path.join(folder, name)
    with open(path, "w", encoding="utf-8") as f:
        f.write(f'#!/bin/sh\nif [ "$1" = "--version" ]; then echo {version}; exit 0; fi\necho "{name} $*"\n')
    os.chmod(path, 0o755)


class Shims(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.shims = f"{self.tmp}/shims"
        self.bin = f"{self.tmp}/bin"
        os.makedirs(self.bin)
        H.package_shims(self.shims)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def run_sh(self, command: str) -> str:
        env = {"PATH": f"{self.shims}:{self.bin}:/usr/bin:/bin"}
        out = subprocess.run(["sh", "-c", command], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=20)
        return out.stdout.decode().strip()

    def test_npm_installs_get_ignore_scripts_and_scripts_do_not(self):
        fake_program(self.bin, "npm")
        # No package.json here: only the install itself.
        self.assertEqual(self.run_sh(f"cd {self.tmp} && npm ci"), "npm ci --ignore-scripts")
        self.assertEqual(self.run_sh("npm install lodash"), "npm install lodash --ignore-scripts")
        self.assertEqual(self.run_sh("npm i -D vitest"), "npm i -D vitest --ignore-scripts")
        self.assertEqual(self.run_sh("npm --prefix web install"), "npm --prefix web install --ignore-scripts")
        # A later --ignore-scripts wins over the command's own setting.
        self.assertEqual(self.run_sh("npm install --ignore-scripts=false"), "npm install --ignore-scripts=false --ignore-scripts")
        self.assertEqual(self.run_sh("npm test"), "npm test")
        self.assertEqual(self.run_sh("npm run build -- --ci"), "npm run build -- --ci")
        self.assertEqual(self.run_sh("npm --version"), "10.9.0")

    def test_a_plain_npm_install_still_runs_the_projects_own_install_scripts(self):
        fake_program(self.bin, "npm")
        proj = f"{self.tmp}/proj"
        os.makedirs(proj)
        with open(f"{proj}/package.json", "w", encoding="utf-8") as f:
            f.write("{}")
        run = [f"npm run {s} --if-present --ignore-scripts" for s in ("preinstall", "install", "postinstall", "prepare")]
        self.assertEqual(self.run_sh(f"cd {proj} && npm ci").splitlines(), ["npm ci --ignore-scripts", *run])
        self.assertEqual(self.run_sh(f"cd {proj} && npm install --registry https://registry.npmjs.org/").splitlines(),
                         ["npm install --registry https://registry.npmjs.org/ --ignore-scripts", *run])
        # Adding a package, or installing in another folder: only the install.
        self.assertEqual(self.run_sh(f"cd {proj} && npm install zod"), "npm install zod --ignore-scripts")
        self.assertEqual(self.run_sh(f"cd {proj} && npm --prefix web ci"), "npm --prefix web ci --ignore-scripts")

    def test_pnpm(self):
        fake_program(self.bin, "pnpm", "9.15.0")
        self.assertEqual(self.run_sh("pnpm install --frozen-lockfile"), "pnpm install --frozen-lockfile --ignore-scripts")
        self.assertEqual(self.run_sh("pnpm add zod"), "pnpm add zod --ignore-scripts")
        self.assertEqual(self.run_sh("pnpm test"), "pnpm test")

    def test_yarn_1_gets_the_flag_and_plain_yarn_is_an_install(self):
        fake_program(self.bin, "yarn", "1.22.22")
        self.assertEqual(self.run_sh("yarn"), "yarn --ignore-scripts")
        self.assertEqual(self.run_sh("yarn add left-pad"), "yarn add left-pad --ignore-scripts")
        self.assertEqual(self.run_sh("yarn test"), "yarn test")

    def test_yarn_2_is_left_to_its_variable(self):
        fake_program(self.bin, "yarn", "4.5.0")
        self.assertEqual(self.run_sh("yarn install"), "yarn install")

    def test_a_missing_program_is_reported_like_the_shell_would(self):
        out = subprocess.run(["sh", "-c", "pnpm install"], env={"PATH": f"{self.shims}:/usr/bin:/bin"},
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=20)
        self.assertEqual(out.returncode, 127)
        self.assertIn("pnpm: command not found", out.stdout.decode())

    def test_the_wrapper_never_calls_itself(self):
        # The wrappers' folder twice on PATH (a command prepended it again): still the real program, once.
        fake_program(self.bin, "npm")
        env = {"PATH": f"{self.shims}:{self.shims}:{self.bin}:/usr/bin:/bin"}
        out = subprocess.run(["sh", "-c", "npm install zod"], env=env, stdout=subprocess.PIPE, timeout=20)
        self.assertEqual(out.stdout.decode().strip(), "npm install zod --ignore-scripts")


class Policy(unittest.TestCase):
    def setUp(self):
        H._JOB_INSTALLS.clear(), H._TOOL_PATHS.clear(), H._TOOL_ENV.clear()
        self.tmp = tempfile.mkdtemp()

    def tearDown(self):
        H._JOB_INSTALLS.clear(), H._TOOL_PATHS.clear(), H._TOOL_ENV.clear()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_scripts_off_puts_the_wrappers_first(self):
        with mock.patch.object(H, "_gpu", lambda: None):
            note = H.apply_package_policy({"scripts": False}, f"{self.tmp}/s")
        self.assertEqual(note, "install scripts off")
        self.assertEqual(H._TOOL_PATHS[0], f"{self.tmp}/s")
        self.assertTrue(os.access(f"{self.tmp}/s/npm", os.X_OK))
        self.assertEqual(H._TOOL_ENV["YARN_ENABLE_SCRIPTS"], "false")
        self.assertEqual(H._TOOL_ENV["PIP_PREFER_BINARY"], "1")
        self.assertEqual(H._TOOL_ENV["UV_TORCH_BACKEND"], "cpu")
        self.assertTrue(H._env()["PATH"].startswith(f"{self.tmp}/s:"))

    def test_scripts_allowed_keeps_only_the_python_settings(self):
        with mock.patch.object(H, "_gpu", lambda: {"count": 1, "cuda": "12.8"}):
            note = H.apply_package_policy({"scripts": True}, f"{self.tmp}/s")
        self.assertEqual(note, "install scripts allowed")
        self.assertEqual(H._TOOL_PATHS, [])
        self.assertNotIn("YARN_ENABLE_SCRIPTS", H._TOOL_ENV)
        self.assertNotIn("UV_TORCH_BACKEND", H._TOOL_ENV)

    def test_no_policy_changes_nothing(self):
        self.assertEqual(H.apply_package_policy(None, f"{self.tmp}/s"), "")
        self.assertEqual(H._TOOL_PATHS, [])
        self.assertEqual(H._TOOL_ENV, {})

    def test_a_repo_job_runs_installs_without_scripts(self):
        fake_bin = f"{self.tmp}/bin"
        os.makedirs(fake_bin)
        os.chmod(self.tmp, 0o755)
        fake_program(fake_bin, "npm")
        real_env = H._env

        def env(extra=None):
            e = real_env(extra)
            first, rest = e["PATH"].split(":", 1)  # the wrappers' folder, then the fake npm ahead of any real one
            return {**e, "PATH": f"{first}:{fake_bin}:{rest}"}
        with mock.patch.object(H, "_env", env), mock.patch.object(H, "_gpu", lambda: None):
            out = H.run_job({"mode": "repo", "command": "npm ci && npm test", "timeout_seconds": 30,
                             "files": {"package.json": "{}"}, "package_policy": {"scripts": False}})
        self.assertEqual(out.get("exit_code"), 0, out)
        self.assertIn("npm ci --ignore-scripts", out["output"])
        self.assertIn("npm run postinstall --if-present --ignore-scripts", out["output"])
        self.assertIn("npm test", out["output"])
        self.assertNotIn("npm test --ignore-scripts", out["output"])
        self.assertIn("install scripts off", out["setup"])
        # The wrappers are gone with the job.
        self.assertFalse([d for d in os.listdir(tempfile.gettempdir()) if d.startswith("aro-shims-")])


if __name__ == "__main__":
    unittest.main()
