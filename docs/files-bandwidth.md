# File download bandwidth

Bandwidth is an unlimited, display-only metric: it shows in the dashboards,
the statistics API and usage trends, and is never billed or limited. It
should cost as little as possible to collect.

## Source on the hosted deployment: zone HTTP analytics

The Workers cache answers almost every `/files/read` request before the files
handler runs, so counting downloads in the handler (`createStatsBandwidth` into
the Analytics Engine `bandwidth_usage` dataset) missed most of them (about 73%
of the bytes in Sep-Nov 2026). The Cloudflare zones' HTTP analytics see every
eyeball request, cache hit or not, so the hosted deployment reads bandwidth
there, in batches, with no per-request work at all:

```
cron_tasks 'zone_bandwidth' (hourly, minute 7)
  -> public.enqueue_zone_bandwidth_jobs()
  -> pgmq queue cron_bandwidth_zone: {date, apps: [{app_id, owner_org}] (<= 40 distinct apps)}
  -> cron_tasks 'zone_bandwidth_queue' -> queue_consumer
  -> triggers/cron_bandwidth_zone (API worker)
     GraphQL httpRequestsAdaptiveGroups alias batches (10 pairs/request) per zone
  -> daily_bandwidth (app_id, date, bandwidth): absolute value, overwritten
```

- `FILES_BANDWIDTH_ZONE_TAGS` (worker var, comma-separated zone tags) turns it
  on. It is set in the prod envs of the API worker (where the trigger runs),
  the files worker and every regional plugin worker, to capgo.app
  (`7fe39404d772c5a0b4444f5a0475a586`). When set:
  - the files worker and the plugin never call `createStatsBandwidth` (no
    Analytics Engine write, no database write);
  - `cron_stat_app` neither reads Analytics Engine bandwidth nor writes
    `daily_bandwidth` (MAU, version usage and storage are unchanged);
  - `cron_bandwidth_zone` fills `daily_bandwidth`.
- `FILES_BANDWIDTH_NEVER_LOWER_THROUGH` (worker var on `capgo_api-prod`,
  inclusive `YYYY-MM-DD` UTC date, currently `2027-01-05`) marks dates through
  that cutoff as partial (`complete: false`), so `cron_bandwidth_zone` writes
  with `neverLower: true` (`GREATEST`) instead of overwriting stored totals.
  Bump before merging if deploying after `2027-01-05`. This protects completed
  pre-cutover days and 90-day historical backfills after retiring `usecapgo.com`.
  Malformed non-empty values fail the job before querying GraphQL so a typo
  cannot silently overwrite data.
- Unset (self-hosted, Supabase functions, preprod, local), requests count
  bandwidth and `cron_stat_app` copies it to `daily_bandwidth` as before; the
  zone cron still runs but its trigger returns without work.
- Code: `backend/functions/_backend/utils/zoneBandwidth.ts` (query builders,
  parser, estimate), `triggers/cron_bandwidth_zone.ts`, migration
  `20261201120301_zone_bandwidth_cron.sql`.

### Token

The trigger authenticates with `CF_ZONE_ANALYTICS_TOKEN`, falling back to
`CF_ANALYTICS_TOKEN`. The token needs **Zone > Analytics > Read** on every configured zone
(the Analytics Engine SQL API permission of `CF_ANALYTICS_TOKEN` is not
enough). Without it, the GraphQL answer has no zone and the job fails and is
retried.

### What a job reads

For each (owner_org, app_id) pair, one aliased sub-query per zone over
`[date, date + 1 day)`:

- `requestSource: "eyeball"` (no worker subrequests), `GET`, status 200 or 206;
- path under `/files/read/attachments/`, `/private/files/read/attachments/`,
  `/files/upload/attachments/` or `/private/files/upload/attachments/`, then
  `orgs/<owner_org>/apps/<app_id>/`, with `_`, `%` and `\` escaped so the app ID
  matches exactly (the `_like` filter honours `\_`);
- not a `.preprod.` or `.dev.` host;
- path and method only: hosted plugin update bundle and manifest URLs omit
  `device_id` when zone analytics back bandwidth (`usesZoneBandwidth`)—console
  download links may still include it—so the query does not filter on
  `device_id`.

The bytes of an app and day are the sum over zones and owner orgs of
`edgeResponseBytes - 1,500 x requests`, never below zero, written to
`daily_bandwidth` per app_id.

### Schedule and limits

- Hourly, `enqueue_zone_bandwidth_jobs()` queues today (UTC) and, during hours
  0-2 UTC, yesterday too, so each day gets a final pass after it ends. A day
  that still has messages in the queue is skipped.
- Candidates of a day: every `(owner_org, app_id)` pair across `apps`,
  `deleted_apps`, and `transfer_history` whose app has a `daily_mau` or
  `daily_bandwidth` row that day or the day before.
- One message holds at most 40 distinct apps (`APPS_PER_REQUEST`) along with
  every `(owner_org, app_id)` pair for those apps (current, deleted, and
  former owners after transfers), so a job can contain more than 40 owner
  pairs. The trigger splits those pairs into GraphQL alias batches of 10 pairs
  (`GRAPHQL_ALIASES_PER_REQUEST`) per zone (`ceil(pairs / 10)` requests — 4
  for a 40-pair job), capped at 6 concurrent requests (`ZONE_GRAPHQL_MAX_OPEN`,
  4.5 s per-request timeout). A standard 40-pair job on one zone fits within
  the 15-second queue dispatch timeout (even on a cold isolate, which adds one
  retention-settings query per zone first); jobs with unusually large
  owner-pair fan-out can queue across multiple waves and hit the 15-second
  dispatch timeout (triggering the normal queue retry, up to 5 reads).
- `enqueue_zone_bandwidth_jobs()` serializes tail calculation with a
  transaction-scoped advisory lock and staggers message visibility at 2 per
  minute aligned to minute boundaries, matching `cron_tasks`
  `'zone_bandwidth_queue'` (`batch_size = 2`, where
  `wake_cron_bandwidth_zone_queue()` dispatches one consumer call and
  `queue_consumer.ts` caps `cron_bandwidth_zone` at 2 messages per run with
  concurrency 1). Explicit backfills tag payloads with `backfill: true` and
  append after overdue unread messages, parked unread messages, and delayed
  retries that still have more than 150 seconds remaining (so active 120-second
  consumer leases are never altered). Hourly runs (no arguments) append only
  behind non-backfill recent days (today/yesterday), currently visible
  messages, and previously read messages due within 150 seconds (imminent
  retries or active 120-second leases — capacity is reserved past them without
  altering their `vt`, so retries due within 150 seconds never release
  alongside two new hourly messages), while sliding future unread or
  delayed-retry (> 150s remaining) backfill messages forward so current-day
  `daily_bandwidth` keeps updating even when an explicit backfill is re-run,
  without exceeding 2 messages per minute. With one
  configured zone (`capgo.app`), 2 messages a minute issue 8 GraphQL data
  queries a minute (40 per 5 minutes) for standard 40-pair jobs — plus extra
  batches when apps have multiple owner pairs, cold-isolate settings queries,
  retries, or additional configured zones — staying well inside Cloudflare's
  300 queries per 5 minutes GraphQL rate limit, also during a backfill.
- A depleted GraphQL budget, an HTTP/GraphQL error, or a dispatch timeout
  fails the attempt: the queue retries the message (at most 5 reads, like
  every queue).
- Charts read `daily_bandwidth` through `get_app_metrics` and
  `get_total_metrics`, whose caches expire after 5 minutes: nothing to
  invalidate.

## History backfill

Zone analytics keep 90 days on capgo.app. To rebuild the
history (for instance right after the first deploy), run as `service_role`
or `postgres`:

```sql
SELECT public.enqueue_zone_bandwidth_jobs('2026-09-02', CURRENT_DATE);
```

It queues every day in `[p_from, p_to)`, clipped to the last 90 days, newest
first, and returns the number of messages. A day older than a zone's
retention is skipped for that zone only, and any day on or before
`FILES_BANDWIDTH_NEVER_LOWER_THROUGH` is treated as partial. When every zone
keeps the day and it is after the cutoff, the job overwrites it with its absolute
value (zero for a queried app without reads). When a zone has expired or the day
is on or before `FILES_BANDWIDTH_NEVER_LOWER_THROUGH`, the stored value is only
raised, never lowered, so usage from an expired or retired zone is not erased.
Cutover-day caveat: completed days prior to cutover (`< deploy date`) have
fixed `capgo.app` totals `<=` the stored combined total, so `GREATEST` preserves
them completely across backfills. On the cutover UTC day itself (and yesterday
if deployed during 00:00–02:59 UTC before yesterday's final pass), `GREATEST`
never lowers the stored row, but it does not add subsequent `capgo.app` growth
onto the pre-cutover `usecapgo.com` share: once `capgo.app`-only downloads pass
the last stored combined total, the pre-cutover `usecapgo.com` portion for that
single UTC day is replaced by the `capgo.app`-only total, and any `usecapgo.com`
downloads between the last pre-cutover hourly run and the deploy are not
fetched. This trade-off is deliberate so `usecapgo.com` is fully removed from
all Workers immediately (safe even if the `usecapgo.com` zone or token access
is deleted). Bump `FILES_BANDWIDTH_NEVER_LOWER_THROUGH` before merging if
deploying after `2027-01-05`, and keep it until at least 90 days after the
actual deploy date (e.g. `2027-04-05`) before removing it. Rollback note:
after removing `usecapgo.com` or revoking Analytics Read access to it, do not
roll `capgo_api-prod` back to a pre-retirement revision that still queries
`usecapgo.com` (or lacks `FILES_BANDWIDTH_NEVER_LOWER_THROUGH`); roll forward or
restore zone access first, and requeue any archived dates via
`enqueue_zone_bandwidth_jobs`. Running a backfill again is safe either way. At
2 messages a minute (120 messages an hour, up to 4,800 distinct apps an hour),
hourly runs go ahead of parked backfill messages, leaving `120 - hourly_messages`
backfill messages an hour during hours 03:00–23:59 UTC (hours 00:00–02:59 UTC
also queue yesterday). At 40 apps per message, a 90-day backfill drains in
roughly 3 days at 2,000 active apps (~70 backfill messages/h) and roughly 2–3
weeks at 4,000 active apps (~20 backfill messages/h);
`pgmq.metrics('cron_bandwidth_zone')` shows progress. Because Cloudflare zone
analytics keep 90 days and days are queued newest-first, a full 90-day backfill
taking ~2–3 weeks (~19 days at 4,000 active apps) lets the oldest ~15–20 days
expire from retention before their jobs run (stored values are never lowered, so
nothing is erased, but those expired days are not rebuilt); at ~4,800 active
apps (120 hourly messages/h), hourly runs consume the entire 2/min budget and
backfills make no progress. On large installs, backfill smaller date ranges (or
oldest-needed ranges first) rather than all 90 days in one call. Note also that
pre-migration backfill messages are not tagged with `backfill: true`, so
untagged messages for today or yesterday still draining at deploy time count as
hourly work until they drain; check `pgmq.metrics('cron_bandwidth_zone')` shows
no active backfill backlog before deploying.

## Accuracy

- `httpRequestsAdaptiveGroups` is sampled adaptively on busy zones: daily
  sums are estimates, typically within a few percent.
- The dataset has no body bytes: `edgeResponseBytes` includes the response
  headers, so 1,500 bytes per response are taken off (~1,460 measured on delta
  reads), which keeps the estimate on the low side.
- HEAD requests are not counted (no body).
- Days before the backfill window keep whatever was counted then (Analytics
  Engine, cache misses only from 2026-07-07).

Old Analytics Engine `bandwidth_usage` points stay readable by
`readBandwidthUsageCF` (self-hosted and history).
