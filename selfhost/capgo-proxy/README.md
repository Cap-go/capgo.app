# capgo-proxy

The public entry point of a self-hosted Capgo: Caddy on one domain, serving the console and routing
to the API, plugin and files Workers. Capgo Cloud doesn't use it. Image: `ghcr.io/cap-go/capgo-proxy`
(built by `.github/workflows/selfhost_images.yml`).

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
The Caddy admin API is off.

## Routes

| Path                                                                             | Goes to                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/api/*`                                                                         | API worker, `/api` removed. Console `apiHost` and CLI `--api-host` are `<public url>/api`. WebSockets pass through.                                                                                                                                                      |
| `/plugin/*`, `/serving_policy/*`                                                 | plugin worker, path kept                                                                                                                                                                                                                                                 |
| `/files/*`, `/private/download_link`, `/private/upload_link`, `/private/files/*` | files worker, path kept. CLI `--files-host` is `<public url>`.                                                                                                                                                                                                           |
| `/auth/v1/*`                                                                     | API worker `/private/console/auth/*` (relay to GoTrue, which stays internal)                                                                                                                                                                                             |
| `/functions/v1/<name>/*`                                                         | old Edge Function paths, prefix removed: `updates`, `updates_debug` (as `updates`), `stats`, `channel_self` to the plugin worker; `files` and the `private/` file paths above to the files worker; everything else (`triggers`, `private`, public API) to the API worker |
| `/config.js`                                                                     | console runtime config rendered from the env vars above, `Cache-Control: no-cache`                                                                                                                                                                                       |
| anything else                                                                    | console build, falling back to `index.html` for console routes                                                                                                                                                                                                           |

Every upstream request gets `CF-Connecting-IP` set to the client address Caddy saw, replacing any
value the client sent: the Workers read the client IP from it first.

## Test

`.github/workflows/selfhost_images.yml` (`test_proxy`) runs the image against three
`test/stub-upstream.ts` Workers and checks every route with `test/check-routes.ts`.
