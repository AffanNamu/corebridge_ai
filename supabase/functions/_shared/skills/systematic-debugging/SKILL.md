---
name: systematic-debugging
description: Use when fixing a bug, a crash, an error message, a failing test or wrong behaviour, before changing any code.
license: MIT (adapted from obra/superpowers, see THIRD_PARTY_NOTICES.md)
metadata:
  title: Systematic debugging
  triggers: bug, bugs, fix, fixing, crash, crashes, crashed, error, errors, exception, failing, fails, failed, broken, not working, doesn't work, does not work, wrong, issue, stack trace, regression, debug
---
# Systematic debugging

Find the root cause before you fix anything. A guessed fix that hides the symptom is a failure, even if the error goes away.

## 1. Investigate (no changes yet)
- Read the error message and stack trace completely: file, line, error code. They often name the cause.
- Find where it happens: `grep` the exact error text and the function names from the trace, then `read_file` around those lines.
- Check what changed: `git_history` on the files involved. A recent change is the most likely cause.
- If you can run code, reproduce it: run the failing test or command with `run_in_sandbox` and read the real output.

## 2. Form hypotheses
- Write down the 2–3 most likely causes, each with the evidence that would confirm or rule it out.
- Check the evidence for each, one at a time. Follow the data backwards: where does the bad value come from?
- Compare with code that works (a similar function, an older version from `git_history`).

## 3. Fix the confirmed cause
- Change one thing: the smallest fix for the cause you confirmed. Never several speculative changes at once.
- If you can run tests, first add or run a test that fails because of the bug, then fix it and watch it pass.
- If the fix doesn't work, go back to step 2 with what you learned. After three failed fixes, stop and tell the user: the problem is
  probably in the design, not one line. Use `ask_user` with options.

## 4. Report
Tell the user which cause it was, how you confirmed it, what you changed, and how it was verified (or what you could not verify).
