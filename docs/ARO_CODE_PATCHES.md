# ARO Code: precise edits and patch management

Goal: ARO changes the code that needs to change, keeps everything else as it was, checks the result, and leaves a
record of what changed and why. This document is the audit of what ARO Code did, the plan, and what is built.

**Status:** phases P1 (section 6) and P2 (section 7) are built. P3 (AST-aware edits) and P4 (the user's computer) are not
built yet: ARO doesn't claim AST editing for any language until it is.

## 1. How ARO Code edits today (audit, December 2026)

Where edits happen: in the `aro-agent` Edge Function, not in a checkout. The agent reads files from the code host
(GitHub, GitLab, Bitbucket) through `SourceProvider`, keeps its edits in `AgentState.pending` (path → full new text, or
`null` to delete), and `commit_and_push` turns all of them into one commit with the host's API. The same agent runs
interactively (the app), from `@aro` comments, and as the `code.project` background job.

### What we have and will reuse

| What | Where | Status |
|---|---|---|
| Exact-match edit: replace one unique occurrence, refuse 0 or 2+ matches | `edit_file` in `aro-agent/tools.ts` | Works. Becomes one of several strategies |
| Full-file write | `write_file` | Works. Kept for new files; guarded for large existing ones (section 4) |
| Staged-change overlay that every tool sees (read, grep, find, sandbox) | `AgentState.pending`, `repo_snapshot.ts` | Works. Stays the single working tree in cloud mode |
| Unified diffs (LCS, trimmed) | `_shared/diff.ts` | Used by the reviewer. Reused for `show_changes` and reports |
| Review before commit, with severity and confidence | `_shared/review.ts` | Works. Gets the precise diff and a scope check |
| Tests before commit: the staged changes' hash must have passed | `state.verified`, `testFailures` | Works. Unchanged |
| Commit: one commit, fast-forward only, never a force push | `GitHubClient.commitChanges` (and GitLab, Bitbucket) | Works, but see "stale edits" below |
| Secret scan and CI-file guard before staging and commit | `findSecrets`, `ciGuard` | Works. Unchanged |
| Work branch, base branch, pull requests, merge only with approval | `aro-agent`, `integrations/policy.ts` | Works. Unchanged |
| Checkpoints of the whole agent state | `aro_agent_checkpoints` | Works. Staged edits are in the state, so they are checkpointed too |
| Sandbox with the repository plus staged edits | `run_in_sandbox`, `infra/sandbox/handler.py` | Works, but changes made there are thrown away (below) |
| Skills: safe refactoring, verification before completion, git workflow | `_shared/skills/` | Reused; updated to describe the new tools |

### Gaps found

1. **Stale edits can overwrite someone else's work.** The agent reads from the branch name, not from a fixed commit,
   and keeps whole new file texts. `commitChanges` builds the new tree on top of the branch's current head. If someone
   pushes a change to the same file between the agent's read and its commit, the agent's full text replaces it, and
   nothing notices. This is the most important fix.
2. **No patch tool.** A change to one function in a 2,000-line file is either an exact-match edit (fine for one spot,
   awkward for several) or a full rewrite with `write_file`, which can drop or alter unrelated lines.
3. **No way to see or undo staged changes.** The agent can't ask "what have I changed so far?", and can't put back one
   file or one hunk without rewriting it by hand.
4. **All or nothing commits.** `commit_and_push` commits every staged file; it can't leave out an unrelated change.
5. **Sandbox changes are lost.** A formatter, a code generator, a Python script or a codemod run in the sandbox changes
   files there, but those changes never come back to the staged edits. So formatting, scripted edits and AST tools
   can't be used to edit, only to check.
6. **Line endings and encoding aren't kept.** Text is read as a string and written back as typed; a CRLF file edited
   with `\n` text ends up with mixed line endings. A byte-order mark is kept only by luck.
7. **No scope check.** Nothing stops an edit that was meant to touch one function from rewriting half the file, or a
   change that touches files outside the plan.
8. **The sandbox has no `.git`.** The repository arrives as a tarball, so `git diff` and `git apply` can't run there
   today.

"Preserve the user's uncommitted changes" needs care: in cloud mode, the user's uncommitted local work is on their own
computer and ARO never sees it. What ARO must preserve there is everything already on the branch, including commits
other people push while ARO works (gap 1). A real local working tree exists only when ARO works on the user's computer
(see `docs/ARO_ENVIRONMENTS.md`, phase E5); the `git status` rules in section 3 apply there.

## 2. Design

### 2.1 One working tree, with a base for every file

Each staged file records the version it was based on: `AgentState.pendingBase[path]` = the blob SHA (or `null` for a
new file) of the text the edit started from. Every editing tool reads the current text through one function that
fills in the base the first time a file is touched.

At commit, ARO compares each file's base with the file on the branch's current head:

- same: commit as today;
- different, and the agent's change and theirs touch different lines: three-way merge (base, theirs, ours) and
  commit the merged text, reporting that it merged;
- different and overlapping: refuse, show both changes, and the agent rebuilds its edit on top of the new version.

`commitChanges` already refuses a non-fast-forward update, so two commits racing for the branch can't overwrite each
other; this adds the per-file check that catches changes made before the race.

### 2.2 Editing strategies

The agent picks one; every strategy ends in the same staged overlay, the same checks and the same diff.

| Strategy | Tool | When |
|---|---|---|
| Exact-match replacement | `edit_file` (existing) | One small, unique spot |
| Unified diff patch | `apply_patch` (new) | Several spots in one file, or related changes across files |
| New file | `write_file` (existing) | Files that don't exist yet |
| Full rewrite of an existing file | `write_file` with `rewrite: true` and a reason | Generated files, or when most of the file really changes |
| Scripted edit in Python | `run_in_sandbox` with `keep_changes: true` (new) | Mechanical changes across many places (rename a key in 40 JSON files) |
| Formatter and fixers | `run_in_sandbox` with `keep_changes: true` | `dart format`, `prettier --write`, `ruff format`, `dart fix --apply` |
| AST-aware edit | `edit_symbol` (new; Python and TypeScript/JavaScript first) | Replace or insert a whole function, method or class by name |
| Symbol-aware rename | `rename_symbol` (new; same languages first) | Renaming across a project |

`apply_patch` follows `git apply` semantics: every hunk's context and removed lines must match the current text
exactly (no fuzz), all hunks of all files apply or none do, and a failure names the hunk and shows the current lines
there so the agent can rebuild the patch. Line numbers are only a hint; the context decides. Creating and deleting
files is allowed; renames are a delete plus a create. Binary patches are refused.

`keep_changes` turns what a sandbox command changed into staged edits: the sandbox compares the repository with
what it received and returns the changed text files. ARO then applies the scope rules (2.3), so a formatter that
reformats 300 files can't slip into a commit meant to touch three.

`edit_symbol` and `rename_symbol` run in the sandbox with tools that keep formatting and comments: LibCST for
Python, ts-morph for TypeScript and JavaScript. Other languages use patches and exact-match edits until a tool for
them is tested; ARO doesn't claim AST support for a language it hasn't tested (Dart, Go, Rust and Kotlin are planned
candidates with `dart fix`, `gopls` and `rust-analyzer`, after tests).

### 2.3 Safety rules (all strategies)

- **Line endings and encoding:** detect each file's line ending (LF or CRLF), keep it for new and changed lines, and
  keep a UTF-8 byte-order mark if the file had one. Files that aren't valid UTF-8 are refused for text edits.
- **Scope:** each change states its intent (`targeted`, `rewrite`, `generated`, `format`). A targeted change that
  changes more than a set share of a file (for example 40% of lines in a file over 200 lines) or touches a file outside
  the plan is refused with the numbers, and the agent either narrows it or says why the bigger change is right.
- **No silent overwrite:** `write_file` on an existing file over 200 lines needs `rewrite: true`; otherwise ARO
  answers with "use apply_patch or edit_file" and the file's size.
- **Ambiguity:** exact-match edits with 0 or 2+ matches are refused (as today); patches with context that matches in
  more than one place are refused.
- **Repository scope:** paths are normalised and kept inside the repository (as today with `safePath`); `.git/` is
  never written.
- **Checkpoints:** a checkpoint is saved before any `rewrite`, `keep_changes` or `rename_symbol`, and before a commit.
- **Rollback:** `discard_changes {path?, hunk?}` puts back staged changes; `revert_commit {sha}` adds a revert commit
  for a commit ARO made in this session (never a force push; on the base branch, only with approval).

### 2.4 Seeing and committing changes

- `show_changes {path?}`: the unified diff of staged changes against each file's base, with counts per file.
- `commit_and_push {message, paths?}`: commits only the listed files (all by default); the rest stay staged. Hunk-level
  choice is done with `discard_changes {path, hunk}` before committing, which is what `git add -p` gives a person.
- The reviewer gets the same diff, plus the scope numbers.
- The final report lists every file changed, the lines added and removed, the strategy used, merges made, and the
  checks run with their results.

### 2.5 The mandatory workflow, as ARO follows it

1. Read the relevant code (`read_file`, `grep`).
2. Decide the smallest change and the strategy.
3. Check the working state: `show_changes` and the branch's head (and, on the user's computer, `git status`).
4. Leave other people's changes alone: stale and merge rules (2.1); on the user's computer, don't touch files with
   uncommitted changes unless the user asked.
5. Make the change with the chosen strategy.
6. The tool checks that it applies to the expected version (base and context).
7. The change is staged.
8. Format, analyse and test (`run_in_sandbox`, `keep_changes` for the formatter's output).
9. Look at the diff (`show_changes`), narrowing anything unexpected.
10. Commit only the intended files, and report.

The tools enforce steps 6, 7 and the safety rules. The `planning-a-change`, `safe-refactoring` and
`verification-before-completion` skills tell the agent the order; the reviewer checks the result.

## 3. On the user's computer and in a persistent workspace

Where a real Git checkout exists (the persistent workspace, or a folder on the user's computer through ARO Bridge
once that is built), the same tools run with Git itself: `git status --porcelain` before editing, `git apply --check`
then `git apply`, `git diff`, and `git add <paths>` or `git add -p` equivalents for selective commits. Files with the
user's uncommitted changes are left alone unless the user asked for them. This depends on `docs/ARO_ENVIRONMENTS.md`
phase E5.

## 4. Phases

### Phase P1: stale-edit protection, patches, diffs and rollback (cloud mode)

- `pendingBase` and the commit-time check with three-way merge (2.1), for GitHub, GitLab and Bitbucket.
- `apply_patch` (strict, all-or-nothing, multi-file), `show_changes`, `discard_changes`, selective `commit_and_push`.
- Line-ending and BOM handling; the `rewrite` guard; scope checks.
- Report: files, lines, strategy, merges.
- Tests (Deno, offline): successful patch; conflict; stale file; several hunks in one file; several files; context that
  matches twice; unrelated changes preserved; merge of non-overlapping changes; refusal of overlapping ones; rollback
  of a file and of a hunk; CRLF and BOM kept; selective commit; diff accuracy. Every patch fixture is also checked
  against real `git apply` and `git diff` in the test run, so our behaviour matches Git's.

### Phase P2: sandbox edits come back (`keep_changes`)

- The sandbox returns changed files (with a size cap); ARO stages them through the same scope rules.
- Formatters and fixers (`dart format`, `prettier`, `ruff`, `gofmt`, `dart fix`) and Python patch scripts.
- `git` inside the sandbox: the tarball is turned into a one-commit repository, so `git diff` and `git apply --check`
  work there too.
- Tests: a formatter's output is staged; a script that edits files outside the scope is refused; Python patch script.

### Phase P3: AST-aware editing and renames

- `edit_symbol` and `rename_symbol` for Python (LibCST) and TypeScript/JavaScript (ts-morph), run in the sandbox.
- Tests per language: replace a function, add a method, add an import, rename across files; formatting and comments
  kept; refusal when the symbol isn't found or is ambiguous.
- More languages only after their own tests.

### Phase P4: the user's computer

- With ARO Bridge's local folder access (environments phase E5): `git status` checks, `git apply`, selective staging,
  and the "don't touch the user's uncommitted files" rule.

## 5. Not changing

No database migrations are needed for P1 to P3 (the base SHAs live in the agent state, which is already saved). No API
or authentication changes. App and website changes are small: the work steps show "Patched 2 files (+14 −3)" and the
final report's file list.

## 6. Phase P1: what was built

| Piece | Where |
|---|---|
| Patch engine: unified diffs parsed and applied like `git apply` (exact context, no fuzz, line numbers as hints, all files or none, every failure reported with the current lines), Git-format diffs with "\ No newline at end of file", undoing one hunk, three-way merge, line counts, the scope check | `_shared/patch.ts` |
| Line endings and byte-order marks: edits work on `\n` text and the file keeps its CRLF and BOM; files that mix both are left as they are; binary or invalid UTF-8 files are refused for text edits. Reading a file now keeps its BOM on GitHub, GitLab and Bitbucket (it was dropped before) | `_shared/patch.ts`, the three host adapters |
| Base of every file: the version the agent last saw before staging it (`state.fileBases`: commit and SHA-256), read at one pinned commit per request | `aro-agent/state.ts`, `aro-agent/tools.ts` |
| Commit-time check: each staged file is compared with the branch head. Unchanged: committed. Changed by someone else on other lines: merged. Same change already there: left out. Overlapping, deleted, or created meanwhile: nothing is committed, and the agent sees what changed | `ToolRunner.reconcile` |
| Commit only on the checked head (`expectedHead`): GitHub and Bitbucket refuse atomically, GitLab checks just before (GitLab's API has no compare-and-swap; a window of a few milliseconds remains) | `provider.ts`, the three adapters, `guarded_source.ts` |
| New tools: `apply_patch`, `show_changes` (numbered hunks), `discard_changes` (all, a file, or a hunk), `revert_commit` (undoes ARO's own commit of this session as a new commit, merged with later changes) | `aro-agent/tools.ts` |
| `commit_and_push {paths}`: commit only some staged files; tests, review and approval cover exactly those files | `aro-agent/tools.ts`, `aro-agent/handler.ts` |
| `write_file` refuses to replace an existing file over 200 lines without `rewrite: true` and a reason; `apply_patch` refuses a change to more than 40% of a file over 200 lines the same way | `aro-agent/tools.ts`, `_shared/patch.ts` |
| An edit that puts a file back exactly as it was stages nothing | `ToolRunner.put` |
| The commit result reports files, lines added and removed, merges, files left out, and what is still staged | `commitAndPush` |
| Prompt rule 2, the git-workflow, safe-refactoring and verification skills describe the new workflow; app and website label the new steps | `handler.ts`, `_shared/skills/`, `repo_agent_screen.dart`, `apps/web/src/lib/steps.ts` |

Tests: `tests/patch_test.ts` (28, of which 16 run the same fixtures through real `git apply`, `git diff` and
`git merge-file`), `tests/agent_patches_test.ts` (17: patches, conflicts, stale files merged or refused, files created or
deleted meanwhile, hunk and file discards, selective commit, undoing a commit, the rewrite guard, the scope check, CRLF
and BOM through a commit, a Python file's indentation), and a new source contract test run on GitHub, GitLab and Bitbucket
(read at a commit id, BOM and CRLF kept, a commit refused when the branch moved).

What P1 doesn't do: plan-file scope (a file the plan doesn't mention isn't refused automatically; the reviewer sees the plan next to the diff); checkpoints before a
rewrite are the agent state's own saves, not an extra snapshot; scripted edits, formatters and AST tools come back from
the sandbox only in P2 and P3.

## 7. Phase P2: what was built

| Piece | Where |
|---|---|
| The sandbox copy is a git checkout with two commits, "Working branch" (the snapshot) and "ARO's staged changes", so `git diff HEAD~1` shows ARO's staged edits, `git diff` / `git status` what a command changed, and `git apply --check` works. Git runs as the unprivileged user, never as root (a command can rewrite `.git/config`); if setting it up fails the command still runs and `setup` says so | `infra/sandbox/handler.py` (`git_commit_all`, `run_job`) |
| `keep_changes` input: after the command, everything left running as the sandbox user is killed, the files are compared with a snapshot taken just before it (size and SHA-256, never following a symlink), and the text files it created, changed or deleted come back as `kept` | `snapshot_files`, `collect_changes`, `stop_user_processes` |
| Left out, with the reason: binary or non-UTF-8 files, files containing NUL, symlinks, files over 1 MB, more than 300 files or 4 MB in total; dependency and cache folders are never walked (`node_modules`, `.dart_tool`, `__pycache__`, `.venv`, …); `build/`, `dist/`, `target/`, `coverage/`, `out/` only when the repository already had files there. File mode changes (chmod) are not kept | `KEEP_SKIP_DIRS`, `OUTPUT_DIRS` |
| `run_in_sandbox {keep_paths, keep_changes, rewrite, reason}`: `keep_paths` (files, folders or globs, at most 20, inside the repository) stages only those; other changed files are listed, not staged. `keep_changes: true` stages every changed file, but nothing when more than 30 changed | `aro-agent/tools.ts` (`runAndKeep`, `stageKept`, `keptBy`) |
| Staged all or nothing with the same rules as the agent's own edits: CI and secret files on GitHub refused, the scope check (more than 40% of a file over 200 lines needs `rewrite: true` and a reason), a file back to its original stages nothing. Each file's base is the commit the sandbox copied, so a later push to the branch is merged or refused at commit time like any edit | `stageKept`, `ToolRunner.put`, P1's `reconcile` |
| Always a fresh serverless job at the request's pinned commit, never the persistent workspace. A job still running is staged when `sandbox_result` collects it, only if the staged changes are the same as when it started (`state.keepJobs`, hash of the staged changes) | `runAndKeep`, `collect` |
| Keeping a command's changes counts as a change: it needs a plan (and the plan's approval when required), like `edit_file` | `plan.ts` `changesRepo`, `handler.ts` |
| Prompt rule 5, the git-workflow and safe-refactoring skills: format only the files you changed with the repo's own formatter via `keep_paths`; mechanical edits across files as a small Python script; never reformat the whole repository | `handler.ts`, `_shared/skills/` |

Tests: `infra/sandbox/tests/test_keep_changes.py` (10, real git: the two commits and what `git diff` shows; created,
changed, deleted, binary, non-UTF-8, NUL, symlink, dependency and new output folders; BOM and CRLF byte for byte;
keep lists and globs; size and count limits; a whole repo-mode job keeping a scripted edit) and
`supabase/functions/tests/agent_kept_changes_test.ts` (8, against the fake GitHub and a fake sandbox that does what the
handler does: a formatter on one staged file with other touched files left out, a Python script that renames, edits and
deletes files never read, a push meanwhile merged at commit, too many unnamed files, the scope check and `rewrite`, a
slow job staged on collect and refused when the staged changes moved on, no sandbox, an older sandbox, unsafe paths).

Live status (2026-12-14): aro-agent is deployed with P2. The sandbox endpoint (aro-sandbox-cpu) still runs the P1
handler until its env is updated from `infra/runpod/backup/sandbox_env.py` (SHA-256 `8ac90a33…`); until then a
command with `keep_paths` runs normally and the agent says the sandbox can't return changes yet, and there is no git
checkout in the sandbox.

What P2 doesn't do: the formatter must be one the command can run in the sandbox (Python, Node 22, Go and Flutter are
installed there on demand; others with pip or npm); it does not decide which formatter a repository uses, the agent
reads that from the repository; kept changes are text only.
