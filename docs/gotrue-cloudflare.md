# Self-hosted GoTrue on Cloudflare (auth migration, PR 2)

Stock GoTrue (`supabase/gotrue`, pinned in `cloudflare_workers/gotrue/cloudflare.config.ts`, `selfhost/compose.yml`, and `backend/local-db.compose.yml`) in a Cloudflare container, on the production database in schema `auth_cf` as role
`gotrue_cf`. The GoTrue Worker has no route: the production API binds it, and
`sb.capgo.app/auth/v1/*` reaches it through the API relay (see Cutover).

```
console → API relay /private/console/auth/* → GOTRUE service binding
        → capgo_gotrue-prod Worker → GoTrue Durable Object (weur) → container (WEUR)
        → Postgres (auth_cf, as gotrue_cf)
```

- Worker: `cloudflare_workers/gotrue/` (`index.ts`, `cloudflare.config.ts`).
- Non-secret settings: the string values of `env` in `cloudflare_workers/gotrue/cloudflare.config.ts`, mirroring the hosted Auth config.
- Relay: `backend/functions/_backend/private/console_auth_proxy.ts` sends to GoTrue through the `GOTRUE` binding; without it, it answers 503.
- Backend calls (JWKS and `/user` for JWT checks, admin API): `gotrueFetch` in `backend/functions/_backend/utils/gotrue_admin.ts`. The binding is the only way to GoTrue: an environment without it (preprod today) fails instead of calling a URL.
- Bindings: the prod API, files and MCP Workers bind `GOTRUE` to `capgo_gotrue-prod`. The local api and files Workers bind it to `capgo_gotrue-local` (`scripts/local-gotrue-worker.ts`), which `scripts/start-cloudflare-workers.sh` starts with them. It forwards to the GoTrue of `bun run db:up -- --auth` without the prod Worker's service-key swap: the local service key is an HS256 JWT that GoTrue accepts. A single `bun run api:dev` does not start it, so auth there answers 503.
- Grants: `backend/migrations/20261215120000_baseline.sql` lets `gotrue_cf` call the two Postgres auth hooks.

GoTrue reads its database namespace from `DB_NAMESPACE` (not `GOTRUE_DB_NAMESPACE`).
With the wrong name it silently uses `auth`.

## Image: stock `supabase/gotrue`

`cloudflare_workers/gotrue/cloudflare.config.ts` references the public Docker Hub image
directly (`docker.io/supabase/gotrue:<version>`), and `selfhost/compose.yml` and
`backend/local-db.compose.yml` pin the matching `supabase/gotrue:<version>` tag with no
wrapper Dockerfile or local image build.

To bump GoTrue manually, update the pinned tag in all three files:
`cloudflare_workers/gotrue/cloudflare.config.ts`, `selfhost/compose.yml`, and
`backend/local-db.compose.yml`. `selfhost/capgo-setup/test/two-phase.sh` reads its default
`GOTRUE_IMAGE` directly from `cloudflare_workers/gotrue/cloudflare.config.ts`.

Automated upgrades run via `.github/workflows/upgrade_gotrue.yml` every hour: it checks
`supabase/auth` releases, verifies the Docker Hub `linux/amd64` manifest is published, and
opens or updates `chore/upgrade-gotrue`. Its `automerge` job (sharing one concurrency group
with `upgrade`) runs from `main` when required workflows complete for `chore/upgrade-gotrue`
and squash-merges same-major upgrades automatically once the mandatory workflows (`Run tests`
including Cloudflare Workers and Playwright E2E, `Self-host end-to-end`, `Self-host images`,
and `DeepSec` when configured) and all other reported checks and commit statuses succeed
(aside from narrow documented exceptions such as `CodeQL` `neutral`, `Supabase Preview`
`skipped`, `retry_transient_ci.yml` `skipped`, and zero-job `deepsec.yml` `startup_failure`).
The hourly `upgrade` run also refreshes PRs whose branch is behind `main` and checks any open `chore/upgrade-gotrue`
PR even while a newer release is still waiting for its image. Major upgrades require manual
review; same-major upgrades with upstream SQL migrations (or an unavailable/truncated upstream compare)
are labeled `manual-review` so `auth_cf` schema changes are reviewed before auto-merge (remove
that label to allow auto-merge). Adding the `DO NOT MERGE`, `do-not-merge`, `hold`, or `manual-review` label
(or requesting reviewers / converting to draft) is re-checked along with full CI readiness,
exact ancestry with the live base branch (`behind_by === 0`), immutable run `head_sha` attribution, `base.ref`, and `base.sha` right before merge; because GitHub's merge API enforces only
`head.sha` atomically, apply a hold while CI is running rather than racing merge submission.
`scripts/upgrade-gotrue.ts` also stamps every PR body with a version-bound marker
(`gotrue-auto-upgrade-verified` or `gotrue-manual-review-required`) that `automerge` requires
to match the actual three-file image-tag diff across `cloudflare_workers/gotrue/cloudflare.config.ts`,
`selfhost/compose.yml`, and `backend/local-db.compose.yml`, and `automerge` intentionally allows
GitHub's `mergeable_state: blocked` (caused by `Protect main branch` ruleset `18424248` requiring
1 human approval) because `PERSONAL_ACCESS_TOKEN` bypasses only that approval once every automated gate passes.

## Secrets: `internal/cloudflare_gotrue_auth/.env.prod`

Capgo does not use Cloudflare Secrets Store for now (Martin, 2026-11-13), so the
Turnstile secret is a copy on this Worker, like the others.

Not in the repository yet. Encrypt it with git-secret like `internal/cloudflare/`,
then push it with `bun run deploy:cloudflare_env:gotrue:prod`.

- `DATABASE_URL`: Production connects to PlanetScale Postgres in session/direct mode,
  `postgres://gotrue_cf:<password>@<host>:5432/postgres?sslmode=verify-full`.
  Transaction-mode poolers break GoTrue's prepared statements. PlanetScale's TLS
  certificate verifies against the stock `supabase/gotrue` image's system CA bundle
  (`/etc/ssl/certs/ca-certificates.crt`), so no custom `sslrootcert` is required.
  If deploying against Supabase's Supavisor pooler instead, Supavisor chains to
  Supabase's private root CA (`scripts/supabase-prod-ca-2021.crt`), which the stock
  image does not bundle, so `sslmode=verify-full` there requires supplying that CA
  file via `sslrootcert`.
- `GOTRUE_JWT_SECRET`: hosted Auth HS256 secret, required by GoTrue.
- `GOTRUE_JWT_KEYS`: JSON array with the ES256 private JWK (`kid` = the standby key
  in the hosted JWKS), so the API accepts our tokens, plus hosted Auth's current signing
  key as a public JWK with `key_ops: ["verify"]`, so tokens issued by hosted Auth before
  the switch stay valid until they expire (removed in Cutover step 6).
- `GOTRUE_SAML_PRIVATE_KEY`: base64 DER RSA private key.
- `GOTRUE_SECURITY_CAPTCHA_SECRET`: the Turnstile secret, same value as
  `CAPTCHA_SECRET_KEY` on `capgo_api-prod` (the console's widget issues the tokens).
- `SUPABASE_SERVICE_ROLE_KEY`: the same `sb_secret_` key as `capgo_api-prod`. It is not a
  JWT, so GoTrue would refuse it. When a request carries it (`apikey` or `Authorization`),
  the Worker drops it and sends a 5-minute `service_role` token signed with the
  `GOTRUE_JWT_KEYS` signing key instead, like Supabase's gateway does for hosted Auth
  (`service_key.ts`). ES256 because, once `GOTRUE_JWT_KEYS` is set, GoTrue accepts only
  its algorithms. GoTrue itself never receives this secret. Without it, nothing is swapped.

Rotate `GOTRUE_JWT_KEYS` in two pushes. The Worker signs with the new `sign` key at once,
but the container reads its environment only when it starts and refuses a `kid` it
doesn't hold, so it must know the new key before the Worker signs with it:

1. Add the new JWK with `key_ops: ["verify"]` (the old key keeps `sign`), push, and
   confirm the container restarted with it (it verifies both `kid`s). Also confirm the new
   `kid` is in the hosted JWKS, or the API will refuse tokens GoTrue signs after step 2.
2. Move `sign` to the new key (the old one becomes `verify`), push, and restart again.

Existing console sessions need nothing: while the old key stays in `GOTRUE_JWT_KEYS`
(and the hosted JWKS), their access tokens keep working, and their next refresh returns
one signed with the new key. Once the old key leaves `GOTRUE_JWT_KEYS`, access tokens
it signed are refused until the session refreshes or the user signs in again. Wait at
least one access token lifetime after step 2 before removing it.

Before GoTrue first connects, change the `gotrue_cf` password from the Supabase
SQL editor with a SCRAM verifier, never the plaintext (statements are logged):
`ALTER ROLE gotrue_cf PASSWORD 'SCRAM-SHA-256$...';`

## Local run

Needs Docker and the local database (`bun run db:up && bun run db:provision`).

1. Give `gotrue_cf` a local password:
   `docker exec <capgo-db-…-db-1 container> psql -h 127.0.0.1 -U postgres -c "alter role gotrue_cf password 'local-only'"`
2. Create `cloudflare_workers/gotrue/.dev.vars` (git-ignored):
   ```
   DATABASE_URL=postgres://gotrue_cf:local-only@host.docker.internal:<db port>/postgres?sslmode=disable
   GOTRUE_JWT_SECRET=local-only-jwt-secret-at-least-32-characters
   GOTRUE_SECURITY_CAPTCHA_ENABLED=false
   GOTRUE_RATE_LIMIT_EMAIL_SENT=100
   GOTRUE_SAML_PRIVATE_KEY=<openssl genrsa 2048 | openssl rsa -traditional -outform DER | base64>
   # Optional, for admin calls with the service key: a local P-256 JWK with "kid" and key_ops ["sign","verify"].
   GOTRUE_JWT_KEYS=[{"kty":"EC","crv":"P-256","x":"...","y":"...","d":"...","kid":"local","alg":"ES256","key_ops":["sign","verify"]}]
   SUPABASE_SERVICE_ROLE_KEY=sb_secret_local-only
   ```
3. `bun scripts/cloudflare.ts dev gotrue prod --local --port=8790`
4. `bun scripts/cloudflare.ts dev api local_gotrue --local --port=8787`
5. Call `http://localhost:8787/private/console/auth/health`.

The first request starts the container, which runs GoTrue's migrations into `auth_cf`.
A container keeps its environment until it restarts: after changing `env` or
`.dev.vars`, restart `dev` and remove the old `workerd-capgo_gotrue-prod-*` containers.

### Flows checked locally (2026-11-11)

All through `http://localhost:8787/private/console/auth`:

- `health`, `.well-known/jwks.json`, `sso/saml/metadata`
- sign-up, password login, `user`, refresh, logout (then `session_not_found`); users land in `auth_cf`, not `auth`
- TOTP: `factors`, `factors/<id>/challenge`, `factors/<id>/verify` (token reaches `aal2`)
- magic link: `otp` runs the `hook_send_email` Postgres hook as `gotrue_cf`; `verify` redirects with a session
- SAML with [mock-saml](https://github.com/boxyhq/mock-saml) in Docker: register it through GoTrue's admin API (call the GoTrue Worker on port 8790 directly with a local `service_role` token, since the relay never relays `admin/*`), start with `POST sso`, post the IdP form to `sso/saml/acs`; GoTrue redirects with a session

## After merge: deploy and test against production

CI deploys `capgo_gotrue-prod` on production releases that touch `cloudflare_workers/gotrue/`.
The CI token needs Containers write and Cloudchamber write permissions.

**Before merging / rolling out the stock image:** inspect the live `DATABASE_URL` secret on
`capgo_gotrue-prod` before merging a switch from the old custom Dockerfile to the stock image,
because CI deploys immediately on merge. If `DATABASE_URL` still includes
`sslrootcert=/etc/ssl/certs/supabase-ca.crt`, remove that parameter (for PlanetScale or other
public-CA endpoints) or supply the custom CA separately and push the updated secret via
`bun run deploy:cloudflare_env:gotrue:prod` *before* rollout so GoTrue does not fail startup
looking for the removed file.

1. Change the `gotrue_cf` password (see above), then fill and push `internal/cloudflare_gotrue_auth/.env.prod`.
2. Run the API locally against the deployed Worker (needs `wrangler login` with Workers rights):
   `bun scripts/cloudflare.ts dev api local_gotrue --port=8787` (no `--local`).
3. Run the console with auth on the local relay and data on the production API:
   `VITE_AUTH_API_HOST=http://localhost:8787 bun serve:prod-no-cors`
4. Check `health` (starts the container, migrates `auth_cf`, proves `verify-full` against Postgres),
   then sign-up, login, refresh, logout, TOTP, a magic link and a test SSO.
   Email links point at hosted Supabase: replace their host and path with
   `http://localhost:8787/private/console/auth/verify?...` by hand.
5. Confirm the production API accepts the tokens (console data loads).

## Cutover (PR 3)

The cutover PR moves production onto this GoTrue in one release:

- Migration `auth_cf_cutover`:
  - copies users, identities, MFA factors, SSO providers, pending email tokens and
    sessions (with their refresh tokens and MFA claims) from `auth` to `auth_cf`, keeping
    ids, so signed-in users stay signed in; records the copy time as `AUTH_CF_COPIED_AT`
    in `private.settings`;
  - points the `public` foreign keys and the two Capgo auth triggers at `auth_cf`;
  - rewrites every `public` function that read `auth.*` tables to read `auth_cf`.
    Where GoTrue never ran (local dev, CI, self-hosting), `auth_cf` gets views of `auth`
    instead, so the same SQL works. Running our GoTrue against a local database therefore
    needs those views dropped first.
- `capgo_api-prod` gets the `GOTRUE` binding: the console relay, admin calls, SSO provider
  management and JWT checks go to this GoTrue, and the API trusts only the keys in its
  JWKS: our signing key, plus hosted Auth's signing key as verify-only (see step 6).
- `API_EXTERNAL_URL` becomes `https://sb.capgo.app/auth/v1`: email links and the SAML
  entity ID and ACS URL stay the ones customers already use.

Run it in a low-traffic slot. Between the migration and the API deploy (minutes), the
console still talks to hosted Auth. The catch-up in step 3 carries over what it wrote
meanwhile: new accounts, identities, MFA factors, sessions and refresh tokens, password
changes, removed MFA factors, sign-outs and revoked refresh tokens. Not covered: a
console sign-up in that window fails (its `public.users` row points at `auth_cf.users`,
and `disable_signup` does not stop the API's admin sign-up), and a reset link sent in
that window may need to be requested again.

1. Before merging:
   - push `SUPABASE_SERVICE_ROLE_KEY` to `capgo_gotrue-prod` (see Secrets);
   - check that GoTrue's `health` reports the version in `cloudflare_workers/gotrue/cloudflare.config.ts`: CI deploys
     `capgo_gotrue-prod` only on releases that touch `cloudflare_workers/gotrue/`, so it
     ships ahead in its own release, and the API must not switch to an older GoTrue;
   - turn hosted sign-ups off before the copy. The release no longer touches the Supabase
     project (its `sync_hosted_auth_signups` job was removed), so do it in the Supabase
     dashboard (Authentication, sign-ups off).
2. The release switches `sb.capgo.app/auth/v1/*` itself: `deploy_snippets` (its last job)
   uploads `legacy_cli_manifest_warning`, which now also relays `/auth/v1/*` to
   `https://api.capgo.app/private/console/auth/*` (same method, query and body), and adds
   `/auth/v1/` to its rule, which is already on. (The cutover is done: the rule now takes
   the whole host, and hosted Auth is no longer a rollback target. See
   `docs/snippets-deployment.md`.)
3. Catch-up for what hosted Auth wrote in between, once the console and `sb.capgo.app` no
   longer reach it (after steps 1-2, so nothing writes there while it runs): paste
   `scripts/ops/auth_cf_catch_up.sql` into the SQL editor and run it. It adds what hosted Auth created since the copy (accounts,
   SSO providers, identities, MFA factors, sessions and refresh tokens of accounts present
   here), copies passwords changed there, ends copied sessions signed out there and refresh
   tokens revoked there, prints what it did, and re-enables nothing.
4. Check again in the Supabase dashboard that hosted sign-ups are off.
5. Check: row counts of `auth` vs `auth_cf` (users, identities, mfa_factors, sso_providers,
   sessions), a session from before the switch still refreshing, login with TOTP, a
   password reset link from the email, one SSO login per provider.
6. Once hosted Auth's tokens have expired (`GOTRUE_JWT_EXP`, 7 days after the switch):
   remove hosted's key from `GOTRUE_JWT_KEYS`, push, and check that a token signed with it
   is refused by the API.

The legacy Supabase Edge Functions still verify tokens against the hosted JWKS, so keep
our key there until they are deleted.
