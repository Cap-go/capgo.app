# File download bandwidth from Logpush

Bundle and manifest file download bandwidth (`bandwidth_usage` Analytics
Engine dataset) is counted from the `capgo.app` zone's HTTP request logs, not
in the files worker request path.

## Why

The files worker puts a Workers-cache-enabled `CachedFiles` entrypoint behind
an uncached ingress (`cloudflare_workers/files/wrangler.jsonc` `exports`). The
cache key strips `device_id` (`FILE_READ_TRACKING_QUERY_PARAMS`), so a cache
hit never runs the files handler, which was the only place that called
`createStatsBandwidth`. On 2026-11-26 the Workers cache answered 99.3% of file
reads (84.3M hits, 0.5M misses): the handler counted about 0.7% of the
downloads.

The zone logs see every eyeball request, whatever serves it. That includes
files served later straight from an R2 custom domain plus CDN cache, with no
worker.

## Pipeline

```
file read (/files/read/attachments/..., /private/files/read/attachments/...)
  -> zone Logpush job capgo-files-bandwidth (http_requests, 200/206, not a worker subrequest)
  -> R2 bucket capgo-files-bandwidth-logs
  -> object-create notification (.log.gz) -> queue capgo-files-bandwidth-files
  -> plugin worker capgo_plugin-eu-prod: sums EdgeResponseBodyBytes per (app_id, device_id),
     <= 200 sums per chunk -> queue capgo-files-bandwidth-replay
  -> plugin worker: one chunk per invocation -> BANDWIDTH_USAGE.writeDataPoint
```

- Code: `supabase/functions/_backend/plugin_runtime/utils/filesBandwidthReplay.ts`,
  routed by queue name in `cloudflare_workers/plugin/index.ts`.
- `app_id` comes from the path (`parseAppScopedAttachmentPath`), `device_id`
  from the `ClientRequestURI` query. Reads without a `device_id` are not
  billed, as before. Hosts under `.preprod.capgo.app` and `.dev.capgo.app` are
  ignored.
- At most once per chunk: each chunk creates
  `.files-bandwidth-done/<sha256 of its RayIDs>` with a create-only put whose
  value is a token unique to the delivery attempt, before it writes. Any claim
  that already exists, whoever wrote it, means duplicate: a queue retry, a
  duplicate notification or a Logpush file pushed twice writes nothing. R2 and
  Analytics Engine cannot be written atomically, so when the put response is
  lost and the immediate re-read does not show our token, the message is
  retried, finds the claim and writes nothing: that chunk is lost, never
  counted twice. Claims expire with the bucket lifecycle (7 days).
- Event time: Analytics Engine stamps a point when it is written, and the
  replay runs minutes to days after the download. Each point carries the UTC
  minute of its downloads in `double2` (unix seconds), so a billing cycle that
  starts at any second misplaces at most one minute of one device's reads; the handler writes its
  own write time there. `readBandwidthUsageCF` filters and groups on
  `double2`, and on `timestamp` for older points without it, so a replay that
  crosses midnight or a billing cycle bills the day of the download.
- Late replays across a cycle boundary: `cron_stat_app` only reads the
  current billing cycle, so a download from the last days of the previous
  cycle replayed after the cycle turned would never reach `daily_bandwidth`.
  A full (not `todayOnly`) refresh therefore also reads the
  `BANDWIDTH_LOOKBACK_DAYS` = 3 whole UTC days before the cycle's first day
  (`utils/daily_bandwidth.ts`) and upserts them with the same
  `(app_id, date)` upsert. Three days cover Logpush retrying a batch for up
  to a day, the queue retries and resumes, and a DLQ redrive. Each row is the
  whole day's total, so rewriting it is idempotent and never adds to the
  cycle: the cycle's first day and later stay with the cycle read, and the
  current cycle's totals do not change. Bytes arriving later than that stay
  in Analytics Engine only.
- Bounded: a Logpush file holds at most 50k lines; a replay invocation writes
  at most 200 data points (Analytics Engine allows 250). No database access,
  nothing on the device request path.

## Setup

Needs a Cloudflare API token with Logs Edit + Zone Read on the zone and
Account API Tokens Edit (see the script header for the full list). Every step
is skipped when it already exists. `--dry-run` prints the steps.

The plugin worker config (`prod_eu`) binds `FILES_BANDWIDTH_LOGS` and
`FILES_BANDWIDTH_REPLAY`, so its deploy fails until the bucket and queue
exist. The queue consumers must only be attached once that deploy is live: the
worker deployed before it would take the messages for snippet edge stats and
drop them. So the setup runs in two phases:

```sh
bun run files-bandwidth:setup --resources-only   # before the plugin EU deploy: bucket, lifecycle, queues, notification
bun run files-bandwidth:setup                    # after it: queue consumers + Logpush job on capgo.app
ZONE_NAME=usecapgo.com bun run files-bandwidth:setup   # api.usecapgo.com/files is on that zone
```

## Cutover

One instant, `FILES_BANDWIDTH_LOGPUSH_FROM` (ISO 8601 with a time zone, or
unix seconds), set to the same value on both workers, decides who counts each
download (`plugin_runtime/utils/filesBandwidthCutover.ts`):

|                             | Files worker handler          | Logpush replay (plugin worker)                    |
| --------------------------- | ----------------------------- | ------------------------------------------------- |
| download before the instant | counts it (cache misses only) | ignores it                                        |
| download at or after it     | ignores it                    | counts it (`EdgeStartTimestamp`)                  |
| unset or invalid            | counts everything             | counts nothing, leaves the files to the lifecycle |

The edge start of a request always precedes the handler's clock, so a download
in the milliseconds around the instant can be missed but never counted twice.
Supabase functions and self-hosted installs leave it unset and keep counting in
the handler.

1. `bun run files-bandwidth:setup --resources-only`.
2. Merge, then deploy the plugin worker (EU) carrying the new bindings and the
   files worker from this release, still without the instant. From then on
   every handler point is tagged `blob2 = 'request'`, so a later overlap can
   be told apart from the replay's `'logpush'` points.
3. `bun run files-bandwidth:setup`, then once more with
   `ZONE_NAME=usecapgo.com`. The job pushes and the replay reads the files,
   but counts nothing yet. Check the plugin worker logs for
   `files bandwidth file queued` with `beforeCutover` lines once step 4 is
   live, and that `capgo-files-bandwidth-dlq` stays empty.
4. Pick an instant at least an hour ahead, for example
   `2026-12-01T00:00:00Z`. Set `FILES_BANDWIDTH_LOGPUSH_FROM` to it in the
   `vars` of `env.prod_eu` in `cloudflare_workers/plugin/wrangler.jsonc` and of
   `env.prod` in `cloudflare_workers/files/wrangler.jsonc`, in one PR. Deploy
   the **files worker first** and confirm it is live, then the plugin worker,
   both before the instant. The order matters:
   - A plugin worker deployed late only misses the downloads between the
     instant and its deploy (the files worker already stopped counting them).
   - A files worker still without the setting after the instant keeps counting
     every read its handler serves, and the replay counts the same reads: those
     cache misses would be counted twice. Never deploy the plugin worker with
     the instant until the files worker carrying it is live.
   - If the files worker cannot be deployed before the instant, do not deploy
     the plugin worker: pick a new instant and start step 4 again.
   - If a double count happened anyway, its window is known: from the instant
     to the files worker deploy. Analytics Engine points cannot be deleted, so
     correct the totals instead. Sum the handler's points for that window
     (any `blob2` other than `'logpush'`: this PR's handler writes `'request'`,
     and builds before it wrote no `blob2`) per app, subtract them from the affected
     apps' daily bandwidth before the billing run uses those days, and record
     the adjustment.
5. After a day, compare the replay's own points with the same traffic on the
   zone side. Analytics Engine points carry no path, so the comparison picks
   the population by writer instead:
   - Analytics Engine: `sum(double1 * _sample_interval)` of `bandwidth_usage`
     `WHERE blob2 = 'logpush'`, by event day (`double2`). This leaves out the
     handler's points (`blob2 = 'request'`: upload-route GETs, Supabase and
     self-hosted reads), which Logpush never ships.
   - Zone: `edgeResponseBytes` of `httpRequestsAdaptiveGroups` with the repair
     script's billable filters (`billableReadFilter`) and **only the read
     prefixes** (`FILES_BANDWIDTH_READ_PREFIXES`), for edge starts at or after
     FROM. The dataset has no body bytes: `edgeResponseBytes` includes the
     headers, so subtract the repair script's allowance (1,500 bytes per
     response, `count * 1500`). Its `device_id` filter is an approximation
     of the replay's rule (see the residual differences under "Historical
     repair"): it can take in whitespace-only or over-128-character values the
     replay rejects, so the two populations are close but not an exact match
     (0 such requests over 2026-09-01 to 2026-11-28).
     With the subtraction they should match within a few percent **when
     response bodies are large compared with headers**, as bundle zips are.
     Headers measured ~1,460 bytes, so the allowance leaves about 40 bytes of
     error per response: about 4% on a 1,000-byte delta file and 40% on a
     100-byte one. A day dominated by small delta files can differ by more than
     a few percent without any counting fault. Without the subtraction the zone
     side is higher still.

Rollback: never move or remove `FILES_BANDWIDTH_LOGPUSH_FROM`. Log files
still queued or delivered late hold downloads that only the replay counts, and
a moved or missing FROM would drop them. Instead:

1. Pick a rollback instant a little ahead of now and set
   `FILES_BANDWIDTH_LOGPUSH_UNTIL` to it on both workers, keeping FROM, then
   deploy both before it (order does not matter here). The replay keeps
   counting every line with an edge start in `[FROM, UNTIL)`, however late
   Logpush delivers it, and ignores newer ones. The handler counts again, for
   cache misses only, for reads that start ten minutes after UNTIL
   (`FILES_BANDWIDTH_UNTIL_GRACE_MS`). Cache hits stay uncounted after UNTIL,
   as before this pipeline: a rollback goes back to counting only cache
   misses. Those were about 0.7% of file **reads** (by request count) on
   2026-11-26, not 0.7% of bandwidth: misses are mostly large zips, so by
   **bytes** the handler recorded about 27% of file download bandwidth (73%
   missing) over 2026-09-01 to 2026-11-28, per the historical dry run. That
   73% is a historical estimate for those months, not a forecast: after a
   rollback the uncounted share depends on the cache hit ratio and the mix
   of download sizes at the time.
   It judges a read by when it started in the worker, not when its bytes were
   sent, and a worker start follows the edge start by the dispatch delay only
   (milliseconds), so a read that started at the edge before UNTIL is the
   replay's alone; those ten minutes can only be missed, never counted twice.
   **Assumption, not an enforced bound:** "never counted twice" holds only
   while the edge-to-worker dispatch delay stays below ten minutes. Nothing
   in the code measures or enforces it; a read dispatched more than ten
   minutes after its edge start, across UNTIL, would be counted by both.
2. Leave the Logpush job on both zones (`capgo.app` and `usecapgo.com`)
   running for at least a day after UNTIL so late files for the window arrive,
   then pause it (`enabled: false`). Keep the consumers attached until
   `capgo-files-bandwidth-files`, `capgo-files-bandwidth-replay` and
   `capgo-files-bandwidth-dlq` are empty, redriving dead-lettered messages.
   Never purge them.

To re-enable, first prove that every file of the old window was replayed,
because a new FROM would filter a late old file against the new window and
then delete it:

1. Keep the job paused (step 2 of the rollback paused it at least a day after
   UNTIL). The wait does not prove that every old-window file arrived: a
   batch can still be retried, delivered late or dropped. Only the checks
   below can show the old window is complete, and when they cannot, keep the
   old window.
2. Check both jobs' delivery health on `capgo.app` and `usecapgo.com`:
   - `GET /zones/<zone>/logpush/jobs/<id>`: `last_complete` must be later
     than UNTIL and `last_error` must be empty or older than UNTIL. These two
     fields are not enough on their own: `last_error` is cleared by the next
     successful upload, and `last_complete` only dates the latest success, not
     that every earlier batch arrived.
   - The Logpush health history (dashboard **Logpush > Health**, or the
     `logpushHealthAdaptiveGroups` GraphQL dataset;
     <https://developers.cloudflare.com/logs/logpush/logpush-health/>) over
     the whole old window, from FROM to a day after UNTIL: **no failed
     uploads and no dropped log lines** (a failed batch is dropped for good,
     for example `1201 FlushMaxLag`). Retries are fine only if every retried
     batch later succeeded. The history keeps 30 days: run this check before
     it ages out, and for an older window treat completeness as unknown.
   - If completeness is uncertain for any reason (a failure, a drop, a gap in
     the history, a window older than the history), keep the old window:
     never replace FROM. Leave the replay on the old `[FROM, UNTIL)` window
     and keep counting in the handler.
3. Check that the `capgo-files-bandwidth-logs` bucket holds no `.log.gz`
   object (only `.files-bandwidth-progress/` and `.files-bandwidth-done/` keys may remain), and that the files,
   replay and DLQ queues are empty. A remaining log object means an old file
   was never replayed: let it finish (or redrive it) before going on.
4. Only then set a new FROM ahead of now and remove UNTIL, on both workers,
   deploying the files worker first as in step 4; then re-enable the job on
   both zones and confirm delivery (`files bandwidth file queued` in the
   plugin worker logs). The new FROM must be after the old UNTIL plus ten
   minutes.

## Historical repair

**Dashboard only, not billed (owner decision, 2026-11-29).** The repaired
history shows in dashboards, usage trends and the statistics API. It never
feeds plan-limit checks, usage notices, overage, credits or any billing
calculation, for past or current cycles: `daily_bandwidth` keeps exactly
what Analytics Engine / Logpush counted.

| Reader of `daily_bandwidth`                                                                                                                            | Side                                                                                                                                                                                                                         | Repair                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `calculate_org_metrics_cache_entry` (and `seed_org_metrics_cache`) -> `get_total_metrics`, `get_plan_usage_percent_detailed`, `get_plan_usage_and_fit` | billing and limits: plan checks and `*_exceeded` flags (`cron_stat_org`), overage and credits (`apply_usage_overage`), usage emails (`cron_email`), Stripe sync, the Usage settings page, the admin dashboard's plan figures | ignored                                         |
| `seed_get_app_metrics_caches` -> `get_app_metrics` (and `get_global_metrics`)                                                                          | display: console charts (`/statistics`, dashboard Usage), statistics API                                                                                                                                                     | `GREATEST(daily_bandwidth, repaired_bandwidth)` |
| `delete_old_deleted_apps`, app delete, demo reset                                                                                                      | maintenance                                                                                                                                                                                                                  | purged with `daily_bandwidth`                   |

Owner scope: the storage path names the org (`orgs/<owner_org>/apps/<app_id>/`),
so the repair is reconstructed per (owner_org, app_id) pair with the exact
org in each pattern, and each row is stored under that org (`owner_org`,
part of the key) only if the pair still exists in `apps` or `deleted_apps`.
The display read filters on it like `daily_storage_hourly`. An app_id
deleted and recreated by another org, before or after the apply, keeps each
org's reads with that org: the new owner never sees the former owner's
repair, and the former owner keeps its own on its deleted app.

Retention: `daily_bandwidth_adjustment` rows are purged wherever
`daily_bandwidth` rows are. `delete_old_deleted_apps` is the only purge of
`daily_bandwidth`: app delete and demo reset keep usage rows through
`deleted_apps` for 35 days (`docs/billing-usage-retention.md`), then that
function removes both tables' rows for the purged app IDs.

The admin dashboard (Cap-go/capgo_admin_dashboard) does not read
`daily_bandwidth`: its bandwidth trend reads Analytics Engine
`bandwidth_usage` directly and its plan figures come from
`get_total_metrics` / `get_plan_usage_percent_detailed`. It shows no repair.

Affected period: from 2026-07-07 (commit 34133f01cf, PR #2624, Workers Cache
enabled on the files worker) to the Logpush cutover. In that period
`daily_bandwidth` holds only what the files handler counted, the Workers cache
misses.

Recoverable window: the last 89 whole days. The authoritative record is the
zone HTTP analytics (GraphQL `httpRequestsAdaptiveGroups`). On `capgo.app` it
keeps 90 days (`settings.notOlderThan` = 7,776,000 s) and answers at most 32
days per query; on `usecapgo.com` (`api.usecapgo.com/files`) only 31 days, 30
per query, and its plan cannot filter on the query string, so `device_id`
cannot be checked there: the script reports that zone's file reads as
`unverifiableRequests` / `unverifiableEdgeBytes` and never applies them (the
dry run of 2026-11-29 found none). The script reads each zone's settings and
clips to them. Days from
2026-07-07 to 90 days before the run cannot be rebuilt from it (and
`usecapgo.com` days older than 31 days). No other kept record holds them:

- The `capgo-snippet-edge-stats` Logpush job only ships `/updates` and
  `/stats` lines, never `/files`.
- Analytics Engine `bandwidth_usage` only has what the handler wrote, and
  keeps 90 days too.
- The zone also has a disabled Cloudflare-managed `http_requests` Logpush job
  (`cloudflare-managed-c8907124`, all fields including
  `EdgeResponseBodyBytes`). If it ever ran in that period and its destination
  kept the files, they would be an exact source for the older days; that is
  for the account owner to check.

`scripts/repair-files-bandwidth-history.ts` rebuilds each app's day from the
zone analytics and compares it with `daily_bandwidth`:

- Reads: only what the replay would bill (`parseFilesBandwidthLine`):
  eyeball requests, status 200 or 206, a parameter named exactly
  `device_id` (after `?` or `&`) with a non-empty value,
  hosts outside `FILES_BANDWIDTH_EXCLUDED_HOST_SUFFIXES` (preprod and dev),
  GET only (a HEAD has no body), and paths under `REPAIR_PATH_PREFIXES`
  followed by `orgs/<org>/apps/<app_id>/`. Those are the replay's read
  prefixes **and the upload route** (`/files/upload/attachments/`,
  `/private/files/upload/attachments/`), which also serves a GET that the
  handler counts at all times. The repaired total is the whole day the
  handler would have counted: with read bytes only, the displayed
  `GREATEST` would hide upload-route bytes Analytics Engine already holds. Analytics Engine points carry no
  path, so "recorded upload bytes" cannot be added back separately; the zone
  sees those GETs with the same predicates, so they are reconstructed
  instead (on 2026-11-27 there were none). Summed per UTC day, one aliased
  sub-query per (owner*org, app_id) pair (40 per request). Pairs come from
  every live and deleted owner (`apps`, `deleted_apps`) of the app IDs with
  usage in `daily_bandwidth` or `daily_mau` in the window; zone reads of
  other apps or orgs are reported as `unattributed`. The app ID is matched exactly: `*`and`%`are
escaped in the`LIKE` pattern (`\_`, which the GraphQL filter honours), so
`com.example.a_b`never takes the reads of`com.example.aXb`. The org
segment is the pair's exact `owner_org`, not a wildcard, so the app ID
only matches where `parseAppScopedAttachmentPath`reads it (a file named`assets/apps/<other app>/main.js` is never counted for the other app), and
  one org's paths never count for another org.
- Not recoverable, so never applied: reads the dataset cannot attribute or
  check the way the replay does. That covers base64 TUS upload IDs and
  percent-encoded app IDs in the path (the replay decodes them, a `LIKE`
  cannot). Unattributed bytes are only reported (`unattributed`), never
  added to an app.
- Where the repair's `device_id` filter (`DEVICE_ID_QUERY_FILTER`) still
  differs from the replay's `deviceIdOfRequestUri` (the first `device_id`,
  trimmed, 1 to 128 characters). The owner should read these before
  approving an apply. Measured on `capgo.app` file reads (GET 200/206) over
  the whole repair window, 2026-09-01 to 2026-11-28, 3.59 billion requests:
  - Counted by the repair, refused by the replay: a whitespace-only value
    (`+`, `%20` or `%09` right after `device_id=`): **0 requests**; a value
    longer than 128 characters: **0 requests** (at least 129 characters
    after `device_id=`, an upper bound).
  - Excluded by the repair, accepted by the replay: a non-empty first value
    followed by an empty one (`?device_id=x&device_id=&a=1`, caught by the
    second `notlike`): **0 requests**.
  - Same result on both sides: an empty first value followed by a non-empty
    one (`?device_id=&device_id=x`) is excluded by the first `notlike`, and
    the replay refuses it too (it reads the first, empty, value).
  - Host case: the replay lowercases hosts, the `notlike` host filter does
    not; zone analytics hosts are lowercase in practice.
    Parameters that only end in `device_id` (`notdevice_id=`) and empty values
    are excluded on both sides. The plugin always sends a UUID, so the
    remaining cases need a hand-made URL.
- Bytes: the dataset has no body bytes, only `edgeResponseBytes` (headers
  included). The script takes 1,500 bytes per response off (measured ~1,460 on
  delta reads), so the estimate stays on the low side. Zone analytics are
  adaptively sampled: totals are estimates.
- Output: `tmp/files_bandwidth_repair.{json,csv}` (per app and day:
  owner_org, requests, edge bytes, reconstructed, recorded, floor, missing) and
  a summary without app IDs. The dry run only reads, in a `BEGIN READ ONLY`
  transaction.
- Window end: today (exclusive), and never the Logpush cutover day or later
  (`--logpush-from` or `FILES_BANDWIDTH_LOGPUSH_FROM`): from the cutover the
  replay counts every read.

Apply writes **only** `daily_bandwidth_adjustment`, never `daily_bandwidth`.
It still needs the owner's approval of the dry-run report, since it changes
what customers see in their dashboards:

1. Deploy the migration `daily_bandwidth_adjustment`: the table and the new
   `seed_get_app_metrics_caches`, the one reader that shows it. The script
   refuses to apply while the table is missing.
2. Run the dry run and have the owner approve the summary.
3. Apply with the confirmation the dry run printed. It binds the exact write
   set, `apply-<rows>-<hash>`: the row count and the first 12 hex characters
   of SHA-256 over every written `(app_id, date, repaired_bandwidth)`, sorted.
   Another per-app or per-day allocation with the same totals gives another
   token, so a changed report needs a new approval:

   ```sh
   FILES_BANDWIDTH_REPAIR_CONFIRM=apply-<rows>-<hash> \
     bun scripts/repair-files-bandwidth-history.ts --apply --env-file=internal/cloudflare/.env.prod
   ```

   In one transaction it stores each written day's reconstructed total in
   `daily_bandwidth_adjustment.repaired_bandwidth` and drops the chart
   cache (`app_metrics_cache`) of the apps' orgs. Dashboards then show the
   larger of the counted day and the repaired total; billing reads are
   unchanged.
   - A repaired total is stored for every day whose reconstruction is above
     the stored one, also a day that already shows more (`floorOnlyRows`),
     so a later, lower counted value cannot drop the dashboard below it.
   - Reapplying keeps the larger value (`GREATEST`), so repeated applies
     converge, also with a lower reconstruction (another `--header-bytes`);
     after an apply a rerun finds nothing to write.
   - No locks: `cron_stat_app` writes `daily_bandwidth` with a plain upsert
     and never reads the repair, and the display read takes the larger of
     the two at read time, so a refresh and an apply cannot overwrite or
     wait on each other.

- Upload-route GETs with a base64 TUS upload ID instead of an `orgs/...`
  path cannot be attributed by the `LIKE` patterns. Measured over the whole
  window: **0** upload-route GETs at all (0 with a non-`orgs/` id). A miss
  could only leave a dashboard day under-repaired, never touch billing.
- Each report also prints, for that exact run, the `device_id` cases the
  filter cannot match to the replay (`coverage.<zone>.deviceIdResiduals`:
  `whitespace`, `over128`, `laterEmpty`, totals only), on every window,
  also one where the `device_id` filter matched nothing. `whitespace` covers
  every character the replay's `trim()` removes (`TRIM_WHITESPACE`), as `+`,
  percent-encoded UTF-8 in every hex case combination (the zone `LIKE` is
  case-sensitive, checked live) or raw.

Dry run of 2026-11-29, with the read and upload routes, GET only
(aggregates only, the repo is public): 89 days (2026-09-01 to 2026-11-28)
recoverable; 2,232 apps with billable reads, 2,154 of them shown higher.
Reconstructed 448.7 TB against 122.3 TB recorded, so 328.0 TB (73%) was
never counted; the largest single app accounts for 81.2 TB of it. These
totals are display only: no invoice, limit or credit changes. An apply
would write 51,260 app days to `daily_bandwidth_adjustment`: 45,613 shown
higher and 5,647 whose repaired total is only stored. Unattributed reads: 0. `usecapgo.com` had no file reads in its 31
days.
