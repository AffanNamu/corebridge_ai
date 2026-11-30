---
name: library-docs
description: Use when you write code against a library, framework or API you are not certain about (its version, function names or options).
license: Proprietary (ARO AI)
metadata:
  title: Check the library docs
  triggers: library, package, sdk, framework, upgrade, update dependency, version, deprecated, migration guide, api docs, documentation, how to use
---
# Check the library docs

Don't invent functions or options. Check them.

1. **Find the version in use**: read `package.json`, `pubspec.yaml`, `requirements.txt`, `pyproject.toml`, `go.mod` or the lock file.
2. **See how this repo already uses it**: `grep` for the import and copy the patterns that already work here.
3. **Look up the docs** for that version:
   - If you have `lookup_docs`, use it first: the library, one specific question, and the version from step 1.
   - Otherwise, or if it finds nothing: `web_search` ("<library> <version> <function> docs"), then `read_webpage` on the
     official documentation (not random blogs).
4. Use only what the docs show. If the docs and the code disagree, trust the installed version's docs.
5. Say which docs you used in your summary (the library and version, or the URLs).
