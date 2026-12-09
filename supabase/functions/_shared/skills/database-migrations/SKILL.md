---
name: database-migrations
description: Use when changing a database schema, writing a migration, adding a table, column or index, or backfilling data.
license: MIT (adapted from affaan-m/ECC, see THIRD_PARTY_NOTICES.md)
metadata:
  title: Database migrations
  triggers: database, db, schema, migration, migrations, table, tables, column, columns, index, indexes, alter table, backfill, postgres, postgresql, mysql, sqlite, supabase, prisma, drizzle, rls, row level security, foreign key
---
# Database migrations

Data is the one thing you can't redeploy. Every migration must be safe on a live database with real rows.

## Before writing
- `find_files` for the migrations folder and read the last two migrations: copy the tool, naming and style.
- Never edit a migration that has already shipped. Add a new one.
- Put the migration in the plan with `risk: high` if it drops, renames or rewrites data.

## Safe changes
- New column: nullable or with a constant default. Make it `NOT NULL` later, after a backfill.
- Rename or change a type in steps: add the new column, write to both, backfill, switch reads, drop the old one in a later
  release. Never in one migration while old code still runs.
- Drop a column or table only after no deployed code reads it. `grep` the whole repo (app, web, functions, SQL) first.
- Large tables: create indexes without long locks (`CREATE INDEX CONCURRENTLY` on Postgres, outside a transaction).
  Backfill in batches, not one giant `UPDATE`.
- Add foreign keys and an index on every foreign key column.

## Security
- New tables that users can reach get row level security (or the repo's equivalent) in the same migration, with policies
  that only allow a user their own rows. Check with `security-check`.
- Never put secrets or real personal data in a migration or seed file.

## Make it reversible and testable
- Use `IF NOT EXISTS` / `IF EXISTS` where the tool allows, so a re-run doesn't fail.
- Write the down step, or say in the plan why the change can't be undone.
- If a sandbox is available, run the migrations from scratch with `run_in_sandbox` and run the tests against it.

## Report
List what the migration changes, how long it might lock, whether it's reversible, and what must be deployed first.
