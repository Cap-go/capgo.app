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
- Idempotent: each chunk claims `.files-bandwidth-done/<sha256 of its RayIDs>`
  in the bucket with a create-only put before it writes. A queue retry, a
  duplicate notification or a Logpush file pushed twice writes nothing the
  second time. Claims expire with the bucket lifecycle (7 days).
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

`FILES_BANDWIDTH_SOURCE` on the files worker decides who counts:

| Value     | Files handler                                                        | Logpush replay      |
| --------- | -------------------------------------------------------------------- | ------------------- |
| `request` | counts the reads it serves (cache misses only)                       | must not be running |
| `logpush` | writes nothing                                                       | counts every read   |
| unset     | `logpush` on Cloudflare Workers, `request` on Supabase / self-hosted |                     |

Every deployed files env pins `request` until the cutover. Both sources at once
would count cache misses twice, so:

1. `bun run files-bandwidth:setup --resources-only`.
2. Merge and deploy the plugin worker (EU) carrying the new bindings.
3. `bun run files-bandwidth:setup`, then once more with
   `ZONE_NAME=usecapgo.com`. Counting starts here. Check the plugin worker
   logs for `files bandwidth file queued` and that `capgo-files-bandwidth-dlq`
   stays empty.
4. Right after, set `FILES_BANDWIDTH_SOURCE` to `logpush` in the `prod` env of
   `cloudflare_workers/files/wrangler.jsonc` and deploy the files worker. Until
   it is live, cache misses are counted twice (about 0.7% of reads).
5. Compare `sum(double1 * _sample_interval)` of `bandwidth_usage` per day with
   the zone's `EdgeResponseBodyBytes` for the file paths (GraphQL
   `httpRequestsAdaptiveGroups`): they should match within a few percent.

Rollback, in this order, so no download is counted by both paths:

1. Pause the `capgo-files-bandwidth` Logpush job (`enabled: false`) on **both**
   zones, `capgo.app` and `usecapgo.com`. From here on, no new file reaches the
   replay. Downloads until step 2 is live are not counted at all, which is the
   safe side.
2. Set `FILES_BANDWIDTH_SOURCE` back to `request` and deploy the files worker.
3. Leave the consumers attached until the `capgo-files-bandwidth-files` and
   `capgo-files-bandwidth-replay` queues are empty: their backlog only holds
   downloads from before step 1, which request accounting never counted.

Never detach the consumers while either job is still pushing: the queues keep
messages for days, and replaying them after a rollback would count those
downloads a second time.

To re-enable after a rollback, purge both queues and wait until they are empty
before running the cutover again, whatever the age of what they hold.
