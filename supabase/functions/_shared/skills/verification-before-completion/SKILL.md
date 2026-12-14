---
name: verification-before-completion
description: Use before saying a task is done, fixed or working, before committing, and before opening a pull request.
license: MIT (adapted from obra/superpowers, see THIRD_PARTY_NOTICES.md)
metadata:
  title: Verify before saying done
  triggers: done, finish, complete, commit, pull request, pr, ship, release, deploy, ready
  always: true
---
# Verify before saying done

Never claim something works without evidence you saw in this task.

## Before you say "done", "fixed" or "working"
1. Name the check that proves it: the test command, the build, the linter, or the exact behaviour to look at.
2. Run it now (`run_in_sandbox`), on the final staged changes, and read the whole output, including the exit code.
3. Only then say it passed, and quote the result briefly ("42 tests passed").
4. If it failed, say so and fix it, or explain what is left. Never round "mostly works" up to "works".

## Look at the diff
Before committing, call `show_changes` and read every hunk. Put back anything the task didn't need with `discard_changes`
(a file, or one hunk), and commit only the files that belong to the change (`commit_and_push` with `paths`).

## When you cannot run code
Say exactly what you did not verify and how the user can check it. After pushing, use `get_ci_status` and report the result.

## Re-read the request
Before finishing, compare what you did against every point of the user's request and your plan. Say which points are done and which aren't.
