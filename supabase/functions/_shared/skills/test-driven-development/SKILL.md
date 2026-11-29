---
name: test-driven-development
description: Use when adding a feature or changing behaviour in a repository that has tests, before writing the implementation.
license: MIT (adapted from obra/superpowers, see THIRD_PARTY_NOTICES.md)
metadata:
  title: Test first
  triggers: add feature, new feature, implement, add support, add a function, add an endpoint, write tests, add tests, test, tests, tdd, unit test, coverage
---
# Test first

Write the test before the code. If you never saw a test fail, you don't know it tests the right thing.

## The cycle
1. **Find the test setup**: `find_files` for `*_test.*`, `*.test.*`, `test_*.py`, `spec/`; read one existing test and copy its style, helpers and naming.
2. **Write one small failing test** for the next piece of behaviour, describing what the user asked for (not how you'll build it).
3. **Watch it fail** with `run_in_sandbox`. It must fail for the right reason (the feature is missing), not because of a typo or import error.
4. **Write the least code that makes it pass.** No extra options or features the test doesn't need.
5. **Run all the tests** again. Fix anything you broke before moving on.
6. **Tidy up** (names, duplication) with the tests still passing. Then the next test.

## When you can't run code
Still write the test first, and say clearly in your summary that it hasn't been run. Check CI with `get_ci_status` after pushing.

## Exceptions
Configuration files, generated code and throwaway prototypes don't need a test first. If unsure, ask the user.
