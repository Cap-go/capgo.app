# Supabase -> PlanetScale replication window

While the production database moves from Supabase (PG 17) to PlanetScale
Postgres `capgo_prod` (PG 18), PlanetScale follows Supabase through logical
replication: the publication `capgo_ps_pub` on Supabase and the subscription
`capgo_ps_sub` on PlanetScale. Supabase's `postgres` role isn't a superuser, so
`capgo_ps_pub` can't be `FOR TABLES IN SCHEMA`: it is an explicit list of the
permanent tables in `public`, `private`, `auth_cf` and `pgmq` (UNLOGGED tables
can't be published). Logical replication copies rows, not DDL, so every release has to
apply its migrations to both databases. This page covers how that works and
what it requires.

## How a release applies migrations

`scripts/push-release-migrations.sh`, step "Apply Supabase Migrations" in
`.github/workflows/build_and_deploy.yml`:

1. List the permanent tables in the replicated schemas on Supabase. If that
   fails, the deploy stops before either database changes.
2. `supabase db push` to PlanetScale (`PLANETSCALE_DB_URL`). If it fails, the
   deploy stops and Supabase is not touched.
3. `supabase db push` to Supabase (`DATABASE_URL`).
4. List the tables again. The ones this release created are added with
   `ALTER PUBLICATION capgo_ps_pub ADD TABLE ...` on Supabase. This step is
   skipped (with a log line) while the publication doesn't exist. Tables that
   were already missing from the publication before the release are left
   alone: the publication's list is a deliberate choice.
5. `ALTER SUBSCRIPTION capgo_ps_sub REFRESH PUBLICATION` on PlanetScale, so
   the new tables start replicating. With the default `copy_data = true`, the
   refresh copies their current Supabase rows.

If step 3, 4 or 5 fails, the deploy fails and prints the exact SQL to run by
hand, including the tables already created. A rerun of the deploy won't publish
them, because they then exist before the push.

PlanetScale goes first because a subscriber may have more columns or tables
than the publisher (the extra columns take their default), but replication
stops as soon as Supabase sends a column or table PlanetScale doesn't have.

The workflow sets `PLANETSCALE_DB_URL` from the `PLANETSCALE_DB_URL_PROD`
secret, on PROD only. Without that secret, only Supabase is pushed, exactly as
before. `PLANETSCALE_SUBSCRIPTION` and `SUPABASE_PUBLICATION` override the
subscription and publication names. The replicated schemas come from
`replicatedSchemas` in `supabase/replication-window.json`, so keep that list
equal to the schemas of the publication's tables.

### TLS certificate path

The Supabase CLI needs an actual CA-bundle file in `sslrootcert`; it cannot
use PlanetScale's `sslrootcert=system` shortcut. Set `PLANETSCALE_DB_URL_PROD`
with `sslmode=verify-full&sslrootcert=/etc/ssl/certs/ca-certificates.crt` on
the Linux deploy runner. For a local macOS push, use
`sslmode=verify-full&sslrootcert=/etc/ssl/cert.pem` instead.

If the URL still contains `sslrootcert=system`, the push script replaces it
with the first readable file from those two paths and sets
`sslmode=verify-full` to preserve the shortcut's certificate and hostname
verification. Both `supabase db push` and the `psql` subscription refresh use
that resolved URL, so neither needs libpq 16's `system` support. An explicit
CA file path is passed through unchanged. If neither system CA file exists,
the script stops before pushing either database; provide a readable file path
in the URL.

### Migration history

Each database keeps its own migration history in
`supabase_migrations.schema_migrations`. That schema stays out of the
publication. Before the secret is set, PlanetScale's history must already list
every migration its loaded schema contains (the baseline and anything after
it), or `db push` would try to apply them again.

As of the 2026-12-15 schema load, `capgo_prod` already records migrations
through `20261215180000` in its own `supabase_migrations`. Do not replay those
migrations on PlanetScale. When opening the window, set `checkAfter` to the
latest migration confirmed as applied on both databases.

## Roles

### Publication (Supabase)

`ALTER PUBLICATION ... ADD TABLE` must run as the owner of `capgo_ps_pub`, and
that role must also own each new table (membership in the owning role counts)
([ALTER PUBLICATION](https://www.postgresql.org/docs/17/sql-alterpublication.html)).
`DATABASE_URL` logs in as `postgres`, which creates the tables in `supabase db
push`, so create `capgo_ps_pub` as `postgres` too. Tables owned by another role
(`auth_cf` belongs to `gotrue_cf`) need `postgres` to be a member of it.

### Subscription (PlanetScale)

Only the owner of a subscription (or a member of the owner's role) can run
`ALTER SUBSCRIPTION ... REFRESH PUBLICATION`. So:

- Create `capgo_ps_sub` as the same role that `PLANETSCALE_DB_URL` logs in as:
  PlanetScale's default `postgres` role, which has `REPLICATION` and
  `pg_create_subscription`
  ([PlanetScale roles](https://planetscale.com/docs/postgres/connecting/roles)).
  If the subscription was created by another role, either grant the deploy role
  membership in it (`GRANT <owner role> TO <deploy role>`) or run
  `ALTER SUBSCRIPTION capgo_ps_sub OWNER TO <deploy role>`, which needs
  `CREATE` on the database and the right to `SET ROLE` to the new owner
  ([ALTER SUBSCRIPTION](https://www.postgresql.org/docs/18/sql-altersubscription.html)).
- Since PG 16, the apply worker writes each table as that table's owner, so the
  subscription owner must be able to `SET ROLE` to every replicated table's
  owner (`auth_cf` tables belong to `gotrue_cf`). Otherwise create the
  subscription with `run_as_owner = true`.
- `REFRESH PUBLICATION` can't run inside a transaction block; the script sends
  it as a single `psql --command`.

The Supabase password stored in the subscription is a separate concern: use a
dedicated replication role on the Supabase side
([agents-work#130](https://github.com/WcaleNieWolny/agents-work/issues/130)).

## Additive-only migrations

While the window is open, a migration may only add things. CI rejects, in the
replicated schemas (`replicatedSchemas` in `supabase/replication-window.json`):

| Rejected | Why |
| --- | --- |
| `DROP TABLE`, `ALTER TABLE ... DROP COLUMN`, `DROP SCHEMA`, `DROP TYPE ... CASCADE` | PlanetScale loses the table or column first while Supabase still sends it. |
| `RENAME` of a table, column or schema, `ALTER TABLE ... SET SCHEMA` | Same: PlanetScale no longer has the name Supabase sends. |
| `ALTER COLUMN ... TYPE` | PlanetScale expects the new type while Supabase sends the old one. |
| `ALTER TYPE ... RENAME VALUE` | PlanetScale rejects the old enum value Supabase still sends. |
| `INSERT`, `UPDATE`, `DELETE`, `MERGE`, `TRUNCATE`, `COPY ... FROM` | The migration runs on both databases, then replication copies Supabase's rows again: duplicate keys stop the subscription. |
| `CREATE TABLE ... AS`, `SELECT ... INTO`, `ALTER TABLE ... SET LOGGED` | Filled on both databases, then `REFRESH PUBLICATION` copies the rows again. |
| `pgmq.create*()` | It inserts the queue's row into `pgmq.meta`, a replicated table: duplicate keys. |
| `EXECUTE` inside a `DO` block | Dynamic SQL can't be checked. |

Statements inside `DO` blocks are checked too. Function and trigger bodies are
not: they don't run during the migration.

What to do instead:

- Contract changes (drop, rename, type change) wait for the switch. Until then,
  keep the old column or table and stop using it in code.
- Data changes run once on Supabase, outside the migrations; replication brings
  them to PlanetScale. A new table starts empty and is filled after the release.
- New tables are fine: the push script adds them to the publication. A new
  queue is not: wait for the switch, or create its `q_`/`a_` tables with
  `CREATE TABLE` and insert its `pgmq.meta` row once on Supabase after the
  release.
- A function that changes data when called (`SELECT some_fn()`) can't be seen by
  the check. Don't call one from a migration during the window.
- If a file only touches tables that are not published (an `UNLOGGED` table
  such as `http_dispatch_outbox`, or a schema outside the list), add
  `-- replication-window: allow <reason>` to the comment lines at the top of
  the file. That skips the whole file, so the reviewer must read it.

For a real seed example, `20261215180000_fix_cron_scheduler_and_stat_app_queue.sql`
inserts the singleton row in `public.cron_scheduler_state`. With the window
active and `checkAfter` before that migration, the guard rejects its `INSERT`,
even though it uses `ON CONFLICT DO NOTHING`: replication's initial copy can
still collide with the row seeded on PlanetScale. This is a replicated table,
so it must not receive an allow annotation. Future migrations must create the
table empty and seed it once on Supabase, outside the migration.

## Opening and closing the window

Open (before `capgo_ps_pub` and `capgo_ps_sub` are created):

1. A PR sets `"active": true` in `supabase/replication-window.json` and
   `checkAfter` to the newest migration already applied on both databases.
   From then on, `scripts/check-replication-window-migrations.ts` checks every
   newer migration in the "Lint and typecheck" CI job.
2. Add the `PLANETSCALE_DB_URL_PROD` GitHub secret (the subscription owner's
   connection string).

Close (at the switch): remove the secret, then set `"active": false`.

To run the check locally: `bun scripts/check-replication-window-migrations.ts`.
