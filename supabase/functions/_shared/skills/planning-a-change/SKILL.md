---
name: planning-a-change
description: Use for any request that touches more than one file, adds a feature, or is unclear, before the first change.
license: MIT (adapted from obra/superpowers' brainstorming and writing-plans and affaan-m/ECC's planner, see THIRD_PARTY_NOTICES.md)
metadata:
  title: Planning a change
  triggers: feature, new feature, implement, redesign, migrate, migration, integrate, integration, new screen, new page, endpoint, api, add support, build a, build an, create a, create an, refactor, plan
---
# Planning a change

Plan like a senior engineer: specific, small steps a careful junior developer could follow, each one checkable.

## 1. Understand
- Restate the goal in one sentence and list the requirements. What does "done" look like for the user?
- Explore first: `find_files`, `search_code` and `read_file` the code you'll touch and the code that calls it.
- If something only the user can decide is unclear (scope, behaviour, trade-off), call `ask_user` with 2–4 options and your
  recommendation first. Don't ask what you can find out from the code.

## 2. Find the patterns to mirror
Before planning, find how this repo already does the same kind of thing and copy it. Note one example each, with its file:
naming, error handling, data access, and tests (where they live, which framework). If nothing similar exists, say so; don't
invent a new style.

## 3. Plan
Call `set_plan`. For a one-file fix, goal and 2–4 steps are enough. For a feature or several files, also give:
- `complexity` (small, medium, large) and `requirements`,
- `patterns`: the examples from step 2,
- for each step: the exact `files`, a `check` (a test, a command, or what to read) and its `risk` (low, medium, high),
- `testing`: which tests you'll add or run, `risks` with a mitigation each, and `success_criteria` the user can verify.

Large work goes in phases that each leave the code working and could be merged alone: 1) the smallest useful slice,
2) the full happy path, 3) errors and edge cases, 4) polish. Never a plan where nothing works until the last step.
A large plan or a high-risk step is shown to the user for approval: wait for it before changing anything.

## 4. Check the plan before you start
Red flags to fix in the plan: a step without a file path, no testing, a step that can't be checked, a step over ~50 lines of
new code (split it), features the user didn't ask for (YAGNI), rewriting what could be extended.

## 5. Work the plan
One step at a time; update `set_plan` as steps finish and check each step before the next. If you learn the plan is wrong,
update it and tell the user why.
