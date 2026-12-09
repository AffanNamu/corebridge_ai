---
name: api-design
description: Use when adding or changing an HTTP API, endpoint, route, request or response shape.
license: MIT (adapted from affaan-m/ECC, see THIRD_PARTY_NOTICES.md)
metadata:
  title: API design
  triggers: api design, rest, rest api, http api, endpoint, endpoints, route, routes, status code, status codes, pagination, paginate, versioning, openapi, swagger, graphql, request body, response body, webhook
---
# API design

First `search_code` for existing routes and copy their style exactly: naming, folder, auth middleware, error shape,
validation library. Consistency beats your preference.

## Shape
- Resources are plural nouns: `GET /orders`, `GET /orders/{id}`, `POST /orders`, `PATCH /orders/{id}`,
  `DELETE /orders/{id}`. Actions that aren't CRUD: `POST /orders/{id}/cancel`.
- GET never changes data. PUT replaces, PATCH changes some fields. Make retries safe: PUT and DELETE are idempotent;
  for POST that charges money or sends messages, accept an idempotency key.
- One naming style for JSON fields across the API (match the repo). Dates in ISO 8601 UTC. Money as integer minor
  units with a currency code.

## Status codes
200 OK, 201 created (with the new resource), 204 no body, 400 bad input, 401 not signed in, 403 not allowed, 404 not found,
409 conflict, 422 failed validation, 429 rate limited, 500 our bug. Never 200 with an error inside.

## Errors
- One error shape everywhere, e.g. `{ "error": { "code": "invalid_email", "message": "...", "details": [...] } }`.
- Messages help the caller fix the request. Never leak stack traces, SQL or internal ids.

## Inputs and lists
- Validate every input at the edge with a schema. Reject unknown fields if the repo does.
- Lists are paginated with a limit cap (cursor pagination for large or changing data) and return the next cursor.
- Check auth and ownership on every route: a user can only read or change their own rows. See `security-check`.

## Changing an existing API
- Don't break callers: add optional fields, never rename or remove without a new version or a migration path.
- `grep` for every caller (app, web, tests) and update them in the same plan.

## Tests
Cover the happy path, bad input, not signed in, someone else's resource, and not found.
