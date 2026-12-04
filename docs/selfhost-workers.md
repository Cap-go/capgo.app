# Self-host Workers image (`capgo-workers`)

The `capgo-workers` image runs Capgo's api, plugin and files Workers on
[workerd](https://github.com/cloudflare/workerd), Cloudflare's open-source Workers runtime, for
the self-host stack. Capgo Cloud does not use it.

One workerd process serves all three Workers:

| Port | Worker |
| ---- | ------ |
| 8787 | api    |
| 8788 | plugin |
| 8789 | files  |

They share their KV namespaces, R2 buckets and Durable Object storage, so run **one**
container and point the proxy's upstreams at its three ports (`CAPGO_API_UPSTREAM=workers:8787`,
`CAPGO_PLUGIN_UPSTREAM=workers:8788`, `CAPGO_FILES_UPSTREAM=workers:8789`). Run it on the stack's Docker
network (create it first), next to the proxy, Postgres, GoTrue and the S3 server, and don't publish
its ports.

Build it from the repository root (nothing is published to a registry), then run it:

```sh
docker build -t capgo-workers -f selfhost/capgo-workers/Dockerfile .
docker run -d --name workers --network <stack network> -v capgo-workers:/data \
  -e DATABASE_URL=postgresql://postgres:<password>@db:5432/postgres \
  -e API_SECRET=<random> \
  -e SUPABASE_URL=https://<domain> \
  -e SUPABASE_SERVICE_ROLE_KEY=<service_role JWT> \
  -e SUPABASE_ANON_KEY=<anon JWT> \
  -e S3_ENDPOINT=https://s3.<domain> -e S3_ACCESS_KEY_ID=<key> -e S3_SECRET_ACCESS_KEY=<secret> \
  capgo-workers
```

## How it works

- **Build time.** `scripts/selfhost/workers-plan.ts` bundles `env.selfhost` of
  `cloudflare_workers/{api,plugin,files}/wrangler.jsonc` the way the deploy does
  (`wrangler deploy --dry-run --outdir`), builds the R2 S3 shim (`selfhost/r2-shim`), and
  writes `plan.json`: every module and binding of the three Workers. It refuses Cloud-only
  bindings in `env.selfhost` (AI, Analytics Engine, Hyperdrive, D1, `send_email`, routes).
  `selfhost/capgo-workers/render-config.ts` then writes the workerd config template. The final
  image holds only Debian slim, workerd, the bundles and the template: no Node, no bun.
- **Start.** `selfhost/capgo-workers/entrypoint.sh` (plain `sh`) checks the required variables,
  keeps the template's bindings for the optional settings that are set, then runs
  `workerd serve --experimental`. Every binding reads its variable with `fromEnvironment`, so no
  value is written to the config. Unset settings get no binding at all: an unset
  `fromEnvironment` binding would reach the code as `null`, which Capgo counts as set.
- **Bindings.**
  - KV, Queues and Cron Triggers use workerd's bundled Workers (`/workerd/kv.js`,
    `/workerd/queues.js`, `/workerd/cron.js`). The minute cron starts the QueueDispatcher.
  - R2 uses workerd's `/workerd/r2.js` over the S3 shim, so an R2 key is the same S3 key in
    the same bucket.
  - `API_SELF` is the api Worker itself. `GOTRUE` is the GoTrue container.
  - Plugin reads need a replica binding: the plugin's self-host entry sets
    `HYPERDRIVE_CAPGO_READ_EU` to `{connectionString}` from `DATABASE_READ_URL`, else
    `DATABASE_URL` (a Hyperdrive binding has the same shape).
- **Environment names.** `capgo_api-prod`, `capgo_plugin-eu-prod` and `capgo_files-prod`. The
  plugin reads its replica region (`eu`) from the name, and the API queue handler accepts
  only the `capgo-*-prod` queues of a `-prod` name.
- **Stats.** There is no Analytics Engine, so the plugin Worker's self-host entry
  (`cloudflare_workers/plugin/selfhost.ts`) writes device, version, bandwidth and log stats
  to Postgres, as the Supabase runtime does.
- **workerd version.** `1.20261129.1`, the version the R2 shim's conformance suite pins.
  Upgrade both together; the bundled KV, Queues, Cron and R2 Workers are experimental.

## Environment

Required:

| Variable                                   | Meaning                                                                                                                                                                               |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                             | Postgres, as `postgres`. Used for writes and, by default, for reads.                                                                                                                  |
| `API_SECRET`                               | Secret of internal calls. Also the database setting `apikey` (below).                                                                                                                 |
| `SUPABASE_URL`                             | The stack's public origin (the proxy).                                                                                                                                                |
| `SUPABASE_SERVICE_ROLE_KEY`                | `service_role` JWT signed with GoTrue's `GOTRUE_JWT_SECRET`.                                                                                                                          |
| `SUPABASE_ANON_KEY`                        | `anon` JWT signed with the same secret.                                                                                                                                               |
| `S3_ENDPOINT`                              | The S3 server's origin, such as `https://s3.<domain>` (the shim needs a URL). Presigned upload URLs use this origin as is, so it must be reachable by clients as well as the Workers. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | S3 credentials.                                                                                                                                                                       |

Optional:

| Variable                                                                                                                                                                                                     | Meaning                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `DATABASE_READ_URL`                                                                                                                                                                                          | A read replica for plugin reads. Defaults to `DATABASE_URL`.                                                 |
| `GOTRUE_ADDRESS`                                                                                                                                                                                             | GoTrue's `<host>:<port>`. Defaults to `gotrue:9999`.                                                         |
| `S3_REGION`                                                                                                                                                                                                  | Defaults to `us-east-1`.                                                                                     |
| `WEBAPP_URL`, `FILES_PUBLIC_URL`, `PLUGIN_FILE_DOWNLOAD_BASE_URL`, `CLOUDFLARE_FUNCTION_URL`                                                                                                                 | Public URLs. `PLUGIN_FILE_DOWNLOAD_BASE_URL` ends in `/files/read/attachments/`.                             |
| `HTTP_DISPATCH_ALLOWED_ORIGINS`, `CORS_ALLOWED_ORIGINS`                                                                                                                                                      | Extra origins for queue wakeups and CORS.                                                                    |
| `PLUGIN_REGION_TARGETS`                                                                                                                                                                                      | Plugin-state prewarm targets. Defaults to this container's plugin Worker, never Capgo Cloud.                 |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_TLS`, `EMAIL_FROM`                                                                                                                                 | Email delivery ([email-delivery.md](email-delivery.md)). Without them, auth and invitation emails fail.      |
| `JWT_SECRET`, `BUILD_CREDENTIALS_ENCRYPTION_KEY`, `BUNDLE_UPLOAD_SESSION_SECRET`, `MANIFEST_SIZE_RECEIPT_SECRET`, `MANIFEST_UPLOAD_CAPABILITY_SECRET`, `MANIFEST_UPLOAD_CAPABILITY_KEY_ID`, `WEBHOOK_SECRET` | Signing secrets, as on Cloud. Use long random values (`BUILD_CREDENTIALS_ENCRYPTION_KEY`: 32 bytes or more). |
| `CAPTCHA_SECRET_KEY`, `CLOUDFLARE_TURNSTILE_SECRET_KEY`                                                                                                                                                      | Turnstile for the auth relay.                                                                                |
| `NEW_ORG_TRIAL_DAYS`                                                                                                                                                                                         | Trial of a new organization, in days (1 to 36500). Unset or invalid: 15, as on Cloud. 36500 is 100 years.    |

Other Capgo settings, such as Cloud integrations (Stripe, PostHog, Bento), are not passed to
the Workers. `S3_BUCKET` is fixed to `capgo`.

## What the stack must provide

- **S3 buckets** `capgo` (bundles and attachments) and `capgo-plugin-state-pointers`.
- **Database settings**, which `supabase/seed.sql` sets locally but `capgo-setup` does not:
  - `private.settings`: `db_url`, the origin the queue dispatcher calls (`<db_url>/functions/v1/triggers/*`
    through the proxy, which also has to be in `SUPABASE_URL` or `HTTP_DISPATCH_ALLOWED_ORIGINS`),
    and `apikey`, equal to `API_SECRET`;
  - `INSERT INTO public.http_dispatch_targets (target) VALUES ('*')`, so queue wakeups go
    through the QueueDispatcher instead of pg_net.
- **GoTrue** on `GOTRUE_ADDRESS`, for sign-in and anything that checks a user session.

## State and network

- `/data` holds the Durable Object, KV, queue and cron state. A Durable Object class's storage
  is named after the Worker and the class (`capgo-<worker>-<Class>`): renaming either starts
  it empty.
- The proxy terminates TLS and sends `X-Forwarded-Proto`: the Workers take the request scheme
  from it, so the URLs they build (bundle downloads) stay on `https`. Keep the three ports off
  the public network.
- Outbound HTTPS trusts the usual public certificate authorities.
- Outbound connections may reach public, private and loopback addresses: Postgres, GoTrue and
  the S3 server are on the stack's private network. Capgo's webhook URL checks (public
  hostname, HTTPS, DNS resolution) still apply to customer webhooks.

## Testing

```sh
docker build -f selfhost/capgo-workers/Dockerfile -t capgo-workers:test .
selfhost/capgo-workers/test/smoke.sh capgo-workers:test
```

The smoke test starts Postgres (`capgo-setup`'s bootstrap and migrations, then `seed.sql`),
RustFS and the image, then checks the three Workers answer, `/updates` serves a bundle, that
bundle (written straight to S3) downloads through the files Worker, device stats land in
Postgres, and the cron starts the QueueDispatcher. CI runs it in `.github/workflows/selfhost_images.yml`.
