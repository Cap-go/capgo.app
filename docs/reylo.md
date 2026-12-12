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

Run `bun run db:check-queries --verbose` to see unresolved template locations. Runtime identifiers, arbitrary projections, filters and SQL assembled across functions cannot be exhaustively inferred. Add representative calls to the builder in `scripts/reylo.ts` and test actual execution separately. Analytics Engine and D1 queries use different SQL dialects. This check also does not validate replica availability, RLS behavior, or query performance.

## Driver boundary

Use `getPgExecutor` with the existing primary, replica or lazy connection. Import `sql` from `plugin_runtime/utils/pg_sql.ts`. Interpolations bind one parameter each, including arrays. Use `= ANY(${values})` for array membership. Only composed SQL fragments are inlined. Keep `sql.raw` limited to trusted syntax, and use `sql.identifier` for allowlisted column names. Plugin types use keys starting with `plugin.` and live in `plugin_runtime/reylo.generated.ts`.

Transactions check out one connection for the callback. Use the callback executor for every statement. Workers, replication tools, scripts and tests use the standalone `drizzle-orm/postgres/client` driver. Its Worker entry point uses `cloudflare:sockets`. The terminal uses the driver directly. Other callers use `plugin_runtime/utils/pg_driver.ts` for object rows, pooling and session setup. No ORM schema or query builder is needed.

Pass one statement per query. The driver pipelines the fixed transaction setup statements and keeps quoted claims intact. For trusted migration and fixture files, use `runSqlScript` from `scripts/run-sql-script.ts`. It uses the PostgreSQL parser to separate statements and keeps the whole file on one connection. The parser stays out of Worker bundles.
