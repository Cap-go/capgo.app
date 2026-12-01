# Migrating from Supabase Edge Functions to Cloudflare Workers

Capgo no longer ships Supabase Edge Functions. Every endpoint (API, plugin
`/updates` `/stats` `/channel_self`, files, triggers, queue consumers, CRON
handlers) runs as a Cloudflare Worker, in production and locally under
`wrangler`. The `supabase/functions/<name>/index.ts` entrypoints, the
`supabase functions deploy` step and the `edge_runtime` local service are gone.

Supabase is still used for the database (Postgres, migrations, pgmq), auth and
storage. Only the HTTP backend moved.

| Before | After |
| --- | --- |
| `supabase functions serve` / `bun run supabase:functions:serve` | `bun run backend:workers` (or `bun backend`) |
| `<supabase url>/functions/v1/<name>/...` | API worker `http://127.0.0.1:8787/<name>/...` (local) / `https://api.capgo.app/<name>/...` |
| `/functions/v1/updates`, `/stats`, `/channel_self` | plugin worker (`:8788` locally, `plugin.capgo.app`) |
| `/functions/v1/files/...`, `/private/upload_link`, `/private/download_link` | files worker (`:8789` locally, `files.capgo.app`) |
| Queue consumers in the `triggers` edge function, woken by `pg_net` | API worker `/triggers/...`, woken by the `QueueDispatcher` Durable Object |
| `supabase secrets set --env-file supabase/functions/.env` | `wrangler secret bulk <env file> --env <env>` per worker |
| `USE_CLOUDFLARE_WORKERS=true` test switch | always on (removed) |

The old `/functions/v1/<name>/...` paths keep working where we control the
host: `sb.capgo.app` proxies them to the workers (Cloudflare snippet
`legacy_cli_manifest_warning`), and the local API worker port maps them too
(`scripts/local-cloudflare-router.ts`). Both use the same table:
`supabase/functions/_backend/utils/functions_v1_compat.ts`.

## Local development and contributors

1. Pull the branch and reinstall: `bun install`.
2. Restart Supabase so it drops the edge runtime container:
   `bun run supabase:stop && bun run supabase:start`.
3. Reset the database once to apply
   `20261201025633_route_queue_wakeups_to_api_worker`:
   `bun run supabase:db:reset`.
4. Start the backend with `bun backend` (Supabase + workers), or
   `bun run backend:workers` if Supabase is already running. It serves:
   - API worker on `http://127.0.0.1:8787`
   - plugin worker on `http://127.0.0.1:8788`
   - files worker on `http://127.0.0.1:8789`

   Each worktree can shift these with `CLOUDFLARE_WORKER_PORT_OFFSET`.
5. Start the console with `bun run serve:worktree` (or `bun serve:local`). The
   local `api_domain` in `configs.json` is now `localhost:8787`.
6. Worker env comes from `cloudflare_workers/.env.local`; the start script adds
   the Supabase keys from `supabase status`. `supabase/functions/.env` is
   deleted: move any personal overrides into `cloudflare_workers/.env.local`
   (don't commit secrets).
7. Tests: keep Supabase and the workers running, then run the usual
   `bun test:*` scripts. They all call the workers; there is no
   `USE_CLOUDFLARE_WORKERS` switch anymore. CI runs the same way.

`bun run supabase:functions:serve` and `bun scripts/supabase-worktree.ts
functions ...` now fail with a pointer to this guide.

## Self-hosted installs

If you deployed every function with `supabase functions deploy`, move the HTTP
backend to Cloudflare Workers before applying migrations from this release.

### 1. Deploy the three workers

The configs are `cloudflare_workers/api/wrangler.jsonc`,
`cloudflare_workers/plugin/wrangler.jsonc` and
`cloudflare_workers/files/wrangler.jsonc`. Add an environment of your own to
each (copy the `alpha` or `local` block). Give it your own:

- worker names and routes or custom domains
- KV namespaces, R2 buckets, D1 databases and queues
- service bindings

The API worker environment must keep:

- the `QUEUE_DISPATCHER` Durable Object binding (class `QueueDispatcher`)
- an `API_SELF` service binding that points at the API worker itself
- the `* * * * *` cron trigger, which starts the dispatcher

Then deploy:

```bash
bunx wrangler deploy -c cloudflare_workers/api/wrangler.jsonc --env <your-env>
bunx wrangler deploy -c cloudflare_workers/plugin/wrangler.jsonc --env <your-env>
bunx wrangler deploy -c cloudflare_workers/files/wrangler.jsonc --env <your-env>
```

### 2. Move the secrets

Reuse the values you had in `supabase/functions/.env` (Supabase keys, Stripe,
Bento, `API_SECRET`, ...), except the S3 settings below, and add the
worker-specific ones:

- `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`,
  `S3_SECRET_ACCESS_KEY`, `S3_SSL`: point them at the **same R2 bucket** as the
  `ATTACHMENT_BUCKET` binding (endpoint
  `<account id>.r2.cloudflarestorage.com`, region `auto`, `S3_SSL=true`, an R2
  API token for that bucket), not at Supabase Storage. Bundle size lookups, presigned uploads and deletes
  use these settings, while TUS uploads and downloads use the binding; with two
  different backends, new bundles get no size or billing data and presigned
  uploads land outside the bucket that serves downloads.
- `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
  `SUPABASE_DB_URL` (or a Hyperdrive binding)
- `CLOUDFLARE_FUNCTION_URL`: the public URL of your API worker
- `FILES_PUBLIC_URL`: the public URL of your files worker
- `HTTP_DISPATCH_ALLOWED_ORIGINS`: optional. Use it only when `db_url` in
  `private.settings` is not your `SUPABASE_URL` and you call non-`/functions/v1`
  URLs.

```bash
bunx wrangler secret bulk my.env -c cloudflare_workers/api/wrangler.jsonc --env <your-env>
# same for plugin and files
```

### 3. Apply the migrations

`20261201025633_route_queue_wakeups_to_api_worker` adds `'*'` to
`public.http_dispatch_targets`. From then on, queue wakeups go to
`public.http_dispatch_outbox`. The API worker's `QueueDispatcher` claims them
every second and calls `/triggers/...` through `API_SELF`, so `db_url` can stay
as it is.

Check that it drains:

```sql
SELECT count(*) FROM public.http_dispatch_outbox; -- stays near 0 once the API worker runs
```

To roll a database back to `pg_net` (only useful while the old `triggers`
function still runs):

```sql
DELETE FROM public.http_dispatch_targets WHERE target = '*';
```

### 4. Copy existing bundles into R2 (before any device traffic moves)

The old `files` edge function stored bundles in the Supabase Storage bucket
`capgo`. The files worker reads only from the R2 bucket bound as
`ATTACHMENT_BUCKET`. Until the objects are copied over, every existing
download returns 404.

Copy them with the same keys (`orgs/<org id>/apps/<app id>/...`), for
example with [rclone](https://rclone.org) and two S3 remotes:

- `supabase`: endpoint `<supabase url>/storage/v1/s3`, with the S3 access keys
  from your Supabase Storage settings
- `r2`: endpoint `https://<account id>.r2.cloudflarestorage.com`, with an R2
  API token for the attachment bucket

```bash
rclone copy supabase:capgo r2:<attachment bucket> --checksum --progress
rclone check supabase:capgo r2:<attachment bucket> --one-way   # must report 0 differences
```

Run the copy again right before step 5 to pick up bundles uploaded in the
meantime, and run the check again. Keep the Supabase bucket until devices have
downloaded from the files worker without 404s.

### 5. Point the clients at the workers

- **Console**: build with `API_DOMAIN=<api worker host>`, which sets
  `VITE_API_HOST`. `SUPA_URL` stays your Supabase URL, for auth and storage.
- **CLI**: use `--api-host https://<api worker> --files-host https://<files worker>`.
  You can also set `CAPGO_API_HOST` / `CAPGO_FILES_HOST`, or the `localApi` /
  `localApiFiles` values in your Capacitor config. Replace any
  `<supabase url>/functions/v1` value you used before.
- **Devices**: in `capacitor.config`, set the Capacitor Updater `updateUrl`,
  `statsUrl` and `channelUrl` to your plugin worker (`/updates`, `/stats`,
  `/channel_self`). Apps already in the field keep calling
  `<supabase url>/functions/v1/...`. Until they update, proxy those paths in
  front of your Supabase URL to the workers with the mapping in
  `functions_v1_compat.ts`:
  - `updates`, `stats`, `channel_self` go to the plugin worker
  - `files/*` and `private/{upload_link,download_link,files}` go to the files
    worker
  - everything else goes to the API worker
  - strip the `/functions/v1` prefix
- **Webhooks**: re-point anything that calls
  `<supabase url>/functions/v1/triggers/...` to `<api worker>/triggers/...`.
  This includes Stripe (`triggers/stripe_event`, `triggers/stripe_event_us`).
  Or keep the proxy above in place.

### 6. Remove the old functions

Once the workers serve traffic, the outbox drains and downloads work from R2,
delete the deployed edge functions:

```bash
supabase functions list --project-ref <ref>
supabase functions delete <name> --project-ref <ref>   # for each Capgo function
```

## Capgo Cloud rollout (maintainers)

1. Merge and release. The deploy no longer runs `supabase functions deploy`.
   The snippet deploy widens the `legacy_cli_manifest_warning` rule to every
   `sb.capgo.app/functions/v1/*` path. The new API worker version sends queue
   wakeups through `API_SELF`, and preprod/alpha get the `QUEUE_DISPATCHER`
   and `API_SELF` bindings.
2. Check that queue wakeups reach the API worker. The worker logs should show
   `/triggers/queue_consumer/sync`, `public.http_dispatch_outbox` should stay
   near 0, and `/queue_health` should be healthy on prod, preprod and alpha.
3. Check the legacy proxy:
   `curl -s https://sb.capgo.app/functions/v1/ok` should answer from the API
   worker and carry the `x-capgo-snippet: legacy` header.
4. Delete the stale edge functions (`triggers`, `bundle`, `channel`, `files`,
   `private`) from the prod, preprod and alpha Supabase projects with
   `supabase functions delete`.
5. Remove `supabase secrets` that only the edge functions used. The
   `deploy:supabase_env:*` scripts are gone.
