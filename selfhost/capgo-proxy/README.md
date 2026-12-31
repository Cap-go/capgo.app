# capgo-proxy

The public entry point of a self-hosted Capgo: Caddy on one domain, serving the console and routing
to the API, plugin and files Workers. Capgo Cloud doesn't use it. Nothing is published to a registry: build it from the repository root
with `docker build -t capgo-proxy -f selfhost/capgo-proxy/Dockerfile .` (CI builds and tests it in
`.github/workflows/selfhost_images.yml`).

## Env vars

| Var                     | Default                                           | What it does                                                                                                                          |
| ----------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `DOMAIN`                | required                                          | Public host name. Caddy gets a certificate for it. `localhost` or an IPv4 address serves plain HTTP on port 80 instead (testing, CI). |
| `ACME_EMAIL`            | none                                              | Email for the ACME account (certificate expiry notices).                                                                              |
| `CAPGO_PUBLIC_URL`      | `https://<DOMAIN>` (`http://` in plain-HTTP mode) | URL browsers and CLIs use. Set it when a port mapping or another proxy in front changes it.                                           |
| `CAPGO_CAPTCHA_KEY`     | empty                                             | Cloudflare Turnstile site key for the console; empty turns captcha off.                                                               |
| `CAPGO_API_UPSTREAM`    | `api:8787`                                        | API worker.                                                                                                                           |
| `CAPGO_PLUGIN_UPSTREAM` | `plugin:8787`                                     | Plugin worker.                                                                                                                        |
| `CAPGO_FILES_UPSTREAM`  | `files:8787`                                      | Files worker.                                                                                                                         |

Mount a volume on `/data` so certificates survive restarts. Ports: 80 and 443 (TCP, and UDP for HTTP/3).
Caddy runs as a non-root user (Docker lets containers bind ports below 1024, except with
`--network host`). The Caddy admin API is off.

## Routes

| Path                                                                             | Goes to                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/*`                                                                         | `/api` removed, then split like `api.capgo.app` on Cloud: `files*` to the files worker; `updates*`, `stats`, `channel_self`, `plugin/*` to the plugin worker; `invoice/*` is the CJK invoice font in this image; everything else to the API worker. Console `apiHost` and CLI `--api-host` are `<public url>/api`. WebSockets pass through. |
| `/plugin/*`, `/serving_policy/*`                                                 | plugin worker, path kept                                                                                                                                                                                                                                                                 |
| `/files/*`, `/private/download_link`, `/private/upload_link`, `/private/files/*` | files worker, path kept                                                                                                                                                                                                                                                                  |
| `/auth/v1/*`                                                                     | API worker `/private/console/auth/*` (relay to GoTrue, which stays internal)                                                                                                                                                                                                             |
| `/functions/v1/<name>/*`                                                         | old Edge Function paths, prefix removed: `updates`, `updates_debug` (as `updates`), `stats`, `channel_self` to the plugin worker; `files` and the `private/` file paths above to the files worker; everything else (`triggers`, `private`, public API) to the API worker                 |
| `/config.js`                                                                     | console runtime config rendered from the env vars above, `Cache-Control: no-cache`                                                                                                                                                                                                       |
| anything else                                                                    | console build, falling back to `index.html` for console routes                                                                                                                                                                                                                           |

Every upstream request gets `CF-Connecting-IP` set to the client address Caddy saw, replacing any
value the client sent: the Workers read the client IP from it first. That address is Caddy's direct
TCP peer. If a load balancer, CDN or other proxy sits in front of Caddy, every request comes from
that proxy's address (one rate-limit bucket for everyone, no client IPs in logs) unless you add
Caddy's `trusted_proxies` server option for it. A client-sent `CF-IPCountry` is removed, since the
Workers trust it for the request country.

## Test

`.github/workflows/selfhost_images.yml` (`test_proxy`) runs the image against three
`test/stub-upstream.ts` Workers and checks every route with `test/check-routes.ts`.
