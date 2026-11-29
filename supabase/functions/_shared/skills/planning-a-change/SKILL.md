---
name: planning-a-change
description: Use for any request that touches more than one file, adds a feature, or is unclear, before the first change.
license: MIT (adapted from obra/superpowers' brainstorming and writing-plans, see THIRD_PARTY_NOTICES.md)
metadata:
  title: Planning a change
  triggers: feature, new feature, implement, redesign, migrate, migration, integrate, integration, new screen, new page, endpoint, api, add support, build a, build an, create a, create an
---
# Planning a change

Understand what is wanted, then plan small steps a careful junior developer could follow.

## 1. Understand
- Restate the goal in one sentence. What does "done" look like for the user?
- Explore first: `find_files`, `grep` and `read_file` the code you'll touch and the code that calls it.
- If something only the user can decide is unclear (scope, behaviour, trade-off), call `ask_user` with 2–4 options and your
  recommendation first. Don't ask what you can find out from the code.

## 2. Plan
Call `set_plan` with the goal and 3–8 steps. Each step names:
- the exact file(s) to change and what changes,
- how you'll check it (a test, a command, or what to read).
Prefer steps that keep the code working after each one. Keep it small: no features the user didn't ask for (YAGNI).

## 3. Work the plan
Do one step at a time, update `set_plan` as steps finish, and check each step before the next. If you learn the plan is
wrong, update it and tell the user why.
