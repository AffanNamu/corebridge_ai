---
name: safe-refactoring
description: Use when renaming, moving, splitting or restructuring code without changing what it does.
license: Proprietary (ARO AI)
metadata:
  title: Safe refactoring
  triggers: refactor, rename, move, extract, split, restructure, reorganize, reorganise, clean up, cleanup, simplify, dedupe, duplicate
---
# Safe refactoring

The behaviour must stay exactly the same. Prove it.

1. **Find every use** before changing a name or signature: `grep` the exact name (with word boundaries) across the whole repo,
   including tests, configs, docs and string references (routes, reflection, JSON keys).
2. **Run the tests first** (`run_in_sandbox`) so you know they passed before you started.
3. **Change in small steps**: rename or move one thing, update all its uses, then the next. Don't mix refactoring with new features or fixes.
   Use `apply_patch` for changes in several places (one diff, all applied or none) and `edit_file` for one spot; don't
   rewrite whole files. Check `show_changes`: every changed line should be part of the refactoring.
   A mechanical change across many files (an import path, a renamed call) can be a small Python script run with
   `run_in_sandbox` and `keep_paths` for the files it should touch: its edits are staged, and anything else it
   changed is reported, not staged.
4. **Run the tests again** after the change. Same results as before = done.
5. In the summary, list what moved or was renamed, so the user can update anything outside the repo.
