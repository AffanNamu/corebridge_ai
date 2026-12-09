---
name: error-handling
description: Use when adding or improving error handling, retries, timeouts, fallbacks or user-facing error messages.
license: MIT (adapted from affaan-m/ECC, see THIRD_PARTY_NOTICES.md)
metadata:
  title: Error handling
  triggers: error handling, handle errors, handle the error, exception handling, try catch, try/catch, retry, retries, timeout, timeouts, fallback, graceful, gracefully, unhandled, error message, error messages, error state, offline
---
# Error handling

Handle errors where you can do something useful; let the rest reach one place that logs and reports them.

## Rules
- Never swallow an error: no empty `catch`, no `catch` that only logs and then carries on as if it worked.
- Catch the specific error you expect (not found, timeout, validation). Re-throw the rest.
- Validate input at the edge (API handler, form, file parser) and fail fast with a clear message.
- Every network call has a timeout. Retry only safe operations (reads, idempotent writes), only on temporary failures
  (timeouts, 429, 502, 503), with a few tries and growing waits. Never retry a 4xx caused by bad input.
- Clean up in `finally` (close files, release locks, stop spinners).
- Keep the cause: wrap with context (`cause`, `rethrow`, `from err`) instead of replacing the error.

## What users see
- Say what happened and what to do next, in plain words: "Couldn't save. Check your connection and try again."
- Never show stack traces, SQL, internal ids or secrets. Log those on the server instead.
- UI has loading, empty, error and offline states, and a way to retry.

## Logging
- Log once, where the error is handled, with enough context to reproduce (ids, operation) and no secrets or personal data.
- Use the repo's logger and error reporter. `search_code` for it before adding one.

## Follow the repo
`search_code` for how errors are already handled (a Result type, error classes, middleware, an error boundary) and
use that pattern. Don't introduce a second style.

## Tests
Add tests for the failure paths you touched: timeout, bad input, server error, retry gives up.
