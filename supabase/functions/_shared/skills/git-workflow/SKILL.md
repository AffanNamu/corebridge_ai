---
name: git-workflow
description: Use for branches, commit messages, merge conflicts, reverts and other git history work.
license: MIT (adapted from affaan-m/ECC, see THIRD_PARTY_NOTICES.md)
metadata:
  title: Git workflow
  triggers: git, branch, branches, merge, merging, merge conflict, conflict, conflicts, rebase, cherry pick, cherry-pick, revert, commit message, commit messages, squash, history, blame
---
# Git workflow

## Commits
- One logical change per commit; tests and code together. Don't mix formatting-only changes with behaviour changes.
- To format only the files you changed with the repo's own formatter, run it in `run_in_sandbox` with `keep_paths`
  naming those files (e.g. `dart format lib/a.dart`): its changes are staged. Never reformat the whole repository.
- Message: a short subject in the imperative, under about 70 characters ("Fix crash when cart is empty"), then a
  blank line and why the change was needed. Follow the repo's convention if `git_history` shows one (for example
  Conventional Commits `fix:` / `feat:`).
- Never commit secrets, `.env` files, build output, large binaries or generated files the repo ignores.

## Understanding history
- `git_history` on a file or line before changing code you don't understand: the commit message often says why.
- To find when a bug started, compare the file at older commits and read the change that introduced it.

## Changes pushed while you work
- If a file changed on the branch after you read it, `commit_and_push` merges the changes when they touch different lines.
  When they overlap it commits nothing and shows what changed: `read_file` the new version, `discard_changes` that file, redo
  your change on top of it, and commit again. Never copy your old full text over theirs.

## Merge conflicts
- Read both sides fully. Keep the intent of both changes, not just one side. Remove every conflict marker.
- After resolving, build and run the tests: a clean merge can still be broken.
- If you can't tell which side is right, `ask_user` and show both.

## Reverts
- Undo a shipped change with a new revert commit. Never rewrite history that others have pulled. `revert_commit` stages the
  undo of a commit you made in this session; commit it like any change.

## Pull requests
- Small and focused. The description says what changed, why, how it was tested and any risk.
- Use `create_pull_request` after `commit_and_push`; check `get_ci_status` and fix red checks before saying done.
