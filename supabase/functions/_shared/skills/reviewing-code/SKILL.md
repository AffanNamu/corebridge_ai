---
name: reviewing-code
description: Use when the user asks you to review, audit or check code for bugs, security, quality or performance.
license: MIT (adapted from affaan-m/ECC, see THIRD_PARTY_NOTICES.md)
metadata:
  title: Review code
  triggers: code review, review the code, review my code, review this code, review this, audit, audit the code, code quality, find bugs, look for bugs, check my code, best practices
  weight: 2
---
# Review code

Find real problems, not style opinions. Zero findings is a fine result.

## How
- Read the whole change and enough surrounding code (`read_file`, callers via `grep`) to understand it. Check
  `git_history` for intent.
- Report only issues you are more than 80% sure are real. For HIGH or CRITICAL, show the exact line and how it fails
  (input → wrong result). Skip issues in unchanged code unless critical security.
- Combine repeats ("5 handlers lack auth") instead of listing each.

## Checklist
- CRITICAL (security, data loss): hard-coded secrets, injection (SQL, shell, path), missing auth or ownership checks,
  unescaped user input in HTML, secrets or personal data in logs, destructive migrations.
- HIGH (bugs): wrong logic, unhandled errors or empty `catch`, null or undefined crashes, race conditions, missing
  `await`, resources not closed, broken callers of a changed API, new code without tests.
- MEDIUM (performance): queries in a loop, unbounded queries, missing timeouts, heavy work on the UI thread, needless
  re-renders or rebuilds.
- LOW: unclear names, dead code, leftover debug logs, TODOs. Mention briefly or skip.

## Not issues
"Add error handling" where the caller already handles it; "validate input" on internal functions with checked callers;
well-known numbers (200, 404, 60); long but simple switch statements; style the repo already uses.

## Report
For each finding: severity, `file:line`, the problem, how it fails, and the fix. End with a verdict: approve (no
critical or high), approve with warnings (high only), or block (any critical). Offer to fix; change code only if asked.
