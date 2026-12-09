---
name: search-first
description: Use before writing a new helper, utility, integration or dependency, to reuse what already exists in the repo or a maintained package.
license: MIT (adapted from affaan-m/ECC, see THIRD_PARTY_NOTICES.md)
metadata:
  title: Search before you build
  triggers: helper, utility, util, utilities, new dependency, add a dependency, add dependency, dependency, package for, library for, integrate, integration, from scratch, reinvent, existing solution, sdk for
---
# Search before you build

Code you don't write has no bugs to fix. Check, in this order, before writing anything new:

## 1. The repo itself
- `search_code` and `grep` for the idea, not just one name (`debounce`, `throttle`, `retry`, `formatDate`, `currency`).
- `find_files` for `utils`, `helpers`, `lib`, `common`, `shared`, `core`. Read what's there before adding a twin.
- Check the dependency file (`package.json`, `pubspec.yaml`, `requirements.txt`, `go.mod`): a package already
  installed may do it.

## 2. A maintained package
- `web_search` and `lookup_docs` for a package that does exactly this. Check: last release date, open issues, downloads,
  licence (MIT, Apache-2.0, BSD are fine; GPL or no licence: ask the user), size and dependencies.
- Use `lookup_docs` for the real API of the version you'd install. Never guess an API from memory.

## 3. Decide, and say why
| What you found | Do |
|---|---|
| Exact match in the repo | Reuse it; extend it if a small change covers the new case |
| Exact match, healthy package | Adopt it (one line in the plan: name, version, licence) |
| Partial match | Wrap it thinly |
| Nothing suitable | Build it, small, following the repo's patterns |

- Adding a dependency is a decision for the user when it's large, unmaintained, or the licence is unclear: `ask_user`.
- Put the decision in `set_plan` (`patterns` or a step) so the user sees it.

## Don't
- Don't add a package for a few lines of code you can write and test.
- Don't search forever: a few minutes, then decide.
