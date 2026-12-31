# Cloudflare Snippets deployment

All four production snippets on `capgo.app` are managed by the catalog in
`scripts/snippet/catalog.ts`:

| Snippet | Source |
| --- | --- |
| `plugin_load_balancer` | `cloudflare_workers/snippet/index.js` |
| `legacy_cli_manifest_warning` | `cloudflare_workers/legacy_cli_manifest_warning/index.js` |
| `inbox_message` | `cloudflare_workers/inbox_message/index.js` |
| `files_edge_cache` | `cloudflare_workers/files_edge_cache/index.js` |

The two existing compatibility snippet sources match the deployed behavior. The
load balancer builds from the existing readable source, including the cache
isolation checks for responses served from KV.

## Release path

After merge to `main`, the normal release test gate creates a stable `capgo-*`
tag. The **Deploy Cloudflare snippets** job in `build_and_deploy.yml` checks out
that release's resolved immutable SHA and runs after the database, API, files,
regional plugin and GoTrue jobs succeed (or are skipped because unchanged).

Every stable release reconciles the entire catalog, including releases that do
not touch snippet files. This also recovers a missed or partially failed snippet
rollout in the next release. Identical modules are skipped. Each module is built
from source, minified to ESM, checked against the 32 KiB limit, uploaded, and read
back to verify its exact content. The uploader stops on an API error or mismatch;
it does not hide partial failures. Re-run **all jobs** of the appropriate release
workflow to retry, following the repository's deployment retry contract.

The job uses the existing `CLOUDFLARE_API_TOKEN` repository secret. That Cloudflare
token needs **Zone → Snippets → Edit** for `capgo.app`. Snippet deployment needs
no production database inventory or Supabase credential. No new secret or
third-party deployment action is required. Builds use Bun without installing
project dependencies.

After the snippets deploy, the **Smoke test files routing** job runs
`bun scripts/smoke-files-routing.ts`. It reads the first bytes of a real demo app
bundle through `plugin.capgo.app` and `updater.capgo.com.cn`, and fails the run
unless `capgo_files-prod` serves it (200 or 206) twice in a row. It is read-only,
needs no secret and does not roll anything back.

The bundle path is fixed in the script. That bundle has outlived the app's
retention, most likely because a channel points at it. If it is ever deleted, the
job fails on every release until the path is updated.

`plugin.capgo.app` has its own files Worker route; `updater.capgo.com.cn` needs the
snippet's `/files` rewrite. That host is selected by the owned rule
(`scripts/snippet/owned-expression.ts`), so the check covers the rewrite customer
custom domains also use, but not the rule that selects those domains
(`scripts/snippet/custom-domains.ts`).

## New snippets

A catalog snippet that declares a `rule` may be new: the release uploads it,
then creates its routing rule **disabled** (also on a rerun, when an earlier
attempt uploaded the snippet but failed before writing its rule). Enable it in the dashboard (or with
the snippet rules API) once it is live; later releases keep `enabled` as it is
live and only set the rule's name and expression. A new snippet without a
catalog rule, or a live snippet missing from the catalog, still stops the
deployment before any write.

## `sb.capgo.app` never reaches Supabase

`sb.capgo.app` was the hosted Supabase project's address. Nothing in Capgo Cloud
uses that project any more, and the project can be deleted: the
`legacy_cli_manifest_warning` rule selects every request on the host
(`http.host eq "sb.capgo.app"`), and the snippet either answers it or sends it to
our Workers. Nothing falls through to the Supabase origin:

- `/functions/v1/*` goes to the Workers (below), for released CLIs, old plugin
  clients and legacy trigger callers.
- `/rest/v1/*` from CLIs older than 8.90.1 goes to the API; every other PostgREST
  call, secret key included, gets a 403 (below).
- `/auth/v1/*` goes to our GoTrue through the API auth relay. GoTrue's public URL
  (`API_EXTERNAL_URL`) is still `https://sb.capgo.app/auth/v1`, because the SAML
  entity ID and ACS URL in our SSO customers' IdPs use it
  (`docs/gotrue-cloudflare.md`).
- Anything else (`/storage/v1`, `/realtime/v1`, `/`, ...) gets a JSON 404 telling
  the user to upgrade the CLI.

The DNS record only has to stay proxied: no request is sent to its origin, so it
can point at a dummy origin once the Supabase project is gone.

The deployer verifies the rule's expression, not that Cloudflare serves it, and
it keeps a rule's `enabled` state (a missing rule is recreated disabled). Before
deleting the Supabase project or repointing the record, check the live host:

```sh
curl -sI https://sb.capgo.app/storage/v1/object/public/x | grep -iE '^(HTTP|x-capgo-snippet)'
# expect: HTTP/2 404 and x-capgo-snippet: legacy
curl -s https://sb.capgo.app/auth/v1/health   # expect our GoTrue's version
```

After that, never roll the catalog or the snippet back to a release before this
host-wide rule: older versions pass unmatched paths to the Supabase origin.

Once the Supabase project is gone, this rule is the only route for Auth links,
SAML callbacks and legacy clients on the host. If it is ever found disabled or
missing, a release alone does not repair it:

1. Re-run **all jobs** of the latest stable release (or the snippet deploy job),
   whether the rule is missing or only disabled: it recreates a missing rule from
   the catalog, disabled, and resets an existing rule's expression to the
   catalog's (it never changes `enabled`).
2. Check the rule's expression is `(http.host eq "sb.capgo.app")`, then enable it
   in the dashboard or with the snippet rules API.
3. Keep the DNS record proxied, and run the two checks above again before calling
   the incident resolved.

## Edge Functions redirected to Cloudflare Workers

Capgo Cloud no longer deploys Supabase Edge Functions. On `sb.capgo.app`,
`legacy_cli_manifest_warning` takes every `/functions/v1/*` request and forwards
it to the matching Cloudflare Worker (mirroring `selfhost/capgo-proxy/Caddyfile`):

- `/updates`, `/stats`, `/channel_self`, and `/updates_debug` (rewritten to
  `/updates`) go to `plugin.capgo.app`.
- `/files`, `/private/files`, and `/private/download_link` go to
  `files.capgo.app`.
- `/private/upload_link` answers `410` (`legacy_cli_unsupported`).
- Every other `/functions/v1/*` path (including `/triggers/*`, `/bundle`,
  `/channel`, `/private/*`, `/ok`) goes to `api.capgo.app`.

The Worker returns JSON for `GET /triggers/health`. The snippet translates
a healthy response to plain-text `OK` for `GET /functions/v1/triggers/health`
and passes failures through unchanged.

### Verify regional plugin routing after deployment

From a non-EU region, use a test app eligible for that region to compare
equivalent update checks at `sb.capgo.app/functions/v1/updates` and
`plugin.capgo.app/updates`. Use requests that reach the origin and confirm
in regional Worker logs which Worker handled each request. A successful
response alone cannot establish that the forwarded request went through
the load balancer. Investigate any mismatch before retiring the legacy route.

### Retiring the preprod triggers function

Preprod has a separate deployment and receives no traffic from the production
snippet. Before retiring its Edge Function, run `bun run deploy:cloudflare:api:preprod`
and confirm the deployed Worker has `QUEUE_DO_ROUTING=on`. Trace both
`updates_cache_purge` and `plugin_state_sync` from the preprod dispatcher through
`API_SELF` to successful handler completion. Verify the cache was purged and
the updated plugin state propagated. Keep the preprod function in place until
both paths are verified. Record the verified Worker version as a recovery target.

After retirement, roll back only to a version that routes both wakeups through
`API_SELF` with `QUEUE_DO_ROUTING=on`. If an older version is required, restore
and verify the preprod Edge receiver at the outbox URLs before switching.
If a rollback has already interrupted delivery, restore the verified Worker,
check dispatcher logs for failed sends and trigger fresh purge and state-sync
wakeups for affected apps. Claimed requests are not automatically retried.
Repeat both checks above before declaring recovery complete.

## PostgREST is closed to the public

No Capgo service calls hosted PostgREST any more. Two layers close it:

- On `sb.capgo.app`, `legacy_cli_manifest_warning` takes every `/rest/v1/*`
  request; none reaches Supabase, whatever the key. CLIs older than
  8.90.1 call PostgREST with supabase-js; their calls (the tables and RPCs in
  `backend/functions/_backend/utils/legacy_cli_rest_allowlist.ts`, with a Capgo
  API key in `capgkey` and no separate user bearer) go to
  `https://api.capgo.app/private/legacy_cli/rest/v1/...`. Anything else gets a
  PostgREST-shaped 403 that tells the user to upgrade the CLI.
- On the raw Supabase project host (`<project-ref>.supabase.co`), PostgREST's
  `db_pre_request` is `public.postgrest_pre_request()` (migration
  `20261204035438_close_public_postgrest.sql`), which refuses `anon` and
  `authenticated` with the same 403. It was turned on with
  `scripts/close-public-postgrest.sh` (release 31.1.12, 2026-12-16); the setting
  stays on the `authenticator` role. The release no longer runs the script: since
  the switch to PlanetScale, `DATABASE_URL_PROD` is not the database behind hosted
  PostgREST. Run the script by hand against the Supabase database if the
  setting is ever reset. Self-hosted
  installs only get the function, not the setting: they have no snippet in front
  of PostgREST.

The API route turns each PostgREST request into a console query, runs it as
`anon` with the CLI's `capgkey` header in `request.headers` (as PostgREST did),
and answers in the PostgREST wire format. The allowlist is every
`.from()` / `.rpc()` of the published CLIs 8.42.3 to 8.90.0;
`tests/legacy-cli-rest.unit.test.ts` checks that the snippet source lists the
same names, and its snippet tests cover the routing gate (allowlisted calls
with `capgkey` go to the API, everything else, secret key included, gets the 403).
`tests/cli-compat.test.ts` runs `MIN_CLI_VERSION` through a local proxy that
sends every `/rest/v1/*` call straight to the API route. That proxy does not
apply the snippet's header or allowlist checks: it proves the published CLI
works against the API route, not the production routing gate.

The raw host's layer can be reopened with
`ALTER ROLE authenticator RESET pgrst.db_pre_request; NOTIFY pgrst, 'reload config';`
until `scripts/close-public-postgrest.sh` is run again. `sb.capgo.app` has no
such switch: the snippet answers before Supabase could see the request, and it
must never pass anything to Supabase again.

## Files edge cache

`files_edge_cache` answers device bundle file reads (`GET
/files/read/attachments/...` on `files.capgo.app`, `api.capgo.app`,
`api.capgo.com.cn` and the regional `plugin.<region>.capgo.app` hosts, and
`GET /private/files/read/attachments/...` on `files.capgo.app`) from the data
center's cache, so a repeated read skips the files worker invocation. Each file
is stored once per data center, keyed by path and checksum `key` without
`device_id` or `sg`.

- Only the files worker decides what is shared, and it writes the copy
  itself into the zone cache the snippet reads. On a miss the snippet passes
  the read through with `x-capgo-files-snippet: 1`; the worker stores a plain
  full `GET` 200 of an app-scoped file with a known length (up to 500 MiB,
  30-day TTL: a file never changes at a given URL) for requests without an
  `Origin` header (native downloads;
  browser reads keep their per-origin CORS answer)
  (`backend/functions/_backend/files/files_edge_fill.ts`). Range reads, CLI
  checks, `nocache`, `HEAD` and uploads stream from the worker as before. A
  404 is kept for five minutes so device retries skip the worker.
- The snippet never holds a file: a hit streams from the cache, a miss
  streams from the worker. Files up to 8 MiB are teed while the device
  receives them; larger ones are stored first and streamed back from the
  copy, so worker memory stays flat.
- While the serving-region gate is enabled (`servingRegionReaderEpoch`), the
  worker stores nothing: every read reaches the ingress. Before enabling it,
  purge the `capgo-files-v1` tag so no earlier copy outlives the switch.
- Deleting a bundle queues a `files` scope purge of `capgo-files-v1-<app>`
  through `updates_cache_purge_pending`, so copies of that app are dropped in
  every data center. The 30-day TTL bounds anything else.
- Bandwidth is still counted: the zone Logpush job sees every eyeball request,
  whatever answers it (`docs/files-bandwidth-logpush.md`).
- `plugin.capgo.app` stays on `plugin_load_balancer`. Custom domains and
  `updater.capgo.com.cn` have no files Worker route, so that snippet sends their
  `/files` requests to `plugin.eu.capgo.app`.

## Custom-domain routing

All SaaS custom hostnames in the `capgo.app` zone, including manually configured
and future hostnames, serve the Live Updates API. This zone-wide product invariant
is required by the stable routing branch in `scripts/snippet/custom-domains.ts`.
Do not onboard unrelated SaaS applications to this zone without revisiting it.
The predicate selects foreign request hostnames, excluding `capgo.app`, all its
subdomains, `workers.dev` and its subdomains. Exclusions ignore case and trailing
DNS root dots using `lower(trim_end(http.host, "."))`. The native exclusions also keep
regional Worker subrequests from being selected again by the added branch.

The added branch matches only these paths:

- `/updates`, `/stats`, `/channel_self`, `/updates/manifest_size`
- `/plugin/updates`, `/plugin/stats`, `/plugin/channel_self`, `/plugin/updates/manifest_size`
- `/files` and `/files/*`, which the snippet forwards to `plugin.eu.capgo.app`
  because a custom hostname only routes to the plugin Worker (except
  `api.capgo.com.cn`, whose `/files*` has its own files Worker route)

The `/plugin/...` aliases and manifest-size endpoint are existing public Worker
routes. Only `/files/` is matched as a prefix. Trailing slashes and descendants of
the exact paths, health checks, serving-policy reads, cache-purge calls, auth, dashboard,
and internal API paths are excluded from the added branch. Query strings do not
change path matching. There is no method filter: POST, channel GET/PUT/DELETE,
HEAD and CORS OPTIONS reach the same snippet, and the Worker retains its existing
method validation.

Capgo-owned hosts and paths are `scripts/snippet/owned-expression.ts`. After
verifying every code upload, the normal release sets the enabled
`plugin_load_balancer` rule to exactly that expression followed by the stable
custom-domain predicate (`PLUGIN_ROUTING_EXPRESSION`). The rule never lists a
customer hostname: customer domains are created and removed in the console
(`public.org_custom_domains`), and the predicate routes all of them. Any other
live branch is removed on the next release. The deploy log counts removed
customer branches without printing them, and prints removed branches that only
name Capgo hosts so they can be added to `owned-expression.ts` if still needed.
A removed customer branch that matched more than the exact plugin paths stops
selecting the snippet for those other paths; they still reach the customer
domain's Worker route. A live expression that cannot be parsed is replaced.
The expression must fit Cloudflare's 4,096-character limit; a unit test checks
it. The read-only check reports current and planned expression character
counts and the limit, without printing the expression.

Subsequent releases skip the rule write when the live rule already matches the
repository expression, ignoring whitespace outside quoted strings.

The owned expression also routes direct calls to `plugin.eu.capgo.app` on the
plugin paths. Every request the snippet sends carries `x-capgo-snippet-forward`,
and that branch skips requests with the header, so the snippet's own forwards to
the EU worker never run it again. The code upload comes before the rule write in
the release, so the rule never sees a snippet that does not set the header. A
direct call keeps that worker first (fallbacks follow the device's region), and
its Cache API entries are shared with `plugin.capgo.app`.

Adding or removing a custom hostname needs no `snippet_rules` write and no snippet
release. The custom-domain API creates the SaaS hostname and its Worker route
synchronously. No customer hostname belongs in a `cloudflare.config.ts` route; a
unit test rejects one. The stable predicate does not provision DNS, TLS, hostnames
or Worker routes, and it does not authorize arbitrary hosts outside this zone.

### Release constraints

The Cloudflare rules API replaces the entire list. When the stable branch must be
installed or repaired, the release sends every current rule in its original
order, preserving descriptions and enablement and changing only the plugin
expression. It rechecks for concurrent changes immediately before the write and
reads back all rules afterward. These checks are **not compare-and-swap**: a
concurrent write between the final GET and PUT can still be overwritten, and
successful readback cannot detect a lost edit. Coordinate exclusive snippet-rule
editing during that release window. Domain creation/removal never writes this
list. There is no automatic rollback that could overwrite another edit.

Module uploads and the rules update are separate provider operations, not an
atomic transaction. Upload or readback failures can leave a partial release;
routing is updated only after all module content checks succeed. Existing
release gates, inventory checks and retry constraints still apply.

Cloudflare evaluates snippet rules in the serving zone against the original
request hostname and the URI path after URL normalization and URL Rewrite Rules.
With O2O, customer-zone settings apply first and
provider-zone settings second; `cf-connecting-o2o` is per-request behavior, not a
hostname ownership signal. The predicate does not depend on that header or a
CNAME target. This change does not alter O2O, DNS or Worker-route configuration.
Local expression and provider-fake tests do not prove live provider acceptance
or every O2O setup. Validate DNS-only and any supported O2O configuration with a
test hostname during the normal authorized rollout, including each endpoint and
channel method. No production probe or activation is part of this code change.

Capgo-owned hosts are committed in `scripts/snippet/owned-expression.ts`.
Customer hostname alternatives stay in memory for the rule write and must not
be copied to this public repository, artifacts, or CI logs. Output contains
counts, snippet names, and code hashes only. Provider error bodies are never logged.

Before uploading anything, the deployer verifies that the complete live snippet
inventory matches the catalog, every snippet has a routing rule, the plugin rule
is enabled and unique, and all live modules can be read. Other rules' disabled
states are preserved. Unexpected, missing, or
multi-module snippets fail preflight instead of being silently ignored or
clobbered. Reconcile deliberate dashboard/probe changes before the next release.

To add a new snippet, commit its source and catalog entry, provision its initial
snippet and scoped routing rule through the normal reviewed operational process,
and run the read-only check below before the release. GoTrue route activation is
a separate change; this PR does not route authentication traffic to GoTrue.

## Validation

```sh
bun run build:snippets
bunx vitest run tests/snippet-deployment.unit.test.ts tests/snippet-custom-domains.unit.test.ts tests/cloudflare-snippet.unit.test.ts
# Uses CLOUDFLARE_API_TOKEN:
# Reads production code and rules; reports the routing plan without changes.
bun run check:snippets:live
```

`bun run deploy:snippets` is the mutating CI entrypoint; do not run it locally to
bypass the release gate. The older `build:snippet` / `check:snippet` commands and
tracked `index.min.js` remain available for the load balancer's existing checks,
but CI deployment builds fresh code from source rather than uploading that file.

API reference: <https://developers.cloudflare.com/rules/snippets/create-api/>.
Rules semantics: [snippet evaluation](https://developers.cloudflare.com/rules/snippets/how-it-works/),
[operators](https://developers.cloudflare.com/ruleset-engine/rules-language/operators/),
[functions](https://developers.cloudflare.com/ruleset-engine/rules-language/functions/),
[original request hostname](https://developers.cloudflare.com/ruleset-engine/rules-language/fields/reference/http.host/),
[request path](https://developers.cloudflare.com/ruleset-engine/rules-language/fields/reference/http.request.uri.path/),
[execution order](https://developers.cloudflare.com/rules/snippets/#execution-order),
[incoming URL normalization](https://developers.cloudflare.com/rules/normalization/settings/),
[O2O](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/saas-customers/how-it-works/).
Primary documentation checked on 2026-11-18.
