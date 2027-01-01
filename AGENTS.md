# AGENTS.md

Domain rules only. Commands, tutorials, and examples live in the code and tests.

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

### Hosted PostgREST is closed to the public

Only internal calls with the secret key reach hosted PostgREST (see
`docs/snippets-deployment.md`). supabase-js CLIs (before 8.90.1) are served by
`/private/legacy_cli/rest`, limited to
`backend/functions/_backend/utils/legacy_cli_rest_allowlist.ts`. If you find a
table or RPC that a published CLI calls and the allowlist lacks, add it there and
in the snippet; never reopen PostgREST to `anon`.

### Where this is enforced

- CI check: **`CRITICAL — Published CLI contract against PR schema`** (runs inside `test_cloudflare` shard 1/2 when backend tests run, or in standalone `cli_capgo_integration` for CLI-only changes)
- Tests: `tests/published-cli-rpc-contract.test.ts` (live contract; do not invert)
- Helpers: `scripts/published-cli-contract.ts` (parses `.rpc('...')` from the last `cli-*` tag)

Org-perm / invite **oracle** RPCs (`invite_user_to_org_rbac`, `get_org_perm_for_apikey*`,
`get_user_id(text,text)`, …) stay revoked for anonymous callers — see
`tests/security-oracle-rpc-hardening.test.ts`. That is separate from the published
CLI identity path (`get_user_id(text)` with a valid API key must keep working).


## MUST NOT: bump the Capgo major for a native change

A plugin update or a new store build is a normal minor release. CI bumps the
Capgo major only when the Capacitor major changes, or for a commit marked
breaking on purpose (next section).

Old store builds stay safe through each bundle's `min_update_version`, which
`scripts/native-release.ts` sets when it finds a native change. The `production`
and `dev` channels compare it (`--disable-auto-update metadata`). You MUST NOT set
them back to `major`, or remove `--min-update-version` from the OTA upload: phones
could then install a bundle that needs native code they do not have.

`capgo build needed` decides what a native change is, for us and for customers. It
compares each plugin's `native_fingerprint` (all its native files), so a plugin
release without native changes needs no store build. Fix a wrong answer there, not
with an exception in our workflows.

## MUST NOT: ship an architecture change outside a major version

Capgo is open source and people self-host it (the Docker Compose stack in
`selfhost/`, and older installs on their own Supabase). They update by pulling
the latest release, so a minor or patch release must keep their install working.

An architecture change is a **breaking change**. Examples: removing or requiring
a Postgres extension (pg_net, pg_cron, pgmq), removing a Supabase feature or an
Edge Function, requiring a new service, Worker, binding or secret, changing what
the compose stack runs, or changing how queue wakeups reach their consumers.

### You MUST NOT

- Merge such a change with a `feat:`/`fix:` title. Mark it breaking (`feat!:`,
  `fix!:`, `revert!:`) so `scripts/release-scope.ts` cuts a new major version.
- Leave out the `BREAKING CHANGE` section in the PR body: who is affected, what
  they must do before updating, and that they can stay on the previous major.
- Merge it without telling Martin and Jordan first.

If you are not sure whether a change is breaking for self-hosters, ask before
starting. Example: pg_net was dropped in a minor (#4227) and had to be restored
(#4278); it was removed again only in a major.

## MUST NOT: leave a Durable Object running (runaway billing)

**A Durable Object is billed for as long as anything in it is still pending:** a
timer, an `AbortSignal.timeout`, a `waitUntil` / `backgroundTask()` promise, an
open socket (a Hyperdrive client: up to 15 min), an alarm that re-arms itself.
Nothing fails and no test catches it; it shows up on the bill. One leftover 60 s
timer made each object about 750 times more expensive (60 s vs 0.08 s). The queue
DOs create one object per message, thousands per hour.

Before you change any DO class, or any `/triggers/*` handler a queue runs (they
run inside `QueueMessage`), read **[docs/durable-objects.md](docs/durable-objects.md)**.
You MUST NOT remove the `ctx.abort()` reset or `scope.settle()` in
`cloudflare_workers/api/queue_do.ts`, add an alarm without a stop condition, or
leave a timer, socket or unawaited promise in a DO that is not reset (the single
always-on `QueueDispatcher` loop is the only exception). Emergency
stop: remove the `QUEUE_DISPATCHER` binding and deploy (see the Emergency stop
section of docs/durable-objects.md).

## MUST: test real customer traffic in production after every deploy (HARD RULE)

PR #4760 shipped with green CI, reviews and 28 minutes of "zero Worker errors"
monitoring, and still broke bundle downloads on every customer custom domain and
on the China updater host for more than a day (fixed by #5018). Customers could
check for updates but could not download the file. Error counts did not show it:
the 404s came back fast, as "successful" Worker responses on the wrong Worker.

After any deploy that touches the plugin path (snippets, snippet rules, Worker
routes, `capgo_plugin-*`, `capgo_files-*`, or the plugin/files code), you MUST
run all of these against production and check the status code, the body and the
`x-worker-source` header. A deploy is not verified until every row passes:

| # | Check | Pass |
|---|-------|------|
| 1 | `POST /updates` on `plugin.capgo.app` | 200 with a real update answer (or the expected `no_new_version_available`) |
| 2 | `POST /stats` on `plugin.capgo.app` | 200 |
| 3 | Bundle download `/files/read/attachments/...` on the normal URL (`plugin.capgo.app`) | 200/206, served by `capgo_files-prod*` |
| 4 | The same `/updates`, `/stats` and download on the China URL (`updater.capgo.com.cn`) | Same as above |
| 5 | The same `/updates`, `/stats` and download on a **real active customer custom domain** (pick one from `org_custom_domains`) | Same as above |

Rules:

- Use a real download URL returned by `/updates`, not a hand-written path. A
  404 from `capgo_plugin-*` on `/files` means routing is broken.
- Run the checks again 5 and 30 minutes after the deploy, not only at the end.
- Watch the 404 rate per hostname, not only 5xx and Worker errors.
- Never put the customer hostname you tested in a commit, PR, issue or
  comment (this repository is public). Say "a customer custom domain".
- If a check fails, roll back or hotfix right away; do not wait for the
  monitoring window to end.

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
  `backend/functions/_backend/triggers/queue_consumer.ts` is the global ceiling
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
  (prod, self-host, local, CI) needs the API worker. The pg_net extension was
  removed in Capgo 25 (`20261208100000_drop_pg_net_major`); do not add it back.
  Capgo Cloud (`prod`, `preprod`) and `local` set `QUEUE_DO_ROUTING=on` and send
  the non-queue wakeups (`/functions/v1/triggers/...`) straight to the API
  worker itself through `API_SELF`, while self-hosted installs keep sending them
  to `<db_url>/functions/v1/triggers/...` (the compose stack's `capgo-proxy`
  routes that path to the Workers). The repo has no Supabase Edge Functions
  and no Deno code: Capgo Cloud no longer deploys any, and the `legacy_cli_manifest_warning` snippet
  forwards every remaining `sb.capgo.app/functions/v1/*` request to the
  Cloudflare Workers. Locally and in
  CI, `scripts/start-cloudflare-workers.sh` starts the dispatcher and points
  `db_url` at the host Supabase URL. The dispatcher only sends to origins in
  `SUPABASE_URL` / `HTTP_DISPATCH_ALLOWED_ORIGINS`; the wakeups it routes to
  `API_SELF` skip that check, since they never leave the Worker. Every pgmq queue runs on
  the Queue DOs (there is no `/sync` consumer); read
  [docs/durable-objects.md](docs/durable-objects.md) before touching them.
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

### Bento fields: never write an empty value (HARD RULE)

**Bento silently ignores a field update whose value is `""`**: the API answers
success and the old value stays. Writing `""` to clear a field does nothing.
Invitation reminders kept going to people who had accepted because the
"no open invite" update was `""`.

Do **not**:
- Send `""` (or whitespace) as a Bento field value to clear or reset a field
- Write a Bento check (Liquid in a template, subject, snippet or flow
  condition) that treats only a missing or blank field as empty

Do:
- Write `BENTO_EMPTY_FIELD_VALUE` (`'none'`, from `utils/bento.ts`) to clear a
  field. `trackBentoEvents`, and so `updateBentoFields`, already rewrite any
  blank string field to it; keep every field write going through them
- Make every Bento check treat `none` as empty, e.g.
  `{% assign app_name = visitor.preorg_app_name | default: 'your app' %}{% assign app_name_prefix = app_name | slice: 0, 5 %}{% if app_name == 'none' %}{% assign app_name = 'your app' %}{% elsif app_name_prefix == 'none:' %}{% assign encoded_name = app_name | remove_first: 'none:' %}{% assign encoded_prefix = encoded_name | slice: 0, 5 %}{% if encoded_name == 'none' or encoded_prefix == 'none:' %}{% assign app_name = encoded_name %}{% endif %}{% endif %}`
  or, for a space-separated id list, `split: " "` then `contains` (an id is
  never `none`)
- When adding or editing a Bento template under `backend/templates/bento/`,
  update the live template in Bento in the same change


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
  - `{ isOnprem: true }` (from `/stats`), or
  - a batch `/stats` answer (HTTP 200) whose every result is `on_premise_app`, with the worker's `Cache-Control`: stored as the single event 429, and served to later batches in the batch shape (200, one result per event).
    The snippet stores cached responses using the worker's `Cache-Control` TTL and serves them before routing.
- `/updates` never exposes the provider block: a blocked provider-network check gets the same body as an up-to-date device (`no_new_version_available`), with no stats or device rows written. Keep it indistinguishable.
- Entries of hosts that reach the same workers (`api.capgo.app`, `plugin.eu.capgo.app`) are keyed on `plugin.capgo.app`: Cache API entries keyed on `api.capgo.app` do not persist.
- **Edge plan-upgrade cache (Cloudflare Snippet)**: same file caches responses when it detects:
  - `429` + `{ error: 'need_plan_upgrade' }`.
- **App status cache (Worker runtime)**: `backend/functions/_backend/utils/appStatus.ts` stores `onprem` / `cancelled` / `cloud` for 60s using the Cache API to short-circuit DB lookups.

**Implication:** Keep the `429` + error payloads for on-prem and plan-upgrade responses; otherwise the edge caches and status cache effectiveness are broken.

### Files read cache (deleted bundle gate)

`isAttachmentVersionDeleted` in `file_read_cache.ts` is the durable gate for deleted bundle
`.zip` reads on `/files/read`. It must **fail open** on Postgres/Hyperdrive lookup errors
(treat as not deleted) so transient DB blips do not 404 live bundles that still exist in R2
or edge cache. Still return deleted when the DB row is deleted or a deleted marker is set.

### File download bandwidth (zone analytics)

Bandwidth is display only (unlimited). On the hosted deployment
(`FILES_BANDWIDTH_ZONE_TAGS` set on the prod workers) nothing counts it per
request: the hourly `cron_bandwidth_zone` trigger reads each app's daily bytes
from the zones' HTTP analytics and writes `daily_bandwidth`. Never add
per-request bandwidth work on the files or plugin path. Self-hosted keeps
`createStatsBandwidth` + `cron_stat_app`. Token, backfill and accuracy:
[docs/files-bandwidth.md](docs/files-bandwidth.md).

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

## Console Data Access

- **Never call Supabase from the console or the CLI.** Only the backend
  (`backend/functions/_backend`, `cloudflare_workers`) holds a Supabase URL or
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
  (`backend/functions/_backend/private/console_data.ts`). Table and RPC calls
  are compiled to SQL and run through the standalone Drizzle PostgreSQL driver on the primary database as the
  caller's Postgres role with `row_security` on, so RLS still applies.
  Authenticated queries set the verified JWT claims. The pre-login
  `is_not_deleted` probe runs as `anon` with no claims.
  Storage still uses the Supabase storage API. Do not point these queries at a
  read replica: RLS helpers such as `auth.uid()` are not replicated.
- Auth goes through `/private/console/auth/*`
  (`backend/functions/_backend/private/console_auth_proxy.ts`), a relay to
  the auth provider's user-facing endpoints only (never admin). The console auth
  client (`src/services/consoleAuth.ts`) keeps the session in localStorage under
  `capgo.console.auth` and mirrors the previous SDK surface (`getSession`,
  `signInWithPassword`, `mfa.*`, `onAuthStateChange`, ...).
- The relay reaches GoTrue only through the `GOTRUE` service binding, in every
  environment (locally: the local GoTrue Worker, `scripts/local-gotrue-worker.ts`).
  It forwards the browser address (`cf-connecting-ip`) in `X-Forwarded-For`, so
  GoTrue's per-IP rate limits, CAPTCHA checks and audit log keep working. Do not
  drop that header.
- Any new table or RPC used from `src/` must be added to
  `backend/functions/_backend/utils/console_query_allowlist.ts`;
  `tests/console-query-allowlist.unit.test.ts` enforces this.
- Generated database types live in `src/types/database.types.ts` (copied to
  the backend by `scripts/getTypes.mjs`). `bun types` regenerates them from the
  local `bun run db:up` database (after `bun run db:provision`), or from
  `TYPES_DB_URL` when set; it needs Docker, not the Supabase CLI.

## Frontend UI Components & Reuse

Before creating a new `.vue` component in `src/components/`, read
**[docs/frontend-ui-components.md](docs/frontend-ui-components.md)** and
**[DESIGN.md](DESIGN.md)**.

- **Never create a component that duplicates an existing one.** Check
  `src/components/` and `src/composables/` first (`unplugin-vue-components`
  auto-registers components in `src/components/`).
- **Make existing components more composable instead of cloning them.** If an
  existing component almost fits, extend it with backward-compatible optional
  props, named slots (`header`, `actions`, `footer`, `prefix`, `suffix`),
  variants/density options, or a shared composable rather than adding a parallel
  near-duplicate.
- **Do not hand-roll base primitives inside feature files.** Avoid new bespoke
  `<Teleport to="body"><dialog>` or `fixed inset-0` modals, manual
  `getBoundingClientRect()` popovers, raw inline `<svg>` spinners, custom
  toasts, or repeated clipboard/toolbar boilerplate.
- **Use the canonical component for each role:**
  - **App page wrapper / not-found**: `AppPageFrame.vue` + `useAppPage.ts` (and
    `AppPageNotFound.vue`), `AuthPageShell.vue` for auth pages
  - **Headers, intros & tabs**: `PageHeader.vue`, `SectionIntro.vue`, `Tabs.vue`
  - **Dialogs & modals**: `useDialogV2Store()` + `DialogV2.vue` for
    confirmations/prompts/single-step dialogs; `BillingModal.vue` (or a
    generalized shared `ModalDialog.vue`) for declarative slot-based modals;
    `FilterModal.vue` for table filters
  - **Popovers**: `InfoPopover.vue` for inline info hints; `useAnchorPopover.ts`
    for teleported viewport-clamped popovers
  - **Tables & key-value rows**: `DataTable.vue` (paginated/searchable/sortable
    data), `TableLog.vue` (date-range log tables), `InfoRow.vue`
    (settings/detail rows)
  - **Forms & controls**: `FormField.vue`, `FormCheckbox.vue`, `Toggle.vue`,
    `SearchInput.vue`, `RoleSelect.vue`, `DateRangePicker.vue`,
    `VueTurnstile.vue`, and DaisyUI `d-btn` / `d-select` / `d-badge`
  - **Loaders & states**: `PageLoader.vue` / `CapgoLoader.vue` (page/card
    waits), `Spinner.vue` (inline/button waits), `EmptyState.vue`,
    `FailedCard.vue`, `UnpaidState.vue`
  - **Charts & analytics**: `ChartCard.vue`, `ChartLegend.vue`, `lazyCharts.ts`,
    `PeriodDaySelector.vue`, `BuildChartControls.vue`,
    `NativeDeviceMetricCard.vue`, `useDashboardRequestState.ts`
  - **Toasts & billing banner**: `vue-sonner` (`toast.*` via `Toast.vue`),
    `Banner.vue`
- When touching duplicated areas listed in
  [docs/frontend-ui-components.md](docs/frontend-ui-components.md#known-mutualization-opportunities-refactor-backlog),
  converge onto the shared primitive rather than adding another copy.


### Replica Data Contract (CRITICAL)

When backend code uses the plugin read-path (`/updates`, `/stats`, `/channel_self`), it reads from PlanetScale's read replicas (physical replicas of the primary).

- Do **not** query credits ledger tables/views from the replica (e.g. `usage_credit_*` / `usage_credit_balances`). If plugin logic needs a “has credits” signal, **materialize it into a replicated column/table** (example: an org-level boolean flag that is refreshed by primary-side jobs).
- `/updates`, `/stats`, and `/channel_self` are extremely hot paths and can be called hundreds of times per second.
- Those endpoints must not call the primary Supabase/Postgres database in-request or through `backgroundTask()` side effects unless there is no other practical option.
- Background work is not an exception: do not enqueue primary-DB RPCs, writes, or lookups from these plugin endpoints just because the response is returned first.
- If an unavoidable primary write remains for one of these endpoints, keep it minimal, document the reason inline, and treat it as an exception that requires extra review.

## CLI Minimum Version

Source of truth: `backend/functions/_backend/utils/cliMinVersion.ts`.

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


## Billing usage retention

Deleted-app usage stays billable for 35 days, a deleted app ID recreated by
another org in that window shares its usage rows (both orgs billed, new owner
can read them), and app transfers count MAU for each org. These are intentional
anti-fraud behaviors documented in
[docs/billing-usage-retention.md](docs/billing-usage-retention.md). Do not
change them without a product decision.

## Reuse console UI before building new (HARD RULE)

Before writing any console UI, find the screen that already does the same job and copy its components and pattern. Build something new only when nothing fits, and say why in the PR.

- **Lists of records:** `DataTable` (`src/components/DataTable.vue`), set up like `src/components/tables/*Table.vue`: columns typed with `TableColumn`, `renderFunction` for rich cells, `actions` for row buttons, the built-in search/reload/**Add** toolbar and empty state. No hand-made `<table>` or card lists.
- **Confirm, delete and small create forms:** `useDialogV2Store().openDialog` (see `deleteOne` in `ChannelTable.vue`), with content teleported to `#dialog-v2-content` when the dialog needs fields. No custom modals.
- **Feedback:** `toast` from `vue-sonner` for success and failure, as the tables do. No ad hoc alert boxes.
- **Page shells and headers:** `AppPageFrame`, `SectionIntro`, `PageHeader`, `EmptyState`, `PageLoader` / `Spinner`.
- **Controls:** DaisyUI `d-` classes (`d-btn`, `d-input`, `d-select`, `d-file-input`) and the colors and rules in `DESIGN.md`. No new color families, radii or one-off component styles.
- **API calls:** `invokeCapgoApi` and `checkPermissions`, never raw `fetch` or role checks.

If a shared component lacks something you need, extend it (a prop or a slot) for every caller instead of forking a local copy.

## PR visual evidence: GitHub pull request artifacts (HARD RULE)

Put screenshots, demo videos, diagrams, performance logs, benchmark results and plots for a pull request in a [GitHub pull request artifact](https://docs.github.com/en/pull-requests/reference/pull-request-artifacts) (the PR's **Artifacts** tab), not in the PR description or in PR comments. Publish with the `gh-pr-artifact` CLI extension (`gh extension install github/gh-pr-artifact`):

```bash
# Markdown report; each attachment is referenced by relative path, e.g. ![Before](./before.png)
gh pr-artifact publish <pr-url> --name ui-walkthrough --body-file report.md --attach ./before.png --attach ./after.png
# Rendered or interactive HTML report (plots, perf dashboards)
gh pr-artifact publish <pr-url> perf-report.html
```

- Use one artifact per kind of evidence (`ui-walkthrough`, `perf-report`, `architecture`...). Publishing with an existing `--name` updates it. Republish every artifact after every push, even when the evidence did not change: an artifact stays tied to the commit it was published for, and default listings only show the ones tied to the PR's head commit.
- The PR description keeps only a one-line pointer per artifact, in the form `Evidence: see Artifacts tab → <name> (<what it shows>)`, for example `Evidence: see Artifacts tab → ui-walkthrough (before/after of the billing page)`. The `Visual screenshot review` check (`scripts/pr-visual-screenshot.ts`) accepts this line as the screenshot for visual changes. No inlined images, diagrams or log dumps in the description or in comments.
- Use fictional data only, never real customer data.

Never commit pull-request screenshots or demo videos to this repository (enforced by `tests/pr-screenshot-dir.unit.test.ts` and the `Repository weight` check); keep local captures in `.context/pr-screenshots/`. Only when publishing an artifact fails (the extension is missing or the preview is not enabled for the account), fall back to [Cap-go/pr-screenshots](https://github.com/Cap-go/pr-screenshots): store files under `capgo.app/<pr-number>/<file>` (images, videos, PDF, HTML, Markdown, and `.txt`/`.log`/`.csv`/`.json` for perf logs and benchmark data), upload with `bun scripts/upload-pr-screenshots.ts <pr-number> <files...>`, embed the SHA-pinned URL `https://raw.githubusercontent.com/Cap-go/pr-screenshots/<commit-sha>/capgo.app/<pr-number>/<file>` in the description, never overwrite an embedded file, and say in the PR that the fallback was used.
