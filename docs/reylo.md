# Checking backend PostgreSQL with Reylo

Use Node 24 or newer and the repository's Bun version. After installing dependencies, run the following in the worktree.

```sh
bun run db:up
bun run db:provision
bun run db:generate-queries
bun run typecheck:backend
bun run db:check-queries
```

The check uses the worktree's local PostgreSQL database. CI provisions the same database from migrations and fails on SQL errors or stale generated types. Run `bun run db:down` when you no longer need that local database.

## Writing a query

Keep the parameterized SQL next to the caller. For a new result type, import `ReyloRows` from the backend's `reylo.generated.ts` with a type-only import. Choose a unique, descriptive key, then regenerate and commit the file.

```ts
const result = await client.query<ReyloRows['findAppOwner']>(
  'SELECT owner_org FROM public.apps WHERE app_id = $1',
  [appId],
)
```

The same convention works with the pg executor's `execute` and the JSON query helpers. The generator reads the TypeScript syntax tree, sends temporary SQL files to `reylo analyze`, and maps the resulting PostgreSQL column descriptors to the driver's return types. The existing clients retain control of connections, authorization, transactions, logging and decoding. Direct pg reads return int8 as strings and timestamps as dates. The JSON wrappers serialize those fields as numbers and strings. Structured JSON still needs an application schema.

## Coverage

The scanner checks inline PostgreSQL statements under `supabase/functions` and `cloudflare_workers`, including statements without a generated row type. It expands literal alternatives and analyzes examples from the console, manifest, channel, deployment and builder query generators. For repeated positional parameters, Reylo examines a copy with distinct parameter slots. It cannot verify that two occurrences accept the same value or that the caller supplied the correct arguments.

Run `bun run db:check-queries --verbose` to see how each detected dynamic template is covered. An uncovered site fails the check with its file and line. Add a call to the production builder in `scripts/reylo.ts` or `scripts/reylo-coverage.ts`. The checker uses a Bun loader in the analysis process to record which template expressions run. Each site must emit SQL that appears in a complete statement from its file. Two templates with identical SQL must each execute. The loader never runs in Workers. For queries without a standalone builder, declare representative values for each interpolation in `coverageCases`. The checker substitutes those values into the source template and sends each combination to Reylo against the migrated database.

Coverage counts source sites. A passing run means each detected template has at least one example. It cannot prove every runtime combination, follow arbitrary string assembly across functions, or check SQL supplied entirely by a caller. Test actual execution separately, including role permissions and replica availability.

Analytics Engine builders have separate structural checks for SELECT statements, dataset names and unresolved placeholders. PostgreSQL cannot validate their dialect. Dedicated Cloudflare analytics, notification storage and translation modules using other dialects remain outside the PostgreSQL scan. Query performance requires separate benchmarks.

## Driver boundary

Use `getPgExecutor` with the existing primary, replica or lazy connection. Import `sql` from `plugin_runtime/utils/pg_sql.ts`. Interpolations bind one parameter each, including arrays. Use `= ANY(${values})` for array membership. Only composed SQL fragments are inlined. Keep `sql.raw` limited to trusted syntax, and use `sql.identifier` for allowlisted column names. Plugin types use keys starting with `plugin.` and live in `plugin_runtime/reylo.generated.ts`.

Transactions check out one connection for the callback. Use the callback executor for every statement. Workers, replication tools, scripts and tests use the standalone `drizzle-orm/postgres/client` driver. Its Worker entry point uses `cloudflare:sockets`. The terminal uses the driver directly. Other callers use `plugin_runtime/utils/pg_driver.ts` for object rows, pooling and session setup. No ORM schema or query builder is needed.

Pass one statement per query. The driver pipelines the fixed transaction setup statements and keeps quoted claims intact. For trusted migration and fixture files, use `runSqlScript` from `scripts/run-sql-script.ts`. It uses the PostgreSQL parser to separate statements and keeps the whole file on one connection. The parser stays out of Worker bundles.
