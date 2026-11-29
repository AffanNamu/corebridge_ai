---
name: spec-driven-development
description: Use in Spec mode, or for a large feature or new app, to agree on a written spec before planning and building, then check the result against it.
license: MIT (method adapted from github/spec-kit, see THIRD_PARTY_NOTICES.md)
metadata:
  title: Spec first
  triggers: spec, specification, requirements, prd, design doc, spec first, new app, big feature, large feature
  weight: 2
---
# Spec first

Agree on WHAT and WHY in writing before deciding HOW. Then build to the spec and prove each point is met.

## 1. Explore, then write the spec
- Call `set_plan` with the steps: Write the spec · Get approval · (build steps come after approval).
- Read the code the feature touches (`find_files`, `grep`, `read_file`) so the spec fits this repo.
- Write `docs/specs/<short-name>.md` with `write_file`. Keep it short and concrete:
  - **Goal**: one or two sentences: the problem and who has it.
  - **User stories**: "As a …, I want …, so that …" (3–6).
  - **Requirements**: numbered **R1, R2, …**, each one testable ("must …"). Nothing about frameworks or code structure.
  - **Out of scope**: what this will not do.
  - **Acceptance checks**: numbered **A1, A2, …**, each one a check someone can run or see.
  - **Open questions**: mark anything unclear as `[NEEDS CLARIFICATION: …]`.

## 2. Get approval
Call `ask_user`: "Here is the spec in docs/specs/<name>.md: approve it, or tell me what to change?" with the options
"Approve the spec" (recommended) and "Change something". Answer open questions with the user first. Don't build before approval.

## 3. Plan and build from the spec
Update `set_plan`: each step names the requirement(s) it delivers (e.g. "Add the export endpoint (R2, R3)"). Build step by step,
with tests for the acceptance checks where the repo has tests.

## 4. Converge
Before committing, re-read the spec. For every R and A, decide **met** / **not met**, with evidence (a test, a file and line,
a command output). Fix what is not met, or tell the user why not. Add a short "Status" section to the spec file with the result,
then commit, and finish with a table: requirement → met? → evidence.
