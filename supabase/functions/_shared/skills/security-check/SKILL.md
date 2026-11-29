---
name: security-check
description: Use when a change touches sign-in, passwords, tokens, payments, user input, file uploads, database queries, permissions or secrets.
license: Proprietary (ARO AI)
metadata:
  title: Security check
  weight: 3
  triggers: auth, login, sign in, password, token, jwt, session, cookie, payment, upload, sql, query, permission, role, admin, secret, api key, security, encrypt, cors, webhook
---
# Security check

Before committing a change in sensitive code, check these and fix anything that fails:

1. **Secrets**: no keys, tokens or passwords in code, tests, logs or config committed to the repo. They come from environment variables or a secrets store.
2. **Input**: everything from users, files or other services is checked (type, length, format) before use.
3. **Queries**: database queries use parameters, never string-joined user input. Same for shell commands and file paths (no `..`).
4. **Permissions**: every action checks *who* is asking and that they own the data, on the server, not only in the app.
5. **Errors**: error messages and logs don't leak secrets, tokens, stack traces or other users' data.
6. **Dependencies**: no new package you can't explain; prefer well-known ones.

Say in your summary which of these you checked. If something risky is out of scope, tell the user instead of silently leaving it.
