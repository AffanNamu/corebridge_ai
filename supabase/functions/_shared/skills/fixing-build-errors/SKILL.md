---
name: fixing-build-errors
description: Use when the build, compiler, type checker, analyzer, linter or CI is red, to get it green with the smallest change.
license: MIT (adapted from affaan-m/ECC, see THIRD_PARTY_NOTICES.md)
metadata:
  title: Fix build errors
  triggers: build error, build errors, build fails, build failed, build failing, broken build, does not compile, doesn't compile, compile, compile error, compilation, type error, type errors, tsc, analyzer, analyze, lint, linter, ci, ci failing, checks failing, red build
  weight: 2
---
# Fix build errors

Goal: a green build with the smallest diff. No refactoring, no renames, no new features, no "while I'm here" clean-ups.

## 1. Collect every error first
- Get the real output: `get_ci_status` for a failing check, or `run_in_sandbox` with the project's own command (read
  `package.json` scripts, `pubspec.yaml`, `Makefile`, `pyproject.toml` or the CI workflow to find it).
- List all errors before fixing any. Group them: imports and missing packages, types, config, then warnings.
- Many errors often share one cause (a renamed export, a bad import path, a missing generated file). Fix that first.

## 2. Fix one cause at a time
- `read_file` around each reported line. Read the expected and actual types in the message.
- Make the minimal fix: an import path, a type annotation, a null check, a missing `await`, an added dependency at a
  version that matches the lockfile. Prefer narrowing a type over casting to `any` / `dynamic`.
- Never silence the error: no `@ts-ignore`, `// ignore:`, `eslint-disable`, skipped tests or loosened compiler settings,
  unless the user asks.
- Re-run the same command after each fix. New errors mean the fix was wrong: undo it and think again.

## 3. Know when to stop
- Build errors only. A failing test is a bug: switch to `systematic-debugging`. A design problem: tell the user.
- After three rounds without progress, stop and `ask_user` with what you tried and the options.

## Done when
- The same command that failed now passes, no new warnings were added, and the diff touches only what the errors named.
- Report the command, the before and after, and each cause you fixed in one line.
