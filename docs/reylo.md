# Checking backend PostgreSQL with Reylo

The repository pins Reylo `0.12.0` exactly. Use Node 24 or newer and the repository's Bun version. After installing dependencies, run the following in the worktree.

```sh
bun run db:up
bun run db:provision
bun run db:generate-queries
bun run typecheck:backend
bun run db:check-queries
```

The check uses the worktree's local PostgreSQL database. Run it against a clean provisioned database (before `bun run db:test` installs pgTAP's `test_overrides.now()` schema, which alters Reylo's static analysis). CI provisions the same database from migrations and fails on SQL errors, stale generated modules, or uncovered dynamic builders. Run `bun run db:down` when you no longer need that local database.

The query modules run in parallel, and Reylo keeps their analyses in `reylo/.cache` (ignored by git, saved between CI runs). An entry is reused only while the statement, the Reylo engine, and the database schema are unchanged. Dynamic statements are analyzed on every run.

## Writing a query

Static PostgreSQL queries live in `.sql` files inside their domain's query directory (configured in `.reylo.yaml` and registered in `QUERY_MODULES` in `scripts/reylo.ts`), compiled with Reylo's built-in TypeScript codegen (`reylo generate -g typescript`):

```sql
-- supabase/functions/_backend/files/queries/get_app_preview_by_id.sql
SELECT app_id, allow_preview
FROM public.apps
WHERE app_id = :appId
```

Run `bun run db:generate-queries` to regenerate the matching `queries.generated.ts` module, then call `.run(client, params)` directly on `PgClient`, `PgQueryClient`, `PgExecutor`, or `PgTransaction`:

```ts
import { getAppPreviewById } from './queries.generated.ts'

const app = await getAppPreviewById.run(pgClient, { appId })
```

### Runtime decoding & parameter rules

- **Named parameters (`:camelCase`):** Each `:param` may appear once per statement; use a `WITH input AS (SELECT :param::type AS col)` CTE when a parameter is reused.
- **Nullable parameters:** Annotate nullable parameters with `:param::nullable(type)` (for example `:cursor::nullable(timestamptz)`) and pass `null`, not `undefined`.
- **Cardinality:** Reylo infers `one` (`Row`), `maybeOne` (`Row | null`), `many` (`Row[]`), and `none` (`void`). For DML that checks row counts, add `RETURNING 1 AS ok` (or `RETURNING id`) and check `.length` / `row !== null`.
- **Type decoding:** `int8` (`bigint`) decodes to JS `bigint` (convert with `Number(...)` or `String(...)` before JSON serialization, or cast `COUNT(*)::int` in SQL); `timestamptz` decodes to ISO 8601 UTC `string` (and requires ISO strings, not `Date` objects, as input parameters); `json`/`jsonb` decodes to parsed objects and encodes JS objects/arrays automatically (do not pre-stringify).
- **Per-domain generated modules:** Query directories are split by worker/domain (`files`, `mcp`, `plugin_runtime`, `triggers`, `private`, `public`, `utils`, `cloudflare_workers/api`, `cloudflare_workers/terminal`) so Cloudflare Workers only bundle the queries they import.
- **Compact generated modules:** `scripts/reylo.ts` passes every `reylo generate -g typescript` output through `compactGeneratedModule` before writing it (and before comparing it in `db:check-queries`). It drops the JSDoc echo of each statement's SQL (the `.sql` file and the `sql` field already hold it, and Reylo's advisory `EXPLAIN` notes in it vary between runs; `--lint` reports missing indexes instead), marks each `reylo.definePostgresQuery(...)` call `/*#__PURE__*/` so bundlers drop queries a Worker never imports, and writes the `Params`, `Row` and `QueryError` arguments of each `as Query<...>` as references to the query's own `export declare namespace` members. Exported values and types stay identical. The transform is idempotent and throws, instead of writing anything, on a query it cannot read or whose inline and namespace types differ. Never edit `*.generated.ts` by hand: change the `.sql` file and run `bun run db:generate-queries`.
- **Clauses with `.extend()`:** Import `where`, `orderBy`, `limit`, `offset`, `count` and `sql` from `supabase/functions/_backend/utils/reylo_clauses.ts`, never at runtime from `'reylo'` (its root entry carries the whole SQL analyzer, ~1.6 MB, which must not reach Workers or Edge Functions). `import type` from `'reylo'` is fine. A query takes clauses when it returns many rows and its statement has no outer `ORDER BY`, `LIMIT`, `OFFSET`, `FETCH`, row lock or writing `WITH` of its own:

  ```ts
  import { count, limit, orderBy, where } from '../utils/reylo_clauses.ts'
  import { listChannelsByApp } from './queries.generated.ts'

  const page = await listChannelsByApp
    .extend(where`${listChannelsByApp.$public} = ${true}`, orderBy`${listChannelsByApp.$name}`, limit(50))
    .run(pgClient, { appId })
  const total = await listChannelsByApp.extend(where`${listChannelsByApp.$ios}`, count()).run(pgClient, { appId })
  ```

  `reylo_clauses.ts` takes its runtime from `reylo_module.generated.js`, which bundles `reylo/module` and Reylo's clause builders (~240 KB minified). `scripts/bundle-supabase-edge-functions.ts` resolves that file to the same `node_modules/reylo` sources the generated query modules import, so a bundled Edge Function keeps one tree-shaken copy of Reylo.
- **Shared bases (`utils/shared_queries/`):** `tenancy`, `billing`, `identity` and `ops` hold lean, cross-module bases (`*_ref.sql`, `*_full.sql`, `*_billing.sql`, `*_onboarding.sql`: a bare `SELECT <cols> FROM public.<table>`) plus exact-duplicate wrappers (`select_one`, `set_local_config`, `lock_rbac_org`, advisory locks, `delete_stripe_info_by_customer_id`). Narrow a base at the call site with `.extend(where, orderBy, limit, offset, count)` instead of adding another single-table `.sql` file; `utils/shared_queries/lookups.ts` has the repeated lookups (`getAppOwnerOrg`, `getUserEmailById`, `getPlanByName`, ...). `db:check-queries` refuses a `WHERE`, `ORDER BY`, `LIMIT`/`OFFSET`, row lock or `public.*()` call in an extendable base and any read of `app_versions.manifest` under `shared_queries/` (`checkSharedBaseGuardrails`), and analyzes every shape in `extend_profiles.ts` against the migrated database, so add a profile for each new base or lookup. Base columns pass through untouched: `int8` ids decode to `bigint`, so convert with `Number(...)` where the old query cast `::float8`.
- **Supabase Edge Functions runtime:** `supabase/functions/deno.json` maps `reylo` and `reylo/module` to `supabase/functions/_backend/utils/reylo_module.generated.js` (`reylo/module` plus the clause builders, generated and checked by `scripts/reylo.ts`) so `supabase functions deploy --use-api` never pulls `@reylosql/engine-*` native CLI binaries. Any Supabase Edge Function entrypoint that executes generated queries must keep a side-effect-free `import '../_backend/utils/reylo_module.generated.js'` so the `--use-api` asset uploader includes it. Typecheck Reylo through `tsc`/node_modules, not `deno check`.
- **Index linting:** Run `bun run db:check-queries -- --lint` (or `DATABASE_URL="$(bun run db:url | tail -n1)" ./node_modules/.bin/reylo lint <dir>`) to run Reylo's `EXPLAIN`-based missing-index linter.

## Dynamic SQL & Analytics Engine coverage

Genuinely dynamic SQL builders (such as the console query compiler, dynamic `UPDATE` column builders, `manifest_size.ts`, and `pluginStateSelects.ts`) stay in TypeScript and are still verified against the migrated database via `reylo analyze` in `scripts/reylo.ts` and `scripts/reylo-coverage.ts`.

Run `bun run db:check-queries --verbose` to see how each detected dynamic template is covered. An uncovered site fails the check with its file and line. New static PostgreSQL queries written inline in `.ts` files fail `db:check-queries` and must be placed in `.sql` files instead.

Analytics Engine builders have separate structural checks for `SELECT` statements, dataset names, and unresolved placeholders. Dedicated Cloudflare analytics, notification storage, and D1/SQLite translation modules remain outside the PostgreSQL scan.

## Driver boundary

Workers, replication tools, scripts, and tests use the standalone `drizzle-orm/postgres/client` driver (`plugin_runtime/utils/pg_driver.ts`), whose Worker entry point uses `cloudflare:sockets`. Both `pg_driver.ts` (`Client`, `Pool`, `PoolClient`), `createLazyPgClient`, and `pg_executor.ts` (`PgExecutor`, `PgTransaction`) expose Drizzle's native Postgres connection protocol (`Symbol.for('@drizzle/postgres:Connection')` + buffer-mode `query()`), so native Reylo `.run()` works across every connection, lazy read handle, and transaction without any extra wrapper.

Pass one statement per query. The driver pipelines fixed transaction setup statements and keeps quoted claims intact. For trusted migration and fixture files, use `runSqlScript` from `scripts/run-sql-script.ts`.
