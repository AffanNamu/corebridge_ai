"""ARO Code P2 (infra/sandbox/handler.py, mode "repo"): the git checkout made for every command, and `keep_changes`,
which returns the text files a command created, changed or deleted so ARO can stage them. Needs git. Run in the
sandbox image (.github/workflows/sandbox-image.yml) or locally:

  python -m unittest discover infra/sandbox/tests
"""
import os
import pwd
import subprocess
import sys
import tempfile
import types
import unittest

sys.modules.setdefault("runpod", types.ModuleType("runpod"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import handler as H  # noqa: E402

# Run as whoever runs the tests (the image has the "sandbox" user; a laptop may not).
H.USER = pwd.getpwuid(os.getuid()).pw_name


def write(root, rel, data, mode="w"):
    path = os.path.join(root, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, mode, **({} if "b" in mode else {"encoding": "utf-8", "newline": ""})) as f:
        f.write(data)


def git(repo, *args):
    env = {**os.environ, "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null"}
    return subprocess.run(["git", "-c", "safe.directory=*", *args], cwd=repo, env=env, capture_output=True, text=True,
                          check=True).stdout


class KeptBy(unittest.TestCase):
    def test_patterns(self):
        self.assertTrue(H.kept_by("a/b.py", None))
        self.assertTrue(H.kept_by("a/b.py", ["a/b.py"]))
        self.assertTrue(H.kept_by("a/b.py", ["a"]))
        self.assertTrue(H.kept_by("a/b.py", ["a/"]))
        self.assertTrue(H.kept_by("a/b.py", ["./a/"]))
        self.assertFalse(H.kept_by("ab/c.py", ["a"]))
        self.assertTrue(H.kept_by("src/x.ts", ["src/*.ts"]))
        self.assertFalse(H.kept_by("src/deep/x.ts", ["src/*.ts"]))
        self.assertTrue(H.kept_by("src/deep/x.ts", ["src/**/*.ts"]))
        self.assertTrue(H.kept_by("x.ts", ["**/*.ts"]))
        self.assertTrue(H.kept_by("a/b/x.ts", ["**/*.ts"]))
        self.assertFalse(H.kept_by("a/b/x.tsx", ["**/*.ts"]))
        self.assertTrue(H.kept_by("a.py", ["?.py"]))
        self.assertFalse(H.kept_by("a+b.py", ["a.b.py"]))  # dots are literal, not regex
        self.assertFalse(H.kept_by("x.py", []))


class GitCheckout(unittest.TestCase):
    def test_two_commits_show_staged_and_command_changes(self):
        with tempfile.TemporaryDirectory() as repo:
            write(repo, "app.py", "print('old')\n")
            write(repo, "notes.txt", "keep\n")
            H.git_commit_all(repo, "Working branch", first=True)
            write(repo, "app.py", "print('new')\n")
            write(repo, "added.py", "x = 1\n")
            H.git_commit_all(repo, "ARO's staged changes")
            self.assertEqual(git(repo, "log", "--format=%s").splitlines(), ["ARO's staged changes", "Working branch"])
            self.assertEqual(sorted(git(repo, "diff", "--name-only", "HEAD~1").split()), ["added.py", "app.py"])
            self.assertEqual(git(repo, "status", "--porcelain"), "")
            write(repo, "notes.txt", "changed\n")
            self.assertEqual(git(repo, "diff", "--name-only").split(), ["notes.txt"])

    def test_empty_repository_still_gets_both_commits(self):
        with tempfile.TemporaryDirectory() as repo:
            H.git_commit_all(repo, "Working branch", first=True)
            H.git_commit_all(repo, "ARO's staged changes")
            self.assertEqual(len(git(repo, "log", "--format=%H").split()), 2)


class CollectChanges(unittest.TestCase):
    def test_created_changed_deleted_and_left_out(self):
        with tempfile.TemporaryDirectory() as repo:
            write(repo, "src/a.py", "a = 1\n")
            write(repo, "src/gone.py", "x\n")
            write(repo, "win.txt", "﻿one\r\ntwo\r\n")
            write(repo, "tools/build/gen.py", "v = 1\n")  # an output-named folder that is source in this repo
            write(repo, "same.txt", "same\n")
            before = H.snapshot_files(repo)
            write(repo, "src/a.py", "a = 2\n")
            write(repo, "src/new.py", "n = 1\n")
            os.remove(os.path.join(repo, "src/gone.py"))
            write(repo, "win.txt", "﻿one\r\nTWO\r\n")
            write(repo, "tools/build/gen.py", "v = 2\n")
            write(repo, "same.txt", "same\n")  # rewritten, same bytes
            write(repo, "node_modules/pkg/index.js", "dep\n")
            write(repo, "build/out.js", "made by the build\n")  # new output folder: not kept
            write(repo, "img.png", b"\x89PNG\r\n\x1a\n\x00\x01", "wb")
            write(repo, "latin1.txt", "caf\xe9".encode("latin-1"), "wb")
            write(repo, "nul.txt", "a\0b")
            os.symlink("src/a.py", os.path.join(repo, "link.py"))
            got = H.collect_changes(repo, before)
            self.assertEqual(got["changes"], {
                "src/a.py": "a = 2\n", "src/new.py": "n = 1\n", "src/gone.py": None,
                "win.txt": "﻿one\r\nTWO\r\n", "tools/build/gen.py": "v = 2\n",
            })
            reasons = {s["path"]: s["reason"] for s in got["skipped"]}
            self.assertEqual(set(reasons), {"img.png", "latin1.txt", "nul.txt", "link.py"})
            self.assertIn("binary", reasons["img.png"])
            self.assertIn("symlink", reasons["link.py"])
            self.assertEqual(got["outside_count"], 0)

    def test_only_the_kept_paths(self):
        with tempfile.TemporaryDirectory() as repo:
            write(repo, "lib/a.dart", "a\n")
            write(repo, "test/b.dart", "b\n")
            before = H.snapshot_files(repo)
            write(repo, "lib/a.dart", "A\n")
            write(repo, "test/b.dart", "B\n")
            write(repo, "lib/c.txt", "c\n")
            got = H.collect_changes(repo, before, ["lib/**/*.dart", "lib/*.dart"])
            self.assertEqual(got["changes"], {"lib/a.dart": "A\n"})
            self.assertEqual(got["outside"], ["lib/c.txt", "test/b.dart"])
            self.assertEqual(got["outside_count"], 2)

    def test_limits(self):
        old = H.MAX_KEPT_FILES, H.MAX_KEPT_FILE_BYTES, H.MAX_KEPT_BYTES
        H.MAX_KEPT_FILES, H.MAX_KEPT_FILE_BYTES, H.MAX_KEPT_BYTES = 3, 10, 15
        try:
            with tempfile.TemporaryDirectory() as repo:
                before = H.snapshot_files(repo)
                write(repo, "big.txt", "x" * 11)
                for i in range(5):
                    write(repo, f"f{i}.txt", "12345678\n")
                got = H.collect_changes(repo, before)
                self.assertEqual(list(got["changes"]), ["f0.txt"])  # f1 would pass 15 bytes in total
                reasons = {s["path"]: s["reason"] for s in got["skipped"]}
                self.assertIn("larger than", reasons["big.txt"])
                self.assertIn("total", reasons["f1.txt"])
        finally:
            H.MAX_KEPT_FILES, H.MAX_KEPT_FILE_BYTES, H.MAX_KEPT_BYTES = old

    def test_file_count_limit(self):
        old = H.MAX_KEPT_FILES
        H.MAX_KEPT_FILES = 2
        try:
            with tempfile.TemporaryDirectory() as repo:
                before = H.snapshot_files(repo)
                for i in range(4):
                    write(repo, f"f{i}.txt", "x\n")
                got = H.collect_changes(repo, before)
                self.assertEqual(len(got["changes"]), 2)
                self.assertEqual([s["reason"] for s in got["skipped"]], ["over 2 files", "over 2 files"])
        finally:
            H.MAX_KEPT_FILES = old


class RunJob(unittest.TestCase):
    def test_repo_mode_keeps_a_scripted_edit(self):
        command = (
            "git diff --name-only HEAD~1 > /dev/null && git diff --name-only HEAD~1 | tr '\\n' ' ' && "
            "python3 -c \"import pathlib; p = pathlib.Path('b.txt'); p.write_text(p.read_text().replace('old', 'new'))\" && "
            "printf 'made\\n' > made.txt && git status --porcelain | tr '\\n' ' '"
        )
        out = H.run_job({"mode": "repo", "files": {"b.txt": "old\n"}, "command": command, "keep_changes": True})
        self.assertEqual(out.get("exit_code"), 0, out)
        self.assertIn("b.txt", out["output"])          # git diff HEAD~1: ARO's staged file
        self.assertIn("?? made.txt", out["output"])    # git status: what the command made
        self.assertNotIn("no git checkout", out["setup"])
        self.assertEqual(out["kept"]["changes"], {"b.txt": "new\n", "made.txt": "made\n"})

    def test_without_keep_changes_nothing_comes_back(self):
        out = H.run_job({"mode": "repo", "files": {"a.txt": "a\n"}, "command": "echo hi > a.txt"})
        self.assertEqual(out.get("exit_code"), 0, out)
        self.assertNotIn("kept", out)

    def test_bad_keep_changes(self):
        out = H.run_job({"mode": "repo", "command": "true", "keep_changes": "yes"})
        self.assertIn("keep_changes", out["error"])


if __name__ == "__main__":
    unittest.main()
