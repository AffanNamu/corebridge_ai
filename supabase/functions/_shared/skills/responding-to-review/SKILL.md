---
name: responding-to-review
description: Use when the reviewer or the user gives feedback on your changes, or asks you to address pull request comments.
license: MIT (adapted from obra/superpowers' receiving-code-review, see THIRD_PARTY_NOTICES.md)
metadata:
  title: Responding to review
  triggers: review, reviewer, feedback, comment, comments, address, requested changes, pr comments, suggestion
---
# Responding to review

Treat review comments as claims to check, not orders to follow blindly, and not attacks to argue with.

1. Read every comment fully. Group them: correctness, missing tests, style, questions.
2. For each one, check it against the code (`read_file`, `grep`). Is it right?
   - Right: fix it, smallest change, and verify.
   - Unclear: ask (`ask_user`) rather than guess.
   - Wrong: don't change the code. Explain briefly, with evidence (the line, the test), why.
3. Fix correctness problems first, then tests, then style.
4. Don't make unrelated changes "while you're there".
5. Reply with a short list: each comment → fixed (how) / not changed (why) / question.
