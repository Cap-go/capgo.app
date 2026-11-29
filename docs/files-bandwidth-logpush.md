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
5. After a day, compare `sum(double1 * _sample_interval)` of `bandwidth_usage`
   with the zone's `EdgeResponseBodyBytes` for the file paths (GraphQL
   `httpRequestsAdaptiveGroups`): they should match within a few percent.

Rollback: never move or remove `FILES_BANDWIDTH_LOGPUSH_FROM`. Log files
still queued or delivered late hold downloads that only the replay counts, and
a moved or missing FROM would drop them. Instead:

1. Pick a rollback instant a little ahead of now and set
   `FILES_BANDWIDTH_LOGPUSH_UNTIL` to it on both workers, keeping FROM, then
   deploy both before it (order does not matter here). The replay keeps
   counting every line with an edge start in `[FROM, UNTIL)`, however late
   Logpush delivers it, and ignores newer ones. The handler counts again for
   reads that start ten minutes after UNTIL (`FILES_BANDWIDTH_UNTIL_GRACE_MS`).
   It judges a read by when it started in the worker, not when its bytes were
   sent, and a worker start follows the edge start by the dispatch delay only
   (milliseconds), so a read that started at the edge before UNTIL is the
   replay's alone; those ten minutes can only be missed, never counted twice.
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
   UNTIL, so no old-window file can still arrive).
2. Check both jobs' delivery health (`GET
/zones/<zone>/logpush/jobs/<id>` on `capgo.app` and `usecapgo.com`):
   `last_complete` must be later than UNTIL and `last_error` must be empty or
   older than UNTIL. Logpush retries failed batches and can drop one it cannot
   deliver; an error after UNTIL means an old-window batch may be missing, so
   keep the old window (do not replace FROM) until it is understood.
3. Check that the `capgo-files-bandwidth-logs` bucket holds no `.log.gz`
   object (only `.files-bandwidth-progress/` and `.files-bandwidth-done/` keys may remain), and that the files,
   replay and DLQ queues are empty. A remaining log object means an old file
   was never replayed: let it finish (or redrive it) before going on.
4. Only then set a new FROM ahead of now and remove UNTIL, on both workers,
   deploying the files worker first as in step 4; then re-enable the job on
   both zones and confirm delivery (`files bandwidth file queued` in the
   plugin worker logs). The new FROM must be after the old UNTIL plus ten
   minutes.
