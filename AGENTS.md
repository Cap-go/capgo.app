# AGENTS.md

This file provides guidance to AI agents (Claude Code, Cursor, Copilot, etc.)
when working with code in this repository.

## Forks and branding

All code in this repository is licensed under the [AGPL-3.0](LICENSE). That
license covers the code only. It grants no rights to the Capgo name, wordmark,
logos, or other branding, which Digital Shift OU owns. If you are building a
public fork, a derivative project, or a hosted or self-hosted service presented
to others from this code, rebrand it: replace the Capgo name, logos, icons, and
domains with the project's own, and make clear it is not Capgo and not endorsed
by Capgo. Private internal self-hosting and truthful plain-text attribution are
fine. See [TRADEMARK.md](TRADEMARK.md).

## Admin dashboard

The admin dashboard lives in [`Cap-go/capgo_admin_dashboard`](https://github.com/Cap-go/capgo_admin_dashboard) and reads the Capgo database read-only; Capgo carries no admin code.

When a bug affects a dashboard dataset, include the historical repair in the same pull request. Identify the affected period, reconstruct each recoverable day from authoritative records, and verify the corrected series against those records. Document any dates or values that cannot be recovered and why. Dashboard trends over time are our highest priority.

## MUST NOT — never publish private customer data

**This repository is public.** Chat, tickets, and internal messages may contain
customer emails, names, org IDs, app IDs, API keys, or other private data.
Private context in a conversation does **not** authorize putting it in git.

### You MUST NOT

- Put customer emails, names, phone numbers, or other PII in source, comments,
  tests, fixtures, commit messages, PR titles, PR bodies, issue bodies, or
  review comments.
- Copy private details from chat "for context" into a public PR, issue, or
  commit.
- Use a real customer identifier as a seed, example, or reproduction case.

Describe the bug in generic terms. If a fixture identity is required, invent a
clearly fake one (`customer-onboarding@example.com`).

## MUST NOT — never break already-published CLI versions

**We cannot break `@capgo/cli` releases that customers already run in production.**

The last published CLI is the newest `cli-<semver>` git tag (and the matching
`@capgo/cli` version on npm when it exists). Customers do not upgrade the CLI on
every backend deploy.

### You MUST NOT

- Revoke `GRANT` / `EXECUTE` on an RPC that the last published CLI still calls
  (for example `.rpc('get_user_id', { apikey })` on the anonymous API-key path).
- Change backend identity resolution in ways that break the last published CLI
  without shipping a CLI release that stops using the old path first.
- Make CI pass by **inverting** published-CLI contract tests to expect permission
  denied (`42501`). Those tests assert **success** — that is the contract.
- Test only the PR-branch workspace CLI when validating RPC/grant changes. CI must
  exercise the **published** npm CLI against the PR schema.

### Before you revoke anon/service access on a CLI-facing RPC

1. Ship a CLI release that no longer calls it.
2. Wait for customers to upgrade (the `cli-*` tag must reflect the new behavior).
3. Only then revoke or harden the RPC.

### Where this is enforced

- CI job: **`CRITICAL — Published CLI / do not break old CLI`**
- Tests: `tests/published-cli-rpc-contract.test.ts` (live contract; do not invert)
- Helpers: `scripts/published-cli-contract.ts` (parses `.rpc('...')` from the last `cli-*` tag)

Org-perm / invite **oracle** RPCs (`invite_user_to_org_rbac`, `get_org_perm_for_apikey*`,
`get_user_id(text,text)`, …) stay revoked for anonymous callers — see
`tests/security-oracle-rpc-hardening.test.ts`. That is separate from the published
CLI identity path (`get_user_id(text)` with a valid API key must keep working).

## Essential Development Commands

### Building and Development

- `bun serve:dev` - Start local development server with local environment
- `bun serve` - Start development server with default configuration
- `bun build` - Build production version of the web app
- `bun mobile` - Build for mobile and copy to Capacitor platforms
- `bun dev-build` - Build with development branch configuration
- `bun run cli:build` - Build the CLI workspace in `cli/`
- `bun run cli:test` - Run the CLI workspace test suite (the setup steps
  `test:helper-dce` and `test:version-detection:setup` run first, then the rest
  of `cli` `test:suite` runs in parallel; `bun run --cwd cli test:serial` runs
  everything one by one)
- `bun run cli:check` - Lint, typecheck, build, and test the CLI workspace

### Testing

#### Backend tests (local Cloudflare Workers)

Capgo has no Supabase Edge Functions anymore: the API, plugin and files
endpoints run only as Cloudflare Workers, locally under wrangler exactly like
prod. Integration tests need `bun run supabase:start` (database, auth,
storage) **and** `bun run backend:workers` (or `bun backend`, which starts
both).

- `bun test:all` - Run all backend tests
- `bun test:unit` - Run unit tests only (`tests/*.unit.test.ts`, no Supabase or
  Docker required)
- `bun test:db` - Run the DB-only test subset listed in
  `tests/tinbase-db-tests.txt` against a throwaway Tinbase instance (no Docker;
  boots in ~5s). Add a test file to that list only if it uses just the test
  data client (`createClient` from `tests/sql-data-client.ts`, which finds
  Tinbase's private Postgres socket) and auth — no Cloudflare workers or
  `executeSQL`/`getPostgresClient`
- `bun test:backend:integration` - Run backend tests excluding unit and CLI
  tests (requires running Supabase and Workers; CLI integration tests run via
  `bun test:cli`)
- `bun test:backend` - Run backend tests excluding CLI tests
- `bun test:cli` - Run CLI-specific tests (workspace CLI plus
  `tests/cli-compat.test.ts`, which pins `@capgo/cli` to `MIN_CLI_VERSION`)
- `bun test:local` - Legacy alias for the default monorepo backend test run
- `bun test:front` - Run Playwright frontend tests (CI shards spec files by
  measured duration from `playwright/spec-durations.json`; add slow new specs there)
- `bun test:all:local` - Legacy alias for `bun test:all`
- `bun test:cli:local` - Legacy alias for `bun test:cli`

#### Cloudflare Workers test configs (what CI runs)

- `bun test:cloudflare:all` - Run all tests with the CI worker config
- `bun test:cloudflare:backend` - Run backend tests with the CI worker config
  (`vitest.config.cloudflare.ts`, which leaves out the plugin suites and the
  files in `tests/backend-isolated-tests.txt`; CI runs those in their own jobs)
- `bun test:cloudflare:plugin` - Plugin suites, serially
- `bun test:cloudflare:updates` - Run update tests against Cloudflare Workers
- `./scripts/start-cloudflare-workers.sh` (`bun run backend:workers`) - Start
  the local API (8787), plugin (8788) and files (8789) workers, plus an
  S3-compatible front (8790, `scripts/local-s3-r2.ts`) for the files worker's
  R2 bucket: the workers' `S3_*` settings point at it, so presigned uploads,
  size lookups and the `ATTACHMENT_BUCKET` binding share one bucket like prod.
  Tests read stored objects through `tests/local-s3.ts`. It also runs
  `scripts/local-queue-dispatcher.ts` (skip it with
  `LOCAL_QUEUE_DISPATCHER=false`), which starts the local `QueueDispatcher`:
  without it nothing drains the queue wakeup outbox. Old Supabase-style paths
  (`/functions/v1/<name>/...`) on the API port are mapped to the right worker
  by `scripts/local-cloudflare-router.ts`, the same mapping prod applies on
  `sb.capgo.app` (`supabase/functions/_backend/utils/functions_v1_compat.ts`)

Note: Prefer Tinbase (`bun test:db` / `tests/tinbase-db-tests.txt`) for
data/auth-only coverage so Docker/Cloudflare shards stay small and can
run at high concurrency. CI caps every test job at 5 minutes and shards
backend/Cloudflare/Playwright aggressively instead of lowering concurrency.

See [CLOUDFLARE_TESTING.md](CLOUDFLARE_TESTING.md) for detailed information on
testing against Cloudflare Workers.

#### NEVER rely on PostgREST from tests

**Tests must NEVER call PostgREST** (`/rest/v1`, or a supabase-js client's
`from()` / `rpc()` sent to the Supabase API). The app no longer uses PostgREST,
and the test suite has to keep running once it is gone.

- Table and RPC access: `createClient` from `tests/sql-data-client.ts` (also
  what `getSupabaseClient()` returns). Same signature and builder API as
  supabase-js, but `from()` / `rpc()` run as SQL in one transaction with the
  role, JWT claims, `request.headers` (`capgkey`) and `request.method`
  PostgREST would have set, so RLS and triggers behave the same. `auth`
  (GoTrue), `storage` and `functions` call the local stack over plain fetch
  (`tests/local-stack-http.ts`), with supabase-js' request and result shapes.
- Tests that assert raw HTTP status and JSON body: `sqlRestRequest` from
  `tests/sql-rest-request.ts`.
- Raw SQL: `executeSQL` / `getPostgresClient` from `tests/test-utils.ts`.
- The Supabase JS SDK is no longer a dependency anywhere in the repo; take
  `TestClient` from `tests/sql-data-client.ts` for types. Never build a
  `/rest/v1` URL. `tests/no-postgrest-in-tests.unit.test.ts` and
  `tests/no-supabase-js.unit.test.ts` fail if you do, and
  `getEndpointUrl('/rest/...')` throws.
- Only exception: `tests/cli-compat.test.ts` runs the pinned published CLI
  (`MIN_CLI_VERSION`), which calls PostgREST itself. That is the product
  behaviour under test, not test plumbing.

### Code Quality

- `bun lint` - Lint Vue, TypeScript, and JavaScript files in `src`: oxlint
  (`.oxlintrc.frontend.json`, the @antfu/eslint-config rule set plus
  `oxlint-plugin-vize` for templates), then ESLint on `.vue` files only for the
  template rules oxlint cannot cover yet (allowlist in `eslint.config.js`)
- `bun lint:fix` - Auto-fix linting issues
- `bun lint:backend` - Lint Supabase backend files
- `bun typecheck` - Type-check the CLI and backend with TypeScript 7 `tsc`, and the frontend with vue-tsc
- `bun types` - Generate TypeScript types from Supabase

### Database and Backend

- `bun run supabase:start` - Start local Supabase instance (worktree-isolated)
- `bun run supabase:cleanup` - Stop local Supabase and delete this worktree's Supabase volumes
- `bun run supabase:db:reset` - Reset and seed local database
- `bun backend` - Start the local backend: Supabase (`supabase:start`) and the
  Cloudflare Workers under wrangler, with queue wakeups going through the local
  `QueueDispatcher` like prod (Ctrl+C stops all of it). There is no
  `functions serve` anymore (`edge_runtime` is disabled in
  `supabase/config.toml`)
- `bun reset` - Reset Supabase database

### Local Postgres without the Supabase stack

For work that only needs the database (SQL tests, checking that a migration applies), use one Docker container instead of `supabase start`. No Supabase CLI involved.

- `bun run db:up` - Start this worktree's Postgres (`supabase/local-db.compose.yml`, the same `supabase/postgres` image `supabase start` uses)
- `bun run db:provision` - Run `supabase/bootstrap.sql`, apply pending migrations (recorded in `supabase_migrations.schema_migrations`), and run `seed.sql` on a fresh database. Safe to re-run.
- `bun run db:test` - Run the pgTAP tests in `supabase/tests` against it (after `db:provision`). CI runs this next to `supabase test db`.
- `bun run test:db:sql` - Run the vitest files listed in `tests/local-db-sql-tests.txt` against it (after `db:provision`), with no Supabase API: any HTTP call fails. CI runs them here and excludes them from the Supabase shards. Add a file to that list only if it passes this way with no skipped tests.
- `bun run db:url` - Print the connection URL
- `bun run db:down` - Stop it and delete its data (`db:down && db:up && db:provision` gives a fresh database)

It is a separate database from `supabase start`'s, with no GoTrue, Storage, PostgREST or workers, so the app and the other vitest integration suites still need `bun run supabase:start`. `supabase/bootstrap.sql` adds only the `auth`/`storage` objects GoTrue and storage-api would create; if a new migration or seed needs another one, add it there.

## Architecture Overview

### Frontend Architecture

- **Framework**: Vue 3 with Composition API and `<script setup>` syntax
- **Build Tool**: Vite with custom Rolldown integration
- **Routing**: File-based routing with unplugin-vue-router
- **State Management**: Pinia stores
- **Styling**: TailwindCSS with DaisyUI components
- **Mobile**: Capacitor for native mobile functionality

### Backend Architecture

- **Database**: PostgreSQL via Supabase (database, auth, storage only)
- **API**: Cloudflare Workers only (`cloudflare_workers/api`, `plugin`,
  `files`), in prod, preprod, alpha, self-host, local dev and CI. Queue
  consumers, triggers and CRON handlers run in the API worker; the database
  wakes them through `public.http_dispatch_outbox` and the `QueueDispatcher`.
- **No Supabase Edge Functions**: never add an entrypoint under
  `supabase/functions/<name>/` or a `supabase functions deploy` step. Legacy
  callers of `<supabase url>/functions/v1/...` are proxied to the workers (prod:
  the `legacy_cli_manifest_warning` snippet on `sb.capgo.app`; local: the
  router). See `docs/migrate-from-supabase-edge-functions.md`.

### Key Backend Components

- **`supabase/functions/_backend/`** - Core backend logic
  - `plugins/` - Public plugin endpoints (updates, stats, channel_self)
  - `private/` - Internal API endpoints (auth required)
  - `public/` - Public API endpoints (app, bundle, device management)
  - `triggers/` - Database triggers and CRON functions
  - `utils/` - Shared utilities and database schemas

### Plugin endpoint security triage (HARD RULE)

`/channel_self`, `/updates`, and `/stats` are public plugin endpoints in `plugins/`. They take no API key, JWT, or device secret — the client asserts `device_id`. That is the product.

- Unauthenticated SET on `/channel_self` (POST/DELETE persist, client-controlled `plugin_version`, `device_id` spoof) is **intended behavior**. It is **NOT** a security issue.
- Do **not** open a security-fix PR or keep a GHSA open for "missing auth on channel_self set". Closed in PR #3222. GET `/channel_self` enumeration is also documented as intended.
- Dashboard/API forced overrides on private channels remain a separate, authenticated path. Do **not** "fix" the public plugin set path.

## MUST NOT — security advisories and public PRs

- Do **not** put GHSA ids in public PR titles, bodies, branch names, commit messages, issues, or changelogs.
- Do **not** quote unpublished advisory bodies or PoCs into public docs, Issues, or PRs.
- Embargoed security detail stays need-to-know until Charly/Martin approve disclosure.
- Private Cap-go/crew-memory may reference GHSA ids when already in play.

## Agent security regressions

Before changing authz, OTA/channel/bundle, CLI zip paths, webhooks, or SECURITY DEFINER SQL, read and follow:

`docs/agent-security-regressions.md`

Known non-vulns (also in org SECURITY.md / https://capgo.app/security/):

- Unauthenticated `channel_self` SET and designed no-API-key `/updates` / `/stats` are intentional (see Plugin endpoint security triage HARD RULE above).
- Uploader encryption mislabel on `external_url` bundles is not a Capgo vulnerability.

### Production Scale Guardrails

Capgo production data is large enough that "small queue" designs are
incorrect by default. Before changing queue, storage, manifest, cron, or
backfill code, design for this scale:

- `manifest` has millions of rows, and operational scripts can need to scan or
  repair millions of records.
- Plugin endpoints serve roughly 2M to 50M device requests per day. Anything
  used by `/updates`, `/stats`, `/channel_self`, or other plugin traffic must be
  designed as a hot path first.
- Plugin endpoints must never use the primary Supabase/Postgres database in the
  request path. Design plugin-facing systems around replicated data, edge
  caches, durable queues, or precomputed state that can survive this traffic
  level without primary database fan-out.
- The web console has a much smaller frontend audience, usually around 500 to
  1k end users, so raw UI request scale is less often the bottleneck. Do not
  apply console-scale assumptions to plugins, bundle processing, storage, or
  automation systems.
- A normal app bundle can contain thousands of files; 5k files in one bundle is
  expected, not an edge case.
- Bundles and automation paths must be solid at backend scale. Audit logs and
  manifest-related datasets can each be multiple GB, so scripts, jobs, and
  queries must be bounded and resumable.
- R2 storage is at TB scale. Do not download objects locally for copy, repair,
  size, or migration jobs when the provider supports server-side operations.
- Manifest size work must handle large batches. A design that only processes
  `100` files every `10` seconds is not acceptable for manifest-size backfills,
  per-bundle processing, or upload finalization.
- Queue consumers must be sized from measured throughput: batch size,
  concurrency, visibility timeout, retry count, provider/API limits, and caller
  timeout must all fit the same worst-case calculation.
- **HARD RULE — max 5 retries for every queue:** `MAX_QUEUE_READS = 5` in
  `supabase/functions/_backend/triggers/queue_consumer.ts` is the global ceiling
  for pgmq `read_ct`. Never raise it. Never add a per-queue exception (including
  `on_version_update`, webhook queues, or cron queues). Application-level
  retries (e.g. `webhook_deliveries.max_attempts` / `WEBHOOK_MAX_ATTEMPTS`) must
  also stay at **5 or less**. If work needs more passes (large deleted
  manifests, delayed webhook delivery, etc.), commit progress and re-enqueue via
  a sweeper/cron (`sweep_deleted_version_manifests`, delayed `pgmq.send`, etc.) —
  do not burn queue reads as a fake progress budget. `/queue_health` treats
  `read_ct > 5` as unhealthy (`stuck_high_read_ct`); `cleanup_queue_messages`
  deletes those poison rows.
- **Queue wakeups (Durable Object, no pg_net):** pgmq stays the queue
  everywhere. `process_function_queue`, `wake_updates_cache_purge` and the
  other wakers call `public.http_dispatch_post`, which writes to the unlogged
  `public.http_dispatch_outbox`. The `QueueDispatcher` Durable Object
  (`cloudflare_workers/api/queue_dispatcher.ts`) claims it every second via
  `POST /triggers/http_dispatch/claim` and sends the calls, so every install
  (prod, self-host, local, CI) needs the API worker. pg_net was dropped in
  `20261125134644_drop_pg_net` and restored (unused by default, as a rollback
  path) in `20261130151526_restore_pg_net`. Locally and in
  CI, `scripts/start-cloudflare-workers.sh` starts the dispatcher. Every
  install routes `'*'` to the outbox by default
  (`20261201025633_route_queue_wakeups_to_api_worker`). Wakeup URLs keep the
  old `get_db_url() || '/functions/v1/triggers/...'` shape; the dispatcher
  rewrites any `/functions/v1/` path to its own `API_SELF` binding
  (`/triggers/...`), whatever host `db_url` names, so the API secret never
  leaves the worker. Other URLs are only sent to origins in `SUPABASE_URL` /
  `HTTP_DISPATCH_ALLOWED_ORIGINS`. The queue consumer, running in the API
  worker, calls the per-message handlers through `API_SELF` too.
- Do not assume a `202` HTTP response means queue work finished. If the handler
  uses background work, prove the work can finish inside the runtime limits and
  that successful queue messages are deleted before visibility timeout expires.
- For high-volume internal queue dispatch, avoid routing through unstable or
  low-timeout paths. Use the production Cloudflare path when that is the runtime
  intended to handle the traffic, and make the outbox `timeout_ms` match the
  real batch duration.
- For data repair scripts, use indexed pagination over the owning table's key
  path, keep DB writes batched, make work resumable, and write failed records to
  a report file for later inspection.
- **HARD RULE — never bypass the Hyperdrive query cache to fix stale reads:**
  Hyperdrive caches reads (default `max_age` 60s) and that cache is what keeps
  the database alive. Never make a request-path read uncacheable (an unused
  `now()` CTE, a volatile function call, a unique comment or parameter, moving
  it into a transaction, etc.) because a value can be up to 60s old. Make the
  write path tolerate the stale read instead: let the write fail safely and
  return the real row from the write itself. For example, an insert that may
  race with an existing row uses `INSERT ... ON CONFLICT DO NOTHING` in a
  data-modifying statement (writes are never cached) that returns either the
  inserted row or the existing one. Only edge cache refills, which would
  otherwise store a stale row for the whole edge TTL, may skip the cache
  (`plugin_runtime/utils/hyperdriveFreshRead.ts`); do not extend that helper to
  other paths.
- GUESS IS NOT AN OPTION for production scale failures. Find the exact
  production evidence in database state, queue/archive tables, provider logs, or
  HTTP/runtime logs. If the current logs cannot identify the cause, first add
  logging that will identify it in the next occurrence.

### Queue Retry Budget (HARD RULE)

**Retries must never exceed 5 for any queue or queue-backed delivery path.**

| Layer | Cap | Source of truth |
| --- | --- | --- |
| pgmq consumer `read_ct` | **5** | `MAX_QUEUE_READS` in `queue_consumer.ts` |
| Discord / skip-archive budget | **5** | `getQueueMaxReads()` → always `MAX_QUEUE_READS` |
| `/queue_health` stuck threshold | **5** | `STUCK_READ_CT_THRESHOLD` |
| `cleanup_queue_messages` poison delete | **`read_ct > 5`** | SQL cleanup cron |
| Webhook delivery attempts | **5** | `WEBHOOK_MAX_ATTEMPTS` + `webhook_deliveries.max_attempts` default |

Do **not**:
- Add `VERSION_QUEUE_MAX_READS` (or any other per-queue) above 5
- Lengthen webhook retry ladders past a few hours / past 5 attempts
- Treat incomplete multi-pass work as “just raise retries”

Do:
- Size `cron_tasks.batch_size` / intervals so visible backlog drains
- Re-enqueue unfinished work via sweepers (e.g. deleted-manifest cleanup)
- Keep `/queue_health` green: no visible `read_ct=0` stale msgs, no `read_ct > 5`

### AI Workflow Notes

- **Hono v4 HEAD routing:** do not add HEAD routes with `app.on`. Hono v4 removed `app.head()` because `GET` handlers implicitly serve `HEAD`; keep shared GET/HEAD logic in the `app.get(...)` handler and branch on `c.req.raw.method` only when the behavior must differ.

- For understanding the **current DB schema**, prefer
  `supabase/schemas/prod.sql` (schema dump) instead of scanning all migrations.
- For **schema changes**, always edit or add files under
  `supabase/migrations/` and treat `supabase/schemas/prod.sql` as read-only
  reference.
  - Migration files must be created via CLI only.
  - Never create migration files manually.
  - Always use `bunx supabase migration new <feature_slug>`.
  - Manual creation of migration files is not allowed.
- **Backend DB access style:** prefer `getPgClient()` / `getDrizzleClient()` for
  multi-step SQL, transactions, joins, schema-backed writes, or code that
  benefits from explicit pool lifecycle handling. Do **not** force every simple
  one-statement internal helper write into Drizzle just for consistency.
- The backend has no service-role supabase-js client: GoTrue admin calls go
  through `gotrueAdmin()` (`utils/gotrue_admin.ts`) and Supabase Storage through
  plain `fetch` helpers in `utils/bundle_storage.ts`. Don't add one back.

### AI model freshness (HARD RULE)

Applies to every AI feature in this repo (backend, workers, CLI, scripts, CI) and
to repos it calls (for example the builder's AI log analysis).

- Never ship or keep a model whose release is more than **5 months** old.
- Treat a model more than **3 months** old as already old: when you touch an AI
  feature, move it to the newest good model.
- Check the age and planned deprecation against the provider's **live catalog**,
  never from memory. For Workers AI:
  - `GET https://api.cloudflare.com/client/v4/accounts/<account>/ai/models/search?task=Text%20Generation&per_page=200`
    (use `created_at` and `properties.planned_deprecation_date`).
  - `GET https://api.cloudflare.com/client/v4/accounts/<account>/ai/models/schema?model=<id>`
    for the inputs the model supports (`reasoning_effort`, `chat_template_kwargs`,
    `response_format`, ...).
- Never pick a model that has a planned deprecation date.
- Reasoning models used for short structured output must turn thinking off
  (`chat_template_kwargs: { enable_thinking: false }` or `reasoning_effort: 'none'`,
  whichever the model schema supports), or they burn the token budget and return
  empty content. Confirm with one real call that thinking is actually off: some
  models ignore the flag (GLM-5.3 still reasoned with `enable_thinking: false`).
- Keep the model overridable by env var (for example `BUMP_LEVEL_MODEL`,
  `TRANSLATION_MODEL`), and note the catalog `created_at` next to the default.

### HTTP Response Conventions

All API endpoints must follow these response patterns:

- **Success with data:** `return c.json(data)` or `return c.json(data, 200)`
- **Success without data:** `return c.json(BRES)` where `BRES = { status: 'ok' }` (import
  from `utils/hono.ts`)
- **Errors:** Use `return simpleError()` or `return quickError(status, ...)` (import from
  `utils/hono.ts`)

Do NOT use `c.body(null, 204)` for success responses. Always return JSON for consistency.

### Cache System (On-Prem + Plan Upgrade)

Capgo relies on two layered caches for plugin endpoints (`/updates`, `/stats`, `/channel_self`) and they depend on specific response codes/body shapes. Do **not** change these without updating the Cloudflare snippet + app status logic.

- **Edge on-prem cache (Cloudflare Snippet)**: `cloudflare_workers/snippet/index.js` caches responses when it detects:
  - `429` + `{ error: 'on_premise_app' }` (from `/updates` or `/channel_self`), or
  - `{ isOnprem: true }` (from `/stats`).
    The snippet stores cached responses using the worker's `Cache-Control` TTL and serves them before routing.
- **Edge plan-upgrade cache (Cloudflare Snippet)**: same file caches responses when it detects:
  - `429` + `{ error: 'need_plan_upgrade' }`.
- **App status cache (Worker runtime)**: `supabase/functions/_backend/utils/appStatus.ts` stores `onprem` / `cancelled` / `cloud` for 60s using the Cache API to short-circuit DB lookups.

**Implication:** Keep the `429` + error payloads for on-prem and plan-upgrade responses; otherwise the edge caches and status cache effectiveness are broken.

### Files read cache (deleted bundle gate)

`isAttachmentVersionDeleted` in `file_read_cache.ts` is the durable gate for deleted bundle
`.zip` reads on `/files/read`. It must **fail open** on Postgres/Hyperdrive lookup errors
(treat as not deleted) so transient DB blips do not 404 live bundles that still exist in R2
or edge cache. Still return deleted when the DB row is deleted or a deleted marker is set.

### Delta file reads at the edge (Cloudflare Snippet)

The `plugin_load_balancer` snippet answers `GET`/`HEAD` reads of plain delta
keys (`files/snippet_file_cache.ts`) on the regional plugin hosts and
`api.capgo.app` from its own Cache API entries, without invoking the files
worker; everything else (zips, Range, receipts, serving grants, enforcing
serving-region builds) reaches the worker unchanged. Answers must stay byte
and header identical to the worker's: change `getHandler` response headers and
the snippet together. Code that deletes delta objects from R2 must purge their
tags (`utils/snippet_file_purge.ts`). Kill switch `FILE_READS_ENABLED`;
details in `scripts/snippet/CLOUDFLARE_SNIPPET_README.md`.

### File download bandwidth (zone analytics)

Bandwidth is display only (unlimited). On the hosted deployment
(`FILES_BANDWIDTH_ZONE_TAGS` set on the prod workers) nothing counts it per
request: the hourly `cron_bandwidth_zone` trigger reads each app's daily bytes
from the zones' HTTP analytics and writes `daily_bandwidth`. Never add
per-request bandwidth work on the files or plugin path. Self-hosted keeps
`createStatsBandwidth` + `cron_stat_app`. Token, backfill and accuracy:
[docs/files-bandwidth.md](docs/files-bandwidth.md).

### Key Frontend Directories

- **`src/components/`** - Reusable Vue components
- **`src/pages/`** - File-based route pages
- **`src/services/`** - API clients and external service integrations
- **`src/stores/`** - Pinia state management stores
- **`src/layouts/`** - Page layout components

## Development Environment

### Required Tools

- **Bun** - Package manager and JavaScript runtime
- **Docker** - Required for Supabase local development
- **Supabase CLI** - Database and functions management

### Command phrasing

1. Front-facing instructions (docs, onboarding, tooltips, demos, and customer-facing help):
   - Use `npx` for runnable command examples and keep `npx` in those public snippets.
   - Do not mention internal execution tooling preferences in this customer-facing context.

2. Internal tooling and internal documentation:
   - Prefer Bun tooling (`bun`/`bunx`) for repository maintenance, scripts, and internal workflows.

3. Capgo CLI references:
   - When explicitly discussing the Capgo CLI command itself, always use `@latest`.
   - Use the public shape like `npx @capgo/cli@latest ...` for customer-facing command examples.
   - Use internal execution equivalents (for example, `bunx @capgo/cli@latest ...`) only in internal tooling context.
   - CLI command names must be lowercase and should use kebab-case for multiple words. Do not add camelCase, PascalCase, or other cased command names.

### Email Templates

- `supabase/templates/invite_new_user_to_org.html` and `supabase/templates/invite_existing_user_to_org.html` are Bento templates.
- All files under `supabase/templates/bento/` are also Bento templates, including `deploy_report_24h.html` (Bento template 85726).
- Other files in `supabase/templates/` are Supabase auth or notification templates.
- Supabase templates use Supabase template syntax.
- Bento templates use Bento template syntax.
- Updating templates in the repository does not upload them anywhere automatically.
- Supabase email templates must be uploaded manually to Supabase.
- Bento email templates must be uploaded manually to Bento.

### Environment Setup

1. Install dependencies: `bun install`
2. Start Supabase: `bun run supabase:start`
3. Reset database with seed data: `bun run supabase:db:reset`
4. Start frontend: `bun serve:dev`

### Test Accounts (Local Development)

- Demo User: `test@capgo.app` / `testtest`
- Admin User: `admin@capgo.app` / `adminadmin`

## Testing Strategy

### Backend Tests

- Located in `tests/` directory
- Use Vitest test runner with custom configuration
- Require running Supabase instance
- Tests modify local database state
- Capgo CLI tests resolve the local `cli/` workspace by default in this monorepo

### Test Categories

- API endpoint tests (CRUD operations)
- CLI functionality tests
- Database trigger tests
- Integration tests with external services

### CRITICAL: Test Isolation for Parallel Execution

**ALL TEST FILES RUN IN PARALLEL.** Tests within the same file run sequentially (unless explicitly configured otherwise), but different test files execute simultaneously. You MUST design tests accordingly.

**Maximize parallelism:** Use `it.concurrent()` instead of `it()` when possible, to run tests in parallel within the same file. More parallel tests = faster CI/CD.

When creating tests that interact with shared resources (users, apps, orgs, devices, channels, bundles, etc.), follow these rules:

**You CAN reuse existing seed data IF:**

- You only READ the data, not modify it
- You create your OWN child resources under it (e.g., reuse a user but create your own app/org for that user)
- The parent resource is not modified by your test or other tests

**You MUST create dedicated seed data IF:**

- Your test MODIFIES the resource (update, delete, change settings)
- Other tests also modify that same resource
- The resource state matters for your test assertions

**Guidelines:**

1. **Create dedicated seed data when needed** - Add new test-specific entries in `supabase/seed.sql` with unique identifiers
2. **Use unique naming conventions** - Prefix test data with the test file name or feature being tested (e.g., `test_my_feature_user@capgo.app`, `com.test.myfeature.app`)
3. **Clean up is NOT enough** - Even with cleanup, parallel test files might try to use the data simultaneously

**Examples of what breaks parallel test files:**

- Modifying the default `test@capgo.app` user's settings
- Deleting or updating the default app `com.demo.app`
- Changing org settings on the shared test org
- Using hardcoded IDs that other test files also modify

**Examples of safe reuse:**

- Using `test@capgo.app` to create a NEW app specific to your test (user is not modified)
- Reading from shared orgs without modifying them
- Creating new channels/bundles under your own dedicated app

**When you need isolation, create dedicated seed data:**

```sql
-- In seed.sql, add dedicated test data for your test file:
INSERT INTO auth.users (id, email, ...) VALUES
  ('unique-uuid-for-my-test', 'my_feature_test@capgo.app', ...);
INSERT INTO public.apps (app_id, owner_org, ...) VALUES
  ('com.test.myfeature.app', 'my-test-org-id', ...);
```

Then in your test file, use ONLY these dedicated resources for modifications.

**If your test breaks other tests in CI/CD, it is YOUR responsibility to fix it by creating isolated seed data.**

## Code Style and Conventions

### ESLint Configuration

- Uses `@antfu/eslint-config` with custom rules
- Single quotes, no semicolons
- Vue 3 Composition API preferred
- Ignores: dist, scripts, public, supabase generated files

### TypeScript

- Strict mode enabled
- Path aliases: `~/` maps to `src/`
- Auto-generated types for Vue components and routes
- Supabase types auto-generated via CLI
- TypeScript 7 layout (official dual install): `@typescript/native` is
  `npm:typescript@7.x` and provides `tsc`; `typescript` is aliased to
  `@typescript/typescript6` so tools that need the classic JS API (vue-tsc,
  typescript-eslint, eslint-plugin-perfectionist) keep working. Do not point
  `typescript` at 7.x until those tools support it. `bunfig.toml` uses the
  hoisted linker so undeclared `typescript` imports resolve to the 6 API.
- `cli` keeps a real `typescript@6` runtime dependency: the published CLI uses
  its compiler API to load users' `capacitor.config.ts`.

### Comments

- All code comments must be in English, regardless of the chat language.

### Translations

- Never pass inline fallback text as the second argument to translation calls such as `t('key', 'English text')`.
- Always use translation keys only, for example `t('key')`.
- When text is missing, add or update the key in `messages/en.json` instead of putting English fallback text in code.

### Commit Messages

- Follow Conventional Commits v1.0.0 (<https://www.conventionalcommits.org/en/v1.0.0/>).
- Use a clear type and scope when helpful (e.g., `docs: ...`, `feat(api): ...`, `fix(frontend): ...`).

## Supabase Best Practices

- Always cover database changes with Postgres-level tests and complement them
  with end-to-end tests for affected user flows.
- Use the Supabase CLI for every migration and operational task whenever
  possible; avoid manual changes through the dashboard or direct SQL.
- When a feature requires schema changes, create a single migration file with
  the Supabase CLI (`bunx supabase migration new <feature_slug>`) and keep editing
  that file until the feature ships; never edit previously committed migrations.
- If a migration file is newly created and not yet committed, it may be modified.
- Keep amending the same migration file while the pull request is still open.
- Never create a second migration file for the same schema change set. If not yet merged, do not split work into multiple migration files for one change.
- Use CLI for migrations. Never manually create migration files.
- Updating `supabase/seed.sql` to back new or evolved tests is expected; keep
  fixtures focused on current behavior while leaving committed migrations
  unchanged.
- A migration that introduces a new table may include seed inserts for that
  table, but treat that seeding as part of the current feature and do not modify
  previously committed migrations.
- Investigate failing Supabase tests by reviewing the Docker container logs and
  any other relevant service logs before retrying.
- Before validating any backend or frontend task, run the project lint/format
  command to ensure consistent formatting.
- Leave `CHANGELOG.md` entries and the `version` field in `package.json` to the
  release automation; CI/CD updates them during tagged releases.
- Do not create new cron jobs it's bad pattern instead update
  process_all_cron_tasks function in a new migration file to add your job if
  needed.
- For runtime feature flags and security-related toggles, use runtime config from
  `private.settings` (postgres-only table, replaced Supabase Vault) and avoid
  mutable singleton tables in application code.
- Do not store environment-driven behavior in singleton tables.
- Use `private.settings` configuration values as the source of truth and runtime
  environment values only for deployment-time overrides. Read them only through
  `SECURITY DEFINER` functions; never grant the table or the `private` schema to
  `anon`, `authenticated` or `service_role`.
- Never use the Supabase admin SDK (with service key) for user-facing APIs.
  Always use the client SDK with user authentication so RLS policies are
  enforced. The admin SDK should only be used when accessing data that is not
  user-accessible or for internal operations (triggers, CRON jobs, etc.). When
  admin access is unavoidable for a user-facing endpoint, sanitize all user
  inputs carefully—the SDK is susceptible to PostgREST query injection (not SQL
  injection, but filter/modifier injection via crafted parameters).
- Prefer claim-based auth lookups for performance: use
  `supabase.auth.getClaims()` (frontend) or auth context from middleware
  (backend) instead of `getUser()` unless you explicitly need the full user
  record from the Auth API.

### PostgreSQL Extension Policy

- Avoid introducing new PostgreSQL extensions if an existing feature or SQL
  approach can solve the same requirement.
- If an extension is truly unavoidable, add it only with explicit user
  consent and never by default.
- If there is no practical alternative, add a migration with a clear fallback plan.
- Never enable a new PostgreSQL extension without explicit user consent before
  applying it.

### PostgreSQL Function Security

**ALWAYS set an empty search path in every PostgreSQL function.**

Every function must set `search_path = ''` and use fully qualified names for all references:

```sql
-- CORRECT: Empty search_path with fully qualified names
CREATE OR REPLACE FUNCTION "public"."my_function"()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    SELECT * FROM "public"."my_table";
    -- All table/type references must be fully qualified
END;
$$;

-- WRONG: Missing search_path - vulnerable to attacks
CREATE OR REPLACE FUNCTION public.my_function()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
    SELECT * FROM my_table;
END;
$$;
```

### PostgreSQL Function Scalability Gate (CRITICAL)

Every PostgreSQL function call added to a policy, view, trigger, RPC,
PostgREST-exposed query path, or hot backend endpoint must be proven to scale
before it ships. Treat this as mandatory for RLS helpers such as
`rbac_check_permission_request`, `rbac_check_permission`, and any new wrapper
around them.

Before adding or changing a function call, document the execution model:

- Where the function runs: RLS `USING` / `WITH CHECK`, SQL view, trigger, RPC,
  backend query, or plugin endpoint.
- How often it can run: once per statement, once per request, once per row, or
  once per candidate row from another table.
- Which roles can reach it: `anon`, `authenticated`, `service_role`, API key, or
  public PostgREST traffic.
- The production cardinality of every table it touches, using
  `supabase/schemas/prod.sql`, production estimates, or staging data with
  production-like row counts.
- The exact indexes expected to bound each lookup.

RLS function calls are dangerous by default:

- Assume every function inside an RLS policy can run per row unless
  `EXPLAIN (ANALYZE, BUFFERS)` proves otherwise.
- Never fix an unbounded table scan by adding an "allowed ids" helper that scans
  another large table. Allowed-list helpers are only acceptable when they start
  from caller-scoped, indexed identity data and stay bounded before touching the
  protected resource.
- Never create a helper that scans a broad production table and calls RBAC
  checks, API-key checks, logging, or other SQL functions once per scanned row.
- If a table has `app_id`, prefer a policy shape that constrains by that
  row's indexed `app_id`/`owner_org` values. Do not precompute visibility by
  scanning all apps, all versions, all channels, or all org resources.

Before opening a PR with a PostgreSQL function or RLS policy change, run and
paste the relevant `EXPLAIN (ANALYZE, BUFFERS)` summary in the PR notes for the
worst cases:

- Public `anon` request with no auth and no API key.
- Invalid API key.
- Valid API key with broad access.
- Authenticated user with many orgs/apps.
- Unfiltered PostgREST query with `limit=1`.
- Filtered control query on the normal indexed filter path.
- At least 8 parallel unfiltered requests plus an unrelated lightweight query
  such as `/orgs?select=id&limit=1`.

The plan must show bounded index lookups, stable latency, and no sequential scan
over large production tables. Nested loops are acceptable only when the outer
side is already bounded and the inner side uses indexes. If production-scale
testing is not possible, choose the conservative safer design: deny or restrict
the path, require an indexed filter, split the endpoint, or ask for review
before shipping. Do not guess.

### PostgreSQL Function Permissioning (Least Privilege)

For RPCs and helper functions, apply minimum privileges explicitly:

- Start from deny-by-default and grant only required roles.
- Set `OWNER` explicitly for each new function.
- Use `REVOKE ALL ... FROM PUBLIC` to prevent public access drift from default ACLs.
- If `uuid`-based checks exist, do not grant `anon` or `authenticated` unless there is a strict user-facing requirement.
- Prefer granting only `service_role` for `uuid` overloads and keep user-context variants (`()`) on authenticated access only where needed.

### PostgreSQL RPC Data Exposure

Prevent RPCs from becoming an oracle system.

- Do not expose RPCs that let unauthorized users infer whether sensitive data exists, matches, or belongs to another user or org.
- Default to denying access unless the caller already has the rights required to read the underlying data through the normal permission model.
- If an RPC returns data, metadata, booleans, counts, or different error shapes, treat all of those as potential data leaks and gate them the same way.
- Never use a publicly callable RPC to answer sensitive existence checks, membership checks, entitlement checks, or status checks for records the caller cannot already access.
- Only allow broader access when the information is genuinely non-critical and the UX benefit is material.
- In that exceptional case, add an English code comment directly next to the function, endpoint, or policy explaining why the exposure is acceptable, what is intentionally revealed, and why restricting it would significantly harm UX.

### SQL FUNCTION SECURITY (UPPERCASE RULES)

WHEN ADDING AN ADMIN/PLATFORM-RBAC CHECK FUNCTION:

- DEFINE ONE SERVICE-ROLE-ONLY `uuid` OVERLOAD FOR INTERNAL LOOKUPS.
- DEFINE ONE USER-CONTEXT `()` OVERLOAD FOR CLIENT USAGE.
- APPLY `REVOKE ALL ... FROM PUBLIC` TO EVERY OVERLOAD.
- GRANT `service_role` TO `uuid` ONLY; GRANT `authenticated` ONLY TO `()` IF NEEDED.
- KEEP `SET search_path = ''` AND `SECURITY DEFINER` EXPLICIT.
- COMMENT THE BEHAVIOR (E.G., LEGACY VS PLATFORM SECRET CHECK) TO PREVENT REGRSSION.

```sql
ALTER FUNCTION public.is_platform_admin(userid uuid) OWNER TO "postgres";
REVOKE ALL ON FUNCTION public.is_platform_admin(userid uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_platform_admin(userid uuid) TO "service_role";
```

### Platform Admin Guardrails

Platform admin is **NOT** a general-purpose superuser capability.

- The only allowed platform-admin user action is spoofing/impersonating another
  user.
- Never build a platform-admin write path that can change org membership, RBAC
  bindings, roles, permissions, billing state, app ownership, or any other
  privilege-bearing state.
- Never use platform admin as a shortcut around normal auth/RLS for mutating
  APIs. If an action could cause privilege elevation, do not expose it behind
  platform admin.
- Platform admins are defined from the `admin_users` runtime setting in
  `private.settings` (writable by the `postgres` role only), not from
  application-writable database state.
- There must be no API, UI, or database path to grant/revoke platform admin
  dynamically. The only supported way to change platform admins is to publish a
  new runtime version with updated environment configuration.
- If a privileged operational action is needed beyond impersonation or reading
  admin stats, implement it as a strictly internal service-role-only path, not
  as a platform-admin feature.

### RLS Policy Optimization Rules

**Rule 1: One policy per table per operation.**

Never create duplicate policies for the same operation on a table. Multiple policies on the same operation create OR conditions that hurt query performance. Merge all conditions into a single policy:

```sql
-- WRONG: Multiple SELECT policies on the same table
CREATE POLICY "policy_1" ON public.my_table FOR SELECT USING (condition_1);
CREATE POLICY "policy_2" ON public.my_table FOR SELECT USING (condition_2);

-- CORRECT: Single merged policy
CREATE POLICY "Allow select on my_table" ON public.my_table
FOR SELECT USING (condition_1 OR condition_2);
```

**Rule 1.5: Never rely on implicit deny for table operations.**

If an operation is intentionally forbidden, add an explicit deny policy for that
operation instead of relying on the absence of a policy.

- Do not use "no INSERT policy means INSERT is blocked" as the final design.
- Do not use "no DELETE policy means DELETE is blocked" as the final design.
- The expected repository style is explicit allow or explicit deny for each
  operation you intentionally care about.
- This is especially important for security-sensitive tables and system-managed
  tables such as `manifest`.

When an operation must be impossible for user-facing roles, prefer an explicit
deny policy with a clear name, for example:

```sql
-- Example: system-managed table, users must never insert rows directly
CREATE POLICY "Deny insert on my_table"
ON public.my_table
AS RESTRICTIVE
FOR INSERT
TO authenticated
WITH CHECK (false);

-- Example: users must never delete rows directly
CREATE POLICY "Deny delete on my_table"
ON public.my_table
AS RESTRICTIVE
FOR DELETE
TO authenticated
USING (false);
```

If API key traffic must also be denied through user-context RLS, make that
intent explicit in the policy design and naming. Do not leave the operation
blocked only because no policy happened to exist.

**Rule 2: Call `auth.uid()` only once using a subquery.**

The `auth.uid()` function should never be called multiple times in a policy. Use a `SELECT *` subquery pattern to call it once and reference the result:

```sql
-- WRONG: Multiple auth.uid() calls - poor performance
CREATE POLICY "my_policy" ON public.my_table
FOR SELECT USING (
    user_id = auth.uid()
    OR owner_id = auth.uid()
    OR created_by = auth.uid()
);

-- CORRECT: Single auth.uid() call with subquery
CREATE POLICY "my_policy" ON public.my_table
FOR SELECT USING (
    (SELECT * FROM (SELECT auth.uid() AS uid) AS auth_check
     WHERE user_id = auth_check.uid
        OR owner_id = auth_check.uid
        OR created_by = auth_check.uid)
);

-- ALSO CORRECT: Using a CTE-style approach in the check
CREATE POLICY "my_policy" ON public.my_table
FOR SELECT USING (
    EXISTS (
        SELECT 1
        FROM (SELECT auth.uid() AS uid) AS auth_user
        WHERE my_table.user_id = auth_user.uid
           OR my_table.owner_id = auth_user.uid
    )
);
```

## Database RLS Policies

### RBAC Functions for RLS - CRITICAL RULES

**NEVER use deleted identity/min-right helpers in RLS policies.**

Authorization must use RBAC permission keys through the current helpers:

- `public.rbac_check_permission_request(permission_key, org_id, app_id, channel_id)`
- `public.rbac_check_permission(permission_key, org_id, app_id, channel_id)`
- `public.rbac_check_permission_direct(permission_key, user_id, org_id, app_id, channel_id, apikey)`

`org_users` is metadata only and must not grant rights. API keys must authorize
through `role_bindings` with `principal_type = public.rbac_principal_apikey()`.

When a table has `app_id`, pass the row's indexed `owner_org`/`org_id` and
`app_id` to the RBAC check. If a table has no `app_id`, join through the closest
indexed parent that provides the app or org scope.

### RLS Pattern Examples

```sql
-- CORRECT: Table has app_id - use row scope with RBAC permission key
CREATE POLICY "Allow org members to select build_requests"
ON public.build_requests
FOR SELECT
TO authenticated, anon
USING (
    public.rbac_check_permission_request(
        public.rbac_perm_app_read(),
        owner_org,
        app_id,
        NULL::bigint
    )
);

-- CORRECT: Table has no app_id but can JOIN to get it
CREATE POLICY "Allow org members to select daily_build_time"
ON public.daily_build_time
FOR SELECT
TO authenticated, anon
USING (
    EXISTS (
      SELECT 1 FROM public.apps
      WHERE apps.app_id = daily_build_time.app_id
        AND public.rbac_check_permission_request(
            public.rbac_perm_app_read(),
            apps.owner_org,
            apps.app_id,
            NULL::bigint
        )
    )
);

-- Table has no app scope, so use the row's org scope directly.
CREATE POLICY "Allow org members to select build_logs"
ON public.build_logs
FOR SELECT
TO authenticated, anon
USING (
    public.rbac_check_permission_request(
        public.rbac_perm_org_read(),
        org_id,
        NULL::character varying,
        NULL::bigint
    )
);
```

Key points:

- Use both `authenticated` and `anon` roles where API-key traffic must reach the
  policy.
- API-key access must still resolve through RBAC `role_bindings`; do not inspect
  key modes.
- Reference apps, channels, app_versions, and manifest tables for current
  policy examples.

## Frontend Style

- The web client is built with Vue.js and Tailwind CSS; lean on utility classes
  and composition-friendly patterns rather than bespoke CSS.
- Use DaisyUI (`d-` prefixed classes) for buttons, inputs, and other interactive
  primitives to keep behavior and spacing consistent.
- Buttons: the primary action is always `d-btn d-btn-primary` (size with
  `d-btn-sm`/`d-btn-xs`); secondary actions use `d-btn-outline` or `d-btn-ghost`,
  destructive ones `d-btn-error`, warning or billing CTAs (past-due, payment
  required) `d-btn-warning`. Never hand-roll a button with `bg-blue-*`,
  `bg-azure-*`, `bg-primary-*` + `text-white`. The theme owns the colors (slate in
  light mode, azure with dark text in dark mode via `--btn-primary-*` in
  `src/styles/style.css`). Icon-only buttons, tabs and menu items may stay
  custom but need an accessible name.
- Konsta components are reserved for the safe area helpers. Avoid importing
  `konsta` anywhere else in the app.
- Capgo's look centers on deep slate bases with the "Extract" azure highlight
  (`--color-azure-500: #119eff`) and soft radii; mirror the palette from
  `src/styles/style.css` (e.g., `--color-primary-500: #515271`) when introducing
  new UI.

### Form accessibility (WCAG 2.0 A)

SonarQube flags any `<input>`, `<select>`, or `<textarea>` without an associated
label. Treat this as a default requirement for every new or touched form control —
do not wait for the scanner to catch it later.

Every form control must have **one** of these associations before shipping:

1. **Visible label + `for`/`id`** — when label text is shown next to the field:
   ```vue
   <label for="field-id" class="label">...</label>
   <input id="field-id" ...>
   ```
2. **Wrapping `<label>`** — for radios, checkboxes, and toggle rows where the
   label already wraps the control.
3. **`sr-only` label + matching `id`** — for search/icon-only fields that only
   show a placeholder:
   ```vue
   <label for="search-id" class="sr-only">{{ t('search') }}</label>
   <input id="search-id" :aria-label="t('search')" ...>
   ```
4. **`aria-label`** — acceptable alongside (1) or (3); required when the only
   cue is placeholder text.

Reusable components must generate stable ids (`useId()` or an `inputId` prop) and
expose accessible names by default. Follow `SearchInput.vue` and `RoleSelect.vue`.

Also applies to dialog/Teleport content, admin filters, and hidden utility inputs
(e.g. file pickers): they still need `aria-label` or an associated label.


## Console Data Access

- **Never call Supabase from the console or the CLI.** Only the backend
  (`supabase/functions/_backend`, `cloudflare_workers`) holds a Supabase URL or
  key. The console and the CLI talk to the Capgo API only. No `@supabase/*`
  import, `sb.capgo.app`/`*.supabase.co` host, anon key, or `/rest/v1`,
  `/auth/v1`, `/storage/v1` URL may appear under `src/`; the word "Supabase"
  must not appear there either. `tests/console-no-supabase.unit.test.ts` and
  the `console-api-only` Vite build plugin enforce this (the only allowed
  exception is `src/utils/safeRedirect.ts`, which names the legacy
  `/auth/v1/verify` path to rewrite email links onto the API relay).
- `useConsole()` (`src/services/console.ts`) returns the console client
  (`src/services/consoleClient.ts`). Its `from`/`rpc`, storage, realtime and
  `functions.invoke` calls go to `/private/console/*`
  (`supabase/functions/_backend/private/console_data.ts`). Table and RPC calls
  are compiled to SQL and run through Drizzle on the primary database as the
  caller's Postgres role with `row_security` on, so RLS still applies.
  Authenticated queries set the verified JWT claims. The pre-login
  `is_not_deleted` probe runs as `anon` with no claims.
  Storage still uses the Supabase storage API. Do not point these queries at a
  read replica: RLS helpers such as `auth.uid()` are not replicated.
- Auth goes through `/private/console/auth/*`
  (`supabase/functions/_backend/private/console_auth_proxy.ts`), a relay to
  the auth provider's user-facing endpoints only (never admin). The console auth
  client (`src/services/consoleAuth.ts`) keeps the session in localStorage under
  `capgo.console.auth` and mirrors the previous SDK surface (`getSession`,
  `signInWithPassword`, `mfa.*`, `onAuthStateChange`, ...).
- The relay forwards the browser address in `X-Forwarded-For` and
  `Sb-Forwarded-For`, so the auth provider's per-IP rate limits, CAPTCHA checks
  and audit log keep working. Do not drop those headers.
- Any new table or RPC used from `src/` must be added to
  `supabase/functions/_backend/utils/console_query_allowlist.ts`;
  `tests/console-query-allowlist.unit.test.ts` enforces this.
- Generated database types live in `src/types/database.types.ts` (copied to
  the backend by `scripts/getTypes.mjs`).

## Console Query Performance

Every console query now pays a round trip through the Capgo API, and every row
it returns is serialized twice. Keep each one bounded and cheap:

- **Bound every list.** Use `.range()` or `.limit()`; a read that returns a
  table's history (audit logs, deploys, ledger, devices) must page in the
  database, not in the browser. PostgREST also truncates silently at
  `max_rows` (1000), so an unbounded read is wrong as well as slow.
- **Scope and filter in the database.** Filter by app, channel or bundle (JSON
  paths like `.eq('old_record->>version', ...)` work) instead of loading rows to
  filter client-side.
- **Aggregate in the database.** Charts and counters get a `SECURITY INVOKER`
  SQL function returning buckets (see `get_bundle_upload_daily_counts`), not
  raw rows bucketed in the browser.
- **`count: 'estimated'` and `count: 'planned'` are exact** on this console path.
  They run `count(*)` on the primary, the same as `count: 'exact'`, so they do
  not make an unbounded table cheaper. Page audit logs, deploy history, and the
  ledger, or skip the count. Exact counts stay fine for per-app sets.
- **Resolve id lists on the server.** Never download ids only to post them back
  (see the device `overrides`/`overrideChannelId` filters).
- **Wrap function calls in RLS policies** in a scalar subquery,
  `(SELECT public.fn())`, so Postgres evaluates them once per statement instead
  of once per row. `supabase/tests/88_test_console_query_performance.sql`
  guards `verify_mfa()`.
- **No sequential awaits in loops** for independent queries; use `Promise.all`.

## Auth Redirect Guardrails

- We intentionally route auth email links through `/confirm-signup` to avoid
  mailbox link prefetchers triggering Supabase verification/recovery links.
- `confirm-signup.vue` rewrites `/auth/v1/verify` links onto the Capgo API
  relay (`/private/console/auth/verify`) and otherwise only allows redirects to
  the console host and the API host (`VITE_APP_URL`, `VITE_API_HOST`).

## Frontend Testing

- Cover customer-facing flows with the Playwright suite under `playwright/e2e`
  and run them locally with `bun run test:front` before shipping UI changes.
  CI runs Playwright sharded with a 5-minute job budget.

### PR screenshot files (HARD RULE)

Never commit pull-request screenshots or demo videos to this repository. Store
them in [Cap-go/pr-screenshots](https://github.com/Cap-go/pr-screenshots), in the
folder named after the pull request that shows them:

`capgo.app/<pr-number>/<file>`

Example file: `capgo.app/4213/cancel-founder-after.png` belongs to
[#4213](https://github.com/Cap-go/capgo.app/pull/4213). The folder name is how
you find the pull request that uses a file.

1. Open the pull request first (a draft is fine) so it has a number.
2. Capture files locally in `.context/pr-screenshots/` (gitignored). The
   Playwright screenshot specs write there when `CAPGO_PR_SCREENSHOTS=1`.
3. Upload them in one commit:

   ```sh
   bun scripts/upload-pr-screenshots.ts <pr-number> .context/pr-screenshots/before.png .context/pr-screenshots/after.png
   ```

4. Paste the Markdown the script prints into the pull request description. It
   embeds each file by the upload commit SHA:

   `https://raw.githubusercontent.com/Cap-go/pr-screenshots/<commit-sha>/capgo.app/<pr-number>/<file>`

Use the commit SHA, not `main`. A SHA link keeps loading after later moves.
Cap-go/pr-screenshots is public: use fictional data only, and never delete or
overwrite a file a pull request embeds. Files that used to live in
`docs/pr-screenshots/` are listed with their pull requests in
[`capgo.app/INDEX.md`](https://github.com/Cap-go/pr-screenshots/blob/main/capgo.app/INDEX.md).

Do not create a screenshot directory in this repository. These paths are forbidden:

- `docs/pr-screenshots/`
- `pr-assets/`
- `docs/pr-assets/`
- `docs/screenshots/`
- `docs/pr/`
- `.github/pr-screenshots/`
- `.github/pr-assets/`
- `.github/assets/`
- `.github/pr-previews/`
- `assets/pr-previews/`
- `artifacts/pr/`

App Store and Google Play images live in [Cap-go/capgo-store-assets](https://github.com/Cap-go/capgo-store-assets),
linked as the git submodule `fastlane/store-assets` (not downloaded by a normal clone).
Fetch it with `git submodule update --init --depth 1 fastlane/store-assets`, commit
image changes in that repository, then commit the new submodule pointer here.
Local visual-diff captures stay in `.context/visual-diff/` and are not committed.

The `Repository weight` check fails when a pull request adds a file under a forbidden
screenshot path above, a media or archive file over 1 MiB anywhere, or a PNG.
Use WebP or SVG for images. PNG is only allowed where a platform requires it:
`android/`, `ios/`, `public/favicon*.png`, `public/pwa-*.png`, the
`@capacitor/assets` sources (`assets/icon-*.png`, `assets/splash*.png`),
`assets/plugin/` and `public/invoice/`. Marketing images (README banner, social
card, Stripe plan images) live in `fastlane/store-assets/marketing/`. Every file
merged into `main` stays in every clone forever.

### Visual diff for UI changes

When a PR changes customer-facing UI (layout, spacing, colors, components, or
copy placement), reviewers need a before/after screenshot diff.

The automatic review fails when a visual file changes and the pull request
description has no screenshot. The review says `missing screenshot for review`
and requests changes. Visual files are `src/**/*.vue`, `src/**/*.css`,
`src/**/*.scss`, `src/**/*.sass`, `src/**/*.less`, `src/**/*.svg`,
`supabase/templates/**/*.html`,
`cloudflare_workers/api/email_templates/**/*.html`, `ios/**/*.storyboard`,
`ios/**/*.xib`, `android/**/res/layout/**/*.xml`, and
`android/**/res/drawable*/**/*.xml`. A screenshot is an image or video in the
description. The word "screenshot", the empty Screenshots heading, HTML
comments, images inside code fences, and Cubic or Codesmith footer badges do
not count.

**Request the automated PR report** by either:

- adding the `visual-change` label to the PR, or
- including `<!-- visual-diff:required -->` anywhere in the PR description.

On each push, the `Visual diff` GitHub Action captures screenshots from the PR
base commit and head commit, generates a diff report, uploads it as a workflow
artifact, and updates a sticky PR comment (`<!-- capgo-visual-diff -->`).

**Local workflow before opening or updating the PR:**

1. Capture the current UI baseline: `bun run visual:capture:before`
2. Apply your UI edits and rebuild or refresh the local app as needed.
3. Capture the updated UI: `bun run visual:capture:after`
4. Generate the report: `bun run visual:diff`
5. Paste `.context/visual-diff/report/summary.md` into the PR description under
   `## Visual changes`.
6. Add the `visual-change` label (or the HTML marker above) so CI refreshes the
   report on every push.

**Full local pipeline against `main`:**

```bash
bun run visual:run -- --base origin/main
```

**Route configuration:** edit `playwright/visual-diff.config.ts` when a PR
introduces a new screen that should be part of the visual diff set.

**Outputs:**

- `.context/visual-diff/before/` and `after/` — raw PNG captures
- `.context/visual-diff/report/index.html` — side-by-side before/after/diff view
- `.context/visual-diff/report/summary.md` — markdown table for the PR body

## Mobile Development

### Capacitor Configuration

- App ID: `ee.forgr.capacitor_go`
- Build command: `bun mobile` (builds and copies to platforms)
- iOS/Android projects in respective platform directories
- Uses Capacitor Updater plugin for OTA updates

## Database Replication

Our main database is hosted on Supabase. Read replicas are hosted on Google
Cloud SQL (not PlanetScale). PlanetScale only hosts the standalone R2 inventory
database (`capgo/capgo-r2-inventory`, see `docs/r2-inventory-operations.md`),
which is not a read replica of the main database.

Supabase logically replicates to a single Google Cloud SQL subscriber (`eu-2`,
managed by the scripts in `read_replicate/`). Google Cloud SQL then replicates
that subscriber to the regional read replicas, so replica reconciliation always
targets only the subscriber. The plugin workers bind one Hyperdrive per
regional replica (`HYPERDRIVE_CAPGO_READ_*` in
`cloudflare_workers/plugin/wrangler.jsonc`):

- North America (`NA`)
- Europe (`EU`)
- South America (`SA`)
- Oceania (`OC`)
- Asia - Japan (`AS_JAPAN`, Tokyo)
- Asia - India (`AS_INDIA`, Mumbai)
- Hong Kong (`HK`, asia-east2)
- Africa (`AF`, africa-south1)
- Middle East (`ME`, me-central1)

Applications are configured to read from the nearest replica based on the user's
location. This repartition is done by Cloudflare snippets at
`cloudflare_workers/snippet/index.js`.

### Replica Data Contract (CRITICAL)

When backend code uses the plugin read-path (`/updates`, `/stats`, `/channel_self`), it must only query what exists in the read replicas.

- Logical replication replicates **table data**, not derived objects like **views** and **SQL functions**.
- Treat the read replica (what you see in Google Cloud SQL) as the source of truth for what is queryable from plugin endpoints.
- Do **not** query credits ledger tables/views from the replica (e.g. `usage_credit_*` / `usage_credit_balances`). If plugin logic needs a “has credits” signal, **materialize it into a replicated column/table** (example: an org-level boolean flag that is refreshed by primary-side jobs).
- `/updates`, `/stats`, and `/channel_self` are extremely hot paths and can be called hundreds of times per second.
- Those endpoints must not call the primary Supabase/Postgres database in-request or through `backgroundTask()` side effects unless there is no other practical option.
- Background work is not an exception: do not enqueue primary-DB RPCs, writes, or lookups from these plugin endpoints just because the response is returned first.
- If an unavoidable primary write remains for one of these endpoints, keep it minimal, document the reason inline, and treat it as an exception that requires extra review.

## Pull Request Guidelines

### Pull Request Lifecycle (MANDATORY for every agent)

**This is non-negotiable.** The agent turn that owns a PR is finished only when the finish line below is true. Stopping earlier is doing it wrong. Sending the PR URL and ending the turn is an early ping. It is 0% done.

A ping is any message that hands a human the PR: the URL, a request to look, review, or merge, or a message that presents the PR as the result. "Do not ping" forbids that message. It does not forbid the work, and it is not a reason to end the turn.

```
draft while you code → CI green (unless an exception below) → Ready → every review clear (unless the outage exception) → nothing pending → ONLY THEN the turn is finished and you ping the human
```

#### Finish line

The turn stays open until **all** of these are true. The text / non-deployed exception overrides condition 2. The outage exception overrides conditions 2, 3, 4, and 5.

1. The PR is **Ready for review** (not a draft).
2. Every CI/CD check is green, unless the text / non-deployed exception or the outage exception applies. No check is failing, pending, queued, or skipped in a way that hides a required job.
3. Every review is finished, unless the outage exception applies. No automatic review and no human review already on the PR is pending, and no reviewer still requests changes.
4. Zero unresolved review threads remain (Critical, Major, Minor, P2, nits — all of them), unless the outage exception applies.
5. Nothing else is pending on the PR: no requested changes, no unfinished review, no open "please look" left to the human. Pending CI does not count when the text / non-deployed exception applies. The outage exception overrides this condition.

The chat message at that moment is the first delivered result. It is the ask for human review or merge. A human approval that has not been requested yet is not "pending". Do not wait for the human you have not pinged. Do ping them once the list above is true.

#### CI/CD exception: text and other non-deployed files

CI/CD does not gate the turn when every changed file is outside what production deploys and CI does not test that change. This includes documentation and other text (for example `AGENTS.md` and markdown), and deploy scripts that CI does not run.

Review still gates the turn. The PR is still marked Ready. Every review is still finished. Nothing in review is pending. Pending, failing, or skipped CI does not keep the turn open for this class of diff.

A deployed source file is not "text" because it contains comments or docs strings. If the diff touches any deployed code, this exception does not apply and CI gates the whole PR.

#### Outage exception: production is down

Bypass the CI wait and the review wait only when production is down, partially or totally, right now, and users are affected. Ship the fix and hand the PR over. Do not hold the turn for checks or reviews during that outage.

A severe bug, a regression, or angry users while production is still up is not this exception. Those still wait for CI and review.

#### 1. While you are coding: keep the PR a **Draft**

- Open the PR as a **draft** (or convert to draft immediately).
- Stay in draft through implementation, refactors, force-pushes, and CI fixes.
- After the draft exists, stay in the task. Do not send the URL as the outcome.

#### 2. Mark **Ready for review** when the change is complete

The PR description has the required sections below (with `(AI generated)` where applicable). UX/UI changes include a screenshot in the pull request description. Upload the file with `bun scripts/upload-pr-screenshots.ts <pr-number> <file>` and embed the printed `https://raw.githubusercontent.com/Cap-go/pr-screenshots/<commit-sha>/capgo.app/<pr-number>/<file>` URL (see PR screenshot files). Without that image, the review fails with `missing screenshot for review` (see visual-diff rules).

For deployed code, mark Ready only after every CI/CD check is green.

For the text and non-deployed exception, mark Ready when the writing is done. Do not wait for CI.

Marking Ready starts review. It is not a human ping. Do not tell the human the PR is ready for them at this point. Stay on the PR.

The outage exception may mark Ready and hand the PR over in the same turn.

#### 3. Stay through review

- Stay on the task until every review has finished.
- Resolve **every** actionable review thread (Critical, Major, Minor, P2, nits — all of them).
- Push fixes, re-run CI when CI gates this PR, and wait for re-review.
- Repeat until the finish line is true.

If review still requests changes, you are **not** done. Fix again. Do not escalate. Do not end the turn.

#### 4. Only then: ping a human

Ping a human (CTO / Martin / reviewer) **only** when the finish line is true, or when the outage exception applies.

That ping is the ask for **human review / merge**. Any earlier message that presents the PR URL as the outcome is a stopped task.

#### Explicitly forbidden

- Ending the turn while the PR is a draft, unless the outage exception applies.
- Ending the turn while CI is failing, pending, or queued, unless the text / non-deployed exception or the outage exception applies.
- Ending the turn while any review is pending or still requesting changes, unless the outage exception applies.
- Ending the turn while any review thread is unresolved, including "minor" and P2.
- Sending the PR URL and stopping.
- Marking Ready before CI is green, unless the text / non-deployed exception or the outage exception applies.
- Saying "ready to merge" / "ready for you" before the finish line.
- Opening a second PR for the same change instead of finishing the existing one.
- Reading "do not ping" as permission to stop. Stay on the PR until the finish line.

### Required Sections

Every pull request MUST include the following sections:

1. **Summary** - Brief description of what changed
2. **Motivation** - Why this change is needed
3. **Business Impact** - How this affects Capgo's business, users, or revenue
4. **Test Plan** - Checklist for testing the changes

### AI-Generated Content Marking - MANDATORY

**CRITICAL: ALL sections in a PR created by AI agents MUST be marked with
"(AI generated)".**

Example:

```markdown
## Summary (AI generated)

- Fixed the build system RLS policies

## Motivation (AI generated)

The native build system needed consistent RLS patterns...

## Business Impact (AI generated)

This enables revenue growth by providing a working build system...

## Test Plan (AI generated)

- [ ] Verify authenticated users can access build requests
- [ ] Verify API key authentication works
```

**WARNING: Failure to mark AI-generated sections is a violation of transparency
requirements. If you do not mark sections as "(AI generated)", you are doing it
wrong and this is unacceptable behavior. You will be punished for not being
transparent about AI-generated content. ALWAYS mark every section with
"(AI generated)".**

### PR Template

```markdown
## Summary (AI generated)

- [Bullet points of changes]

## Motivation (AI generated)

[Why this change is needed]

## Business Impact (AI generated)

[How this affects Capgo - revenue, users, experience, etc.]

## Test Plan (AI generated)

- [ ] [Testing checklist]

Generated with AI
```

## API and Plugin Backward Compatibility

**CRITICAL: All changes to public APIs and plugin interfaces MUST be backward compatible.**

Customers take time to update their apps and plugins. Breaking changes cause production issues for users who haven't updated yet. Follow these rules:

### Backend API Changes

- **New fields**: Can be added freely - old clients will ignore them
- **Existing fields**: Never remove or change the type/meaning
- **New error codes**: Fine to add, but don't remove existing ones
- **Response format**: Must remain compatible with older plugin versions

### Plugin Version Detection

When behavior must differ between plugin versions, use version detection:

```typescript
const pluginVersion = body.plugin_version || '0.0.0'
let isNewVersion = false
try {
  const parsed = parse(pluginVersion)
  isNewVersion = !isDeprecatedPluginVersion(parsed, MIN_V5, MIN_V6, MIN_V7, MIN_V8)
}
catch (error) {
  // If version parsing fails, assume old version for safety
}

if (isNewVersion) {
  // New behavior for updated plugins
}
else {
  // Legacy behavior for old plugins
}
```

### Examples of Backward Compatible Changes

- **Adding a new optional response field**: Old plugins ignore it, new plugins use it
- **Changing error to success with new flag**: Return success with `unset: true` instead of error - old plugins see success, new plugins handle the flag
- **New endpoint**: Doesn't affect existing clients

### Examples of Breaking Changes (AVOID)

- Removing a response field that old plugins depend on
- Changing the meaning of an existing field
- Returning different HTTP status codes for the same scenario
- Removing support for old request formats

**When in doubt, support both old and new behavior based on plugin version detection.**

## CLI Minimum Version

Source of truth: `supabase/functions/_backend/utils/cliMinVersion.ts`.

`GET /private/config` returns:

- `minCliVersion` — oldest `@capgo/cli` still supported
- `minCliVersionReason` — user-facing explanation shown when the CLI is below
  that floor

The CLI reads those fields during remote config fetch. If the running CLI is
older than `minCliVersion`, it stops and tells the user they must update,
including the reason.

### Compat tests

The min version is the pin for CLI compatibility tests, not workspace `@latest`.

- `tests/cli-compat.test.ts` installs `@capgo/cli@${MIN_CLI_VERSION}` and runs it
  against the current API.
- Workspace `tests/cli*` coverage is for the current CLI. It does not replace
  the min-version pin.

When you raise `MIN_CLI_VERSION`, update `MIN_CLI_VERSION_REASON` in the same
change and keep `tests/cli-compat.test.ts` passing against the new pin.

### ALWAYS ASK before raising (or not raising)

When a change can break older CLIs (public API, upload/auth/encryption protocol,
request/response shape, required headers, error codes the CLI parses):

You MUST ask the user before finishing:

1. Should we raise `MIN_CLI_VERSION`?
2. Is this a security concern?

Rules:

- **Security** (auth bypass, secret leak, unsigned/unsafe upload, and similar):
  recommend raising, and put the why in `MIN_CLI_VERSION_REASON`.
- **Not security** (new optional field, additive endpoint, old CLI still works):
  default to **not** raising. Customers take time to update.
- Never raise silently. Never leave a stale reason.
- Never lower the min version without an explicit user request.

## Deployment

The deployment happens automatically after GitHub CI/CD on main branch.

You are not allowed to deploy on your own, unless if asked. Same for git you
never git push on main branch, add or commit unless asked.
You can do it in others branches

### Release and deployment retry contract

Release generation and production deployment are handled by
`.github/workflows/bump_version.yml` and `.github/workflows/build_and_deploy.yml`.
When changing either workflow or the helpers below, preserve this contract:

- The complete post-merge test workflow remains mandatory before any release
  commit or tag is published.
- Release scope is cumulative per component: pending work is calculated from the
  latest successful component tag (`capgo-*`, `cli-*`, `notifications-*`) to the
  tested commit, not from the push event range.
- Release publication uses `scripts/publish-release.ts` with an atomic push and
  compare-and-swap semantics. Do not reintroduce `git pull` merges into generated
  release output.
- Failed production deployments recover with GitHub **Re-run all jobs**, not
  **Re-run failed jobs**. Full reruns re-resolve the newest stable or alpha Capgo
  tag through `scripts/resolve-deploy-tag.ts` and deploy that immutable target.

## Frontend security operations

Console CSP, SRI maintenance, sanitization helpers, and redirect validation are
documented in [docs/frontend-security.md](docs/frontend-security.md). Review
that checklist when touching `public/_headers`, external scripts, or user-controlled
HTML/URL rendering.

## Billing usage retention

Deleted-app usage stays billable for 35 days, a deleted app ID recreated by
another org in that window shares its usage rows (both orgs billed, new owner
can read them), and app transfers count MAU for each org. These are intentional
anti-fraud behaviors documented in
[docs/billing-usage-retention.md](docs/billing-usage-retention.md). Do not
change them without a product decision.

## Cursor Cloud specific instructions

These notes capture non-obvious caveats for running the stack in the Cursor
Cloud VM. Standard commands live in the sections above; only the gotchas are
repeated here.

- **Docker must be started manually.** systemd is not running in the VM, so the
  Docker daemon does not auto-start. Run `sudo service docker start` once per VM
  boot before any Supabase command. The `ubuntu` user is already in the
  `docker` group, so `docker`/`supabase` work without `sudo` after the daemon is
  up. The daemon uses the `fuse-overlayfs` storage driver (configured in
  `/etc/docker/daemon.json`) — do not switch it to `overlay2`. On Docker 29+,
  `/etc/docker/daemon.json` must also set `features.containerd-snapshotter=false`
  or `fuse-overlayfs` is ignored and Supabase containers fail to start.
- **Supabase ports are worktree-isolated, not the documented defaults.** Each
  git worktree gets its own ports (e.g. the API may be on `57671`, not `54321`).
  Always run `bun run supabase:status` to read the current `SUPABASE_URL`,
  keys, and DB URL. The worktree state lives under `.context/` (a local,
  untracked artifact — do not commit it).
- **Run the frontend with `bun run serve:worktree`, not `bun serve:local`.**
  `serve:worktree` auto-injects the current worktree's Supabase URL/anon key into
  the Vite dev server (still served on `http://localhost:5173`). Plain
  `bun serve:local` points at the default ports, which will not match the
  worktree's Supabase instance.
- **Backend:** `bun run backend:workers` after `bun run supabase:start` (or
  `bun backend` for both). The API worker listens on `http://127.0.0.1:8787`
  (+ `CLOUDFLARE_WORKER_PORT_OFFSET`), plugin on 8788, files on 8789; `/ok`
  returns `{"status":"ok"}`. `serve:worktree` points the console at the API
  worker.
- **Tests need Supabase running and must be wrapped with the worktree env.** The
  `test:*` scripts already wrap with `bun run supabase:with-env --`; for ad-hoc
  single-file runs use e.g.
  `bun run supabase:with-env -- bunx vitest run tests/app.test.ts`.
- Local login uses the seeded accounts from the README: `test@capgo.app` /
  `testtest` (demo data) and `admin@capgo.app` / `adminadmin` (admin).
  Re-run `bun run supabase:db:reset` to refresh seed data.
- The Cloudflare Workers are required: the Supabase stack only provides the
  database, auth and storage. The Playwright/Stripe harnesses are optional.
