# Durable Objects: runaway and silent billing

Read this before you change any Durable Object (DO) class, or any code a DO runs.
That includes every `/triggers/*` handler that a queue can run, because the queue
DOs run those handlers inside a DO.

A mistake here does not fail a test. It shows up as a bill: thousands of objects
that each stay billed for a minute or more, every hour, until someone notices.

## Why a DO is different from a Worker request

When a normal Worker request ends, Cloudflare cleans up for you. It waits for
`waitUntil` work (about 30 s), then drops every pending timer and closes every
socket.

A DO has no such end. It is billed for wall-clock time (128 MB per object) for
as long as **anything** is still pending:

| Pending thing                                                          | How long it keeps the object billed                                                                                                                                                                    |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| an uncleared `setTimeout`                                              | until it fires                                                                                                                                                                                         |
| an `AbortSignal.timeout(ms)` passed to a `fetch` that already finished | until it fires (the timer outlives the fetch)                                                                                                                                                          |
| a `waitUntil` / `backgroundTask()` promise                             | until it settles                                                                                                                                                                                       |
| an open TCP socket, including a Hyperdrive `pg` client                 | up to 15 minutes per connection                                                                                                                                                                        |
| an alarm that re-arms itself                                           | it wakes again and again until something stops it. A short interval (the dispatcher's 1 s) keeps it billed nearly all the time; a long one lets it sleep between wakeups, but every wakeup still costs |

Measured on 2026-12-01 (20 objects per case, one call each):

| Case                                                  | Billed time per object |
| ----------------------------------------------------- | ---------------------- |
| no timer                                              | 0.08 s                 |
| `setTimeout(fn, 60_000)` left pending                 | 60.07 s                |
| `fetch(..., { signal: AbortSignal.timeout(60_000) })` | 60.03 s                |
| same timers, then `ctx.abort()`                       | 0.28 s                 |

One leftover timer made each object about 750 times more expensive. The backend
has about a hundred `AbortSignal.timeout(...)` and `setTimeout(...)` calls, so in a DO
you have to assume that some handler leaves one behind.

## The DOs in this repo and what keeps each one safe

| Class                                       | Worker                                                         | Objects                                                                                                                                                                                                                                            | What stops it from running away                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QueueMessage`                              | api (`cloudflare_workers/api/queue_do.ts`)                     | one per message run (`queue:msg_id:read_ct`)                                                                                                                                                                                                       | `settle()` (30 s cap), then a reset with `ctx.abort()` after every run                                                                                                                                                                                                                                                                                                                              |
| `QueueConsumer`                             | api (`queue_do.ts`)                                            | one per pgmq queue                                                                                                                                                                                                                                 | `settle()` after every run. No timers of its own. Not reset (see below)                                                                                                                                                                                                                                                                                                                             |
| `QueueDispatcher`                           | api (`cloudflare_workers/api/queue_dispatcher.ts`)             | exactly one (`global`)                                                                                                                                                                                                                             | The one allowed forever loop: a 1 s alarm (up to 15 s while claims keep failing). Stops when its binding is removed                                                                                                                                                                                                                                                                                 |
| `ConsoleEvents`                             | api (`cloudflare_workers/api/console_events.ts`)               | one per org                                                                                                                                                                                                                                        | Hibernatable WebSockets. The alarm only exists while sockets do, and every socket expires after 5 minutes                                                                                                                                                                                                                                                                                           |
| `UploadHandler` / `AttachmentUploadHandler` | files (`backend/functions/_backend/files/uploadHandler.ts`)    | one per upload                                                                                                                                                                                                                                     | One cleanup alarm per upload (1 day), which does not re-arm. A request waits at most 60 s for an R2 part, and at most 10 s for the rest once it ends early. If a part is still pending then, the state is synced and the caller resets the object with `ctx.abort()` once it has read the answer. A 2 s timer does it when the caller is gone                                                       |
| `GoTrue`                                    | gotrue (`cloudflare_workers/gotrue/index.ts`)                  | exactly one (`gotrue`)                                                                                                                                                                                                                             | Kept warm on purpose (`sleepAfter = '24h'`). It is a single container, not a fan-out                                                                                                                                                                                                                                                                                                                |
| `PluginStateRegion`                         | plugin (`cloudflare_workers/plugin/plugin_state_region_do.ts`) | 16 shards per non-EU regional prod plugin worker (`me`, `hk`, `jp`, `as`, `na`, `af`, `oc`, `sa`) plus `preprod` and `local` (`ps-region:<region>:<0..15>`); omitted on `prod_eu` (deploys via Workers Versions next to WEUR R2/KV) and `selfhost` | Pure synchronous SQLite + bounded in-memory LRU (256 entries / 8 MiB), 24h entry TTL, bounded indexed maintenance (up to 64 expired/excess rows pruned per write, max 4096 rows per shard), single-pointer-verified reads before KV, and `app_id`-scoped invalidation via `/plugin_state/prewarm` and `/plugin_state/region_sync`. Zero timers, alarms, sockets, `waitUntil`, or Hyperdrive clients |

The queue DOs are the dangerous ones, because the number of objects grows with
traffic. Busy queues (`on_channel_update`, `webhook_dispatcher`) see around 1,000
messages per hour each, and each message gets its own `QueueMessage`.
`on_manifest_create` (around 13,000 per hour) is the exception: it runs directly
inside its `QueueConsumer`.

### How the queue DOs stay safe

1. **`DoRequestScope.settle()`** (`backend/functions/_backend/utils/do_request_scope.ts`).
   The scope stands in for the end of a Worker request. `backgroundTask()` hands
   work to its `waitUntil`. `pg.ts` registers every Hyperdrive client with
   `onEnd`. `settle()` waits for the background work, including work started
   while it waits, and then closes the clients. `QueueMessage` caps this wait at
   30 s, the same limit Cloudflare puts on `waitUntil`. Closing a client only
   frees the socket because `pg_driver.ts` uses its own workerd transport
   (`pg_cf_transport.ts`), which calls `Socket.close()`. drizzle's own workerd
   transport never does: with it every `QueueConsumer` run stayed billed about
   15 minutes (December 2026). Keep that transport when you change the driver.
2. **Reset after every message.** `settle()` cannot clear timers that trigger
   code left behind. So once its result is read, the caller resets the
   `QueueMessage` with `ctx.abort()`. That drops every timer and socket, like the
   end of a Worker request. The caller uses a **fresh stub** for the reset,
   because a stub whose call threw cannot be used again. The reset runs after a
   timeout too.
3. **One object per message run.** The id includes `read_ct`, so a retry gets a
   new object, and an object never holds two runs.
4. **No alarms and no loops** in `QueueConsumer` or `QueueMessage`. They run only
   when called.
5. **`QueueConsumer` is not reset on purpose.** Runs for the same queue can
   overlap (the dispatcher can send several wakeups per tick), and a reset would
   kill the other run. That is safe only because the consumer path, including
   `on_manifest_create` which runs directly in it, leaves no timers behind. Do
   not add any to this path.
6. **Every reset shows up as one DO "error".** That is the expected
   `ctx.abort()`. "Errors = runs" on `QueueMessage` is normal. Real errors are
   errors beyond one per message, and the `queue_message_reset_failed` log.

## Rules

You MUST NOT:

- Remove or skip the `ctx.abort()` reset of `QueueMessage`, or the
  `scope.settle()` call in `QueueMessage` or `QueueConsumer`.
- Reuse one object for many messages, or drop `read_ct` from the `QueueMessage`
  id.
- Add an alarm that re-arms itself without a stop condition. If an alarm must
  repeat, it needs a condition that ends it (no sockets left, no work left, a
  binding removed), and there must be only one such object.
- Add a timer, `AbortSignal.timeout`, socket or unawaited promise to the
  `QueueConsumer` path (it is never reset), unless you clear or close it before
  the call returns.
- Add a caller-side timeout or `AbortSignal` to `QueueDispatcher.runQueueDo()`
  calling `QueueConsumer`. Outbox `timeout_ms` (8 s for most queues) is for the
  HTTP `/sync` 202 handshake, whereas `QueueConsumer` awaits the full batch;
  aborting `stub.fetch()` does not stop `QueueConsumer` and only creates
  spurious DO disconnect errors. Per-message timeouts + `ctx.abort()` resets in
  `queue_do.ts` already bound the work.
- Open a database connection in a DO outside the `pg.ts` helpers. They are the
  only code that registers clients with `DoRequestScope`.
- Add a DO class without reading this page and adding it to the table above.

In new code on DO paths, prefer an `AbortController` plus `setTimeout` that you
clear in a `finally` block over `AbortSignal.timeout`. `withTimeout` in
`queue_do.ts` is the pattern to copy.

## Checklist before merging DO code

- [ ] How many objects can exist at once? One, one per queue, or one per
      message?
- [ ] When the call returns, is anything still pending (timer, socket, promise,
      alarm)? If you cannot prove it is not, the object must be reset.
- [ ] If there is an alarm, what stops it?
- [ ] Does it still go through `DoRequestScope.settle()`, and for `QueueMessage`,
      the reset?
- [ ] Do the tests prove the cleanup? (`tests/queue-do*.test.ts`,
      `tests/do-request-scope*.test.ts`)
- [ ] Does `tests/do-leak-workerd.unit.test.ts` still pass? It runs the queue
      and upload DOs in real workerd and fails if one still holds a socket, timer,
      `AbortSignal.timeout`, subrequest or alarm after its call returns
      (QueueMessage is checked without its reset; the upload DO, which cannot
      cancel an R2 call, with it). New code paths in these DOs get a case there.

## How to check a change after deploy

Billed time and request time come from two Cloudflare GraphQL datasets. For each
class, compare them over the same window:

- `durableObjectsPeriodicGroups` → `sum.activeTime`: the time objects were billed.
- `durableObjectsInvocationsAdaptiveGroups` → `sum.wallTime`: the time spent
  handling calls.

If `activeTime` is clearly above `wallTime` (more than about 20%), objects stay
billed after their work ends: something is left pending. A high `wallTime` on
its own is not a leak. Handlers that call slow outside APIs are real work.

```graphql
{
  viewer {
    accounts(filter: { accountTag: "<account id>" }) {
      periodic: durableObjectsPeriodicGroups(
        limit: 1000
        filter: { datetimeMinute_geq: "<start>", datetimeMinute_leq: "<end>" }
      ) {
        dimensions {
          namespaceId
        }
        sum {
          activeTime
          duration
        }
      }
      invocations: durableObjectsInvocationsAdaptiveGroups(
        limit: 1000
        filter: { datetime_geq: "<start>", datetime_leq: "<end>", scriptName: "<worker>" }
      ) {
        dimensions {
          namespaceId
        }
        sum {
          requests
          wallTime
          errors
        }
      }
    }
  }
}
```

What normal looked like during the December 2026 rollout:

- `QueueMessage`: about 0.35 s billed per message (about 0.05 GB-s) for fast
  handlers. `activeTime` matched `wallTime` (1,737 s vs 1,737 s over one window).
- `QueueConsumer`: about 1.6 s per run.
- Errors on `QueueMessage` equal the number of runs (the resets), and no
  `queue_message_reset_failed`, `queue_dispatcher_queue_do_error` or
  `queue_dispatcher_queue_do_failed` logs.

Something stuck at 60 s, 300 s or 15 minutes per object is the signature of a
leftover timer or open connection.

## Emergency stop

pgmq queues have no other consumer than the Queue DOs: the per-queue switch
(`public.queue_do_targets`) and `/triggers/queue_consumer/sync` were removed in
`20261214152058_drop_queue_do_targets`. There is no rollback without a deploy.

- **Stop every Queue DO (billing runaway):** remove the `QUEUE_DISPATCHER`
  binding and deploy. The next alarm sees no binding and deletes itself.
  Wakeups pile up in `public.http_dispatch_outbox` and messages wait in pgmq;
  nothing is lost as long as the stop is shorter than the queues' read limits
  allow. The `plugin_state_sync` and `updates_cache_purge` wakeups stop too.
  Objects already running finish their current run.
- **Back to the `/sync` consumer (requires production access):** First confirm
  that the legacy handler can reach the current production database and that
  the rollback Worker allows the direct Supabase origin. If either check fails,
  keep the dispatcher stopped until a compatible Worker is available.
  1. Recreate the empty table using the full migration from before the schema
     squash (`git show 259855f269^:supabase/migrations/20261202145317_queue_do_targets.sql`).
     Include the grants, row-level security and deny-all policy.
  2. Manually redeploy the `triggers` Edge Function from the last release before
     the `/sync` removal. Verify the restored `/functions/v1/triggers/queue_consumer/sync`
     handler on `https://<project-ref>.supabase.co` and point `db_url` at that
     direct origin. Check that pending and newly generated outbox URLs reach
     the restored handler before resuming dispatch.
  3. Roll back to a tested API Worker version that supports `/sync`. Verify
     that the empty table sends queues to `/sync` and that pgmq drains.

  Do not rely on a temporary passthrough at `sb.capgo.app`. Every stable
  release reconciles the snippet even when its files have not changed. That
  would send wakeups back to the API Worker while the Edge consumer is still
  needed. Keep the direct origin until Worker-based processing is restored
  and verified.

  Rolling the worker back without step 1 stops every queue: the previous claim
  SQL reads the dropped table and every claim fails. Then follow up in the repo
  with a revert plus a forward migration that recreates the table.

- **`PluginStateRegion` regional cache:** set worker secret
  `PLUGIN_STATE_REGION_DO_ENABLED=off` (separate from the
  `PLUGIN_STATE_REGION_DO` DO binding name to avoid Cloudflare Workers
  binding-name collisions; local/test environments also honor
  `PLUGIN_STATE_REGION_DO=off`). Reads fail open directly to R2/KV and
  background DO sync stops without a deploy.
