# Capgo: build Capacitor apps with AI, ship updates instantly

<p align='center'>
  <img src='https://capgo.app/readme-banner.svg?repo=Cap-go/capgo' alt='Capgo - Instant updates for capacitor'/>
</p>

[![Bugs](https://sonarcloud.io/api/project_badges/measure?project=Cap-go_capgo&metric=bugs)](https://sonarcloud.io/summary/new_code?id=Cap-go_capgo)
[![Security Rating](https://sonarcloud.io/api/project_badges/measure?project=Cap-go_capgo&metric=security_rating)](https://sonarcloud.io/summary/new_code?id=Cap-go_capgo)
[![Maintainability Rating](https://sonarcloud.io/api/project_badges/measure?project=Cap-go_capgo&metric=sqale_rating)](https://sonarcloud.io/summary/new_code?id=Cap-go_capgo)
[![Code Smells](https://sonarcloud.io/api/project_badges/measure?project=Cap-go_capgo&metric=code_smells)](https://sonarcloud.io/summary/new_code?id=Cap-go_capgo)
[![Lines of Code](https://sonarcloud.io/api/project_badges/measure?project=Cap-go_capgo&metric=ncloc)](https://sonarcloud.io/summary/new_code?id=Cap-go_capgo)
[![Technical Debt](https://sonarcloud.io/api/project_badges/measure?project=Cap-go_capgo&metric=sqale_index)](https://sonarcloud.io/summary/new_code?id=Cap-go_capgo)
[![Reliability Rating](https://sonarcloud.io/api/project_badges/measure?project=Cap-go_capgo&metric=reliability_rating)](https://sonarcloud.io/summary/new_code?id=Cap-go_capgo)
[![Duplicated Lines (%)](https://sonarcloud.io/api/project_badges/measure?project=Cap-go_capgo&metric=duplicated_lines_density)](https://sonarcloud.io/summary/new_code?id=Cap-go_capgo)
[![Vulnerabilities](https://sonarcloud.io/api/project_badges/measure?project=Cap-go_capgo&metric=vulnerabilities)](https://sonarcloud.io/summary/new_code?id=Cap-go_capgo)
[![CodSpeed](https://img.shields.io/endpoint?url=https://codspeed.io/badge.json)](https://codspeed.io/Cap-go/capgo?utm_source=badge)
[![Known Vulnerabilities](https://snyk.io/test/github/Cap-go/capgo/badge.svg)](https://snyk.io/test/github/Cap-go/capgo)
![GitHub license](https://img.shields.io/github/license/Cap-go/capgo)
[![Bump version](https://github.com/Cap-go/capgo/actions/workflows/bump_version.yml/badge.svg)](https://github.com/Cap-go/capgo/actions/workflows/bump_version.yml)
[![Build source code and send to Capgo](https://github.com/Cap-go/capgo/actions/workflows/build_and_deploy.yml/badge.svg)](https://github.com/Cap-go/capgo/actions/workflows/build_and_deploy.yml)
<a href="#badge">
<img alt="semantic-release" src="https://img.shields.io/badge/%20%20%F0%9F%93%A6%F0%9F%9A%80-semantic--release-e10079.svg">
</a>
<a href="https://commitizen.github.io/cz-cli/"><img alt="Commitizen friendly" src="https://img.shields.io/badge/commitizen-friendly-brightgreen.svg"></a>

<br>

<div align="center">
  <h2><a href="https://capgo.app/?ref=plugin"> ➡️ Get Instant updates for your App with Capgo </a></h2>
  <h2><a href="https://capgo.app/consulting/?ref=plugin"> Missing a feature? We’ll build the plugin for you 💪</a></h2>
</div>
<br>

Capgo is the AI-ready platform to build, ship, and maintain Capacitor apps:
Capacitor skills and MCP servers for AI coding agents (Claude Code, Codex,
Cursor, Copilot, Gemini CLI), maintained Capacitor plugins, cloud native
iOS/Android builds with App Store and Google Play publishing, live updates with
channels and rollback, and release monitoring.

This repository is the open-source core of [Capgo](https://capgo.app/): the web
console, the backend API (Cloudflare Workers + Supabase, including the hosted
MCP endpoint), and the `@capgo/cli` workspace (including the local MCP server).

- [Capacitor skills for AI agents](https://capgo.app/skills/)
- [AI agent setup](https://capgo.app/agents/)
- [Capgo MCP docs](https://capgo.app/docs/ai/mcp/)
- [Cloud native builds](https://capgo.app/native-build/)
- [Capacitor plugins](https://capgo.app/plugins/)
- [AI tools for Capacitor](https://capgo.app/best/ai-tools-for-capacitor/)

## Use with AI coding agents

[![Cap-go/capgo.app MCP server](https://glama.ai/mcp/servers/Cap-go/capgo.app/badges/score.svg)](https://glama.ai/mcp/servers/Cap-go/capgo.app)

Install the Capgo Capacitor skills in your agent (Claude Code, Codex, Cursor,
Copilot, Gemini CLI):

```bash
npx skills add Cap-go/capgo-skills
```

Connect the Capgo MCP server so the agent can manage apps, channels, bundles,
native builds, and stats:

- Hosted MCP: `https://api.capgo.app/mcp` ([docs](https://capgo.app/docs/ai/mcp/))
- MCP Events on the hosted server: subscribe with `events/subscribe` or `capgo_subscribe_events` for `build.succeeded`, `build.failed`, `bundle.uploaded`, and `bundle.deployed` (Standard Webhooks delivery).
- Local MCP (served by the CLI in this repo): `npx @capgo/cli@latest mcp` (stdio only; event callbacks require the hosted MCP).

Per-agent setup instructions are at [capgo.app/agents](https://capgo.app/agents/).

### Tell us when the docs fall short

Agents (and humans) can report a confusing, missing, or wrong docs page straight to the Capgo docs team while implementing:

- MCP tool: `capgo_submit_doc_feedback` (hosted `https://api.capgo.app/mcp` and local `npx @capgo/cli@latest mcp`)
- CLI: `npx @capgo/cli@latest docs feedback --page /docs/cli/reference/mcp/ --kind question --message "Where is the OAuth callback URL documented?"`

Kinds are `question`, `frustration`, `bug`, and `suggestion`. Known secret shapes (Capgo API keys, JWTs, emails, `password=` style values) are scrubbed before storage, duplicates are merged by page, message, and organization for 7 days, and submissions are rate limited per API key or client IP.

### Hosted MCP: accurate tool hints and read-only build status

OpenAI and other remote MCP clients rely on tool annotations (`readOnlyHint`, `destructiveHint`) to decide when to ask for confirmation. The hosted server at `https://api.capgo.app/mcp` now documents bundle upload and credentials upload as destructive, and polls native cloud build status through a read-only path that does not sync `build_requests`, record build minutes, cancel timed-out jobs, or emit webhooks. HTTP `/build/status` and the CLI still persist on every poll.

When a hosted MCP poll sees a job still `running` past the app's configured timeout, the payload includes `timeout_exceeded` and `timeout_warning` so agents can call `capgo_cancel_build` or wait for Capgo reconciliation instead of polling indefinitely. See [Capgo MCP docs](https://capgo.app/docs/ai/mcp/). Website documentation updates for hosted build polling are tracked in [Cap-go/website](https://github.com/Cap-go/website) and may lag this repository until published.

## Features

- ☁️ Cloud / Self hosted Support: Use our [Cloud](https://capgo.app/) to manage
  your app updates or yours.
- 📦 Bundle Management: Download, assign to channel, rollback.
- 📺 Channel Support: Use channels to manage different environments.
- 🎯 Set Channel to specific device to do QA or debug one user.
- 🔄 Auto Update: Automatically download and set the latest bundle for the app.
- ✅ Official Appflow alternative: our Capacitor updater plugin is the official alternative to Ionic Appflow.
- 🛟 Rollback: Reset the app to last working bundle if an incompatible bundle
  has been set.
- 🔁 **Delta Updates**: Make instant updates by only downloading changed files.
- 🔒 **Security**: Encrypt and sign each updates with best in class security
  standards.
- ⚔️ **Battle-Tested**: Used in more than 3000 projects.
- 📊 View your deployment statistics
- 🔋 Supports Android and iOS
- ⚡️ Capacitor 8/7/6/5 support
- 🌐 **Open Source**: Source code licensed under GNU AFFERO GENERAL PUBLIC LICENSE
  (public forks must use their own branding; private internal self-hosting is
  fine, see [Trademarks and forks](#trademarks-and-forks))
- 🌐 **Open Source Backend**: Self install
  [our backend](https://github.com/Cap-go/capgo) in your infra

### Security updates

The Capgo console shows **published** Capacitor security advisories and optional email
alerts for your apps. The `security_updates` email preference defaults to off; turn it on
under Account settings, Notifications. Per app, open Observe, Security updates to review
matches against native package versions already reported on bundles. Public docs:
[Notifications security advisories](https://capgo.app/docs/webapp/notifications-security-advisories/),
[Observe security updates](https://capgo.app/docs/webapp/observe-security-updates/),
[website #1413](https://github.com/Cap-go/website/pull/1413),
[Console security updates](https://github.com/Cap-go/website/pull/1394), and
[Security advisories feature](https://github.com/Cap-go/website/pull/1393).

<br>

## Usage

Cloudflare Workers serve the API, plugin endpoints, files, triggers and
scheduled jobs. Capgo Cloud uses PostgreSQL on PlanetScale. The local
development stack uses Supabase for database, auth and storage services.

The API Worker's Queue Durable Objects process pgmq queues. In production,
preprod and local development, `QUEUE_DO_ROUTING=on` sends `plugin_state_sync`
and `updates_cache_purge` wakeups through `API_SELF`. The self-hosted Docker
Compose stack routes these requests through `capgo-proxy` to the API Worker.
See [Self-hosting: getting started](https://capgo.app/docs/self-hosting/getting-started/).

## Why Cloudflare Workers

The backend used to run on both Supabase Edge Functions and Cloudflare
Workers. At roughly 50 million devices, Workers cost about a tenth as much
for our traffic. Using Workers for all endpoints also lets us run the same
handlers locally and in production.

## Project structure (self-hosting map)

If you're self-hosting, the key pieces live in a few top-level directories:

- `backend/` - Database, auth and storage
  - `backend/functions/_backend/` - Backend implementation served by the
    Cloudflare Workers. The folder name is historical.
    - `public/` - Public API routes used by customers and apps
    - `private/` - Internal API routes for the console and ops tooling
    - `plugin_runtime/` - Plugin endpoints (updates, stats, channel_self, etc.)
    - `triggers/` - Database triggers, queue consumers and CRON handlers
  - `backend/migrations/` - Database schema and RLS policies
  - `backend/seed.sql` - Local seed data for tests/dev
- `backend/schemas/prod.sql` - Production schema dump (reference only)
- `cloudflare_workers/` - **Required** Cloudflare Workers: `api/`, `plugin/`,
  `files/` (entry points and `cloudflare.config.ts` deploy config)
  - `cloudflare_workers/snippet/` - Geo routing for replicas ([automatic deployment of all snippets](docs/snippets-deployment.md))
  - Worker entry points and deploy config live here
- `src/` - Frontend Vue 3 web console (Vite + Tailwind + DaisyUI)
  - `src/pages/` - File-based routes
  - `src/components/` - Reusable UI components
  - `src/services/` - API clients and integrations
  - `src/stores/` - Pinia stores
- `sql/` - Raw SQL helpers and maintenance scripts
- `scripts/` - Dev/build scripts used by CI and local tooling
- `tests/` - Backend Vitest tests (run in parallel)
- `playwright/` - Frontend E2E tests
- `docs/` - Extra documentation and guides
- `android/`, `ios/` - Capacitor native projects (mobile builds)

Self-hosting and forking are welcome, but the license covers the code only.
Public forks and services presented to others must use their own name and
branding; see
[Trademarks and forks](#trademarks-and-forks).

Quick self-hosting path:

1. `backend/` provides the database, auth and storage.
2. `cloudflare_workers/` (API, plugin, files) serves every endpoint. Locally,
   `bun backend` runs them with wrangler.
3. `src/` is the web console you point to your API worker (`API_DOMAIN`).

Queue wakeups go to `public.http_dispatch_outbox` (`'*'` in
`public.http_dispatch_targets`), which the API worker's `QueueDispatcher`
drains every second, so the API worker must run for queues to make progress.
The Docker Compose stack in `selfhost/` runs all of this; see
[Self-hosting: getting started](https://capgo.app/docs/self-hosting/getting-started/).

## Backend endpoints (what lives where)

The backend is split by responsibility to keep routes clear and access scoped:

- `backend/functions/_backend/public/` - **Public API** exposed to customers.
  This is the documented API on the website for customers that want to interact
  with Capgo programmatically (apps, channels, bundles, devices, etc.).
- `backend/functions/_backend/private/` - **Private API** used internally.
  The console (web UI) uses this heavily for admin/ops workflows. It is not
  publicly accessible. Some UI flows still use the public API where appropriate.
- `backend/functions/_backend/plugin_runtime/` - **Plugin API** used by the
  `@capgo/capacitor-updater` plugin running inside apps:
  - `plugins/updates` - device update checks and bundle download flow
  - `plugins/stats` - upload usage stats from devices
  - `plugins/channel_self` - allow a device to opt into a channel (QA/debug)
- `backend/functions/_backend/triggers/` - **Triggers & CRON** for automated
  backend jobs (queue consumers, scheduled tasks, DB-triggered flows).

When self-hosting, you generally expose `public` + `plugin_runtime` (via the
API and plugin Workers). `private`
should stay internal and locked down. `triggers` runs automatically.

## Production schema (prod.sql)

`backend/schemas/prod.sql` is a schema dump of the production database. It is
generated via `bun run schemas` (`pg_dump` 18 in Docker, same filters as
`supabase db dump`; it reads `TYPES_DB_URL`, or the local `bun run db:up`
database when unset) and is meant for reference/diffing, not as a source of truth. All actual schema changes live in
`backend/migrations/`.

## Documentation

https://github.com/Cap-go/capacitor-updater/wiki/Capgo-Sandbox-App

- [Changing Supabase](backend/migration_guide.md)

## Plugins

All the following official plugins are already installed and pre-configured:

- [Action Sheet](https://github.com/ionic-team/capacitor-plugins/tree/main/action-sheet) -
  Provides access to native Action Sheets.
- [App](https://github.com/ionic-team/capacitor-plugins/tree/main/app) - Handles
  high level App state and events.
- [App Launcher](https://github.com/ionic-team/capacitor-plugins/tree/main/app-launcher) -
  Allows to check if an app can be opened and open it.
- [Browser](https://github.com/ionic-team/capacitor-plugins/tree/main/browser) -
  Provides the ability to open an in-app browser and subscribe to browser
  events.
- [Camera](https://github.com/ionic-team/capacitor-plugins/tree/main/camera) -
  Provides the ability to take a photo with the camera or choose an existing one
  from the photo album.
- [Clipboard](https://github.com/ionic-team/capacitor-plugins/tree/main/clipboard) -
  Enables copy and pasting to/from the system clipboard.
- [Device](https://github.com/ionic-team/capacitor-plugins/tree/main/device) -
  Exposes internal information about the device, such as the model and operating
  system version, along with user information such as unique ids.
- [Dialog](https://github.com/ionic-team/capacitor-plugins/tree/main/dialog) -
  Provides methods for triggering native dialog windows for alerts,
  confirmations, and input prompts.
- [Filesystem](https://github.com/ionic-team/capacitor-plugins/tree/main/filesystem) -
  Provides a NodeJS-like API for working with files on the device.
- [Geolocation](https://github.com/ionic-team/capacitor-plugins/tree/main/geolocation) -
  Provides simple methods for getting and tracking the current position of the
  device using GPS, along with altitude, heading, and speed information if
  available.
- [Haptics](https://github.com/ionic-team/capacitor-plugins/tree/main/haptics) -
  Provides physical feedback to the user through touch or vibration.
- [Keyboard](https://github.com/ionic-team/capacitor-plugins/tree/main/keyboard) -
  Provides keyboard display and visibility control, along with event tracking
  when the keyboard shows and hides.
- [Local Notifications](https://github.com/ionic-team/capacitor-plugins/tree/main/local-notifications) -
  Provides a way to schedule device notifications locally (i.e. without a server
  sending push notifications).
- [Motion](https://github.com/ionic-team/capacitor-plugins/tree/main/motion) -
  Tracks accelerometer and device orientation (compass heading, etc.).
- [Network](https://github.com/ionic-team/capacitor-plugins/tree/main/network) -
  Provides network and connectivity information.
- [Push Notifications](https://github.com/ionic-team/capacitor-plugins/tree/main/push-notifications) -
  Provides access to native push notifications.
- [Screen Reader](https://github.com/ionic-team/capacitor-plugins/tree/main/screen-reader) -
  Provides access to TalkBack/VoiceOver/etc. and Provides simple text-to-speech
  capabilities for visual accessibility.
- [Share](https://github.com/ionic-team/capacitor-plugins/tree/main/share) -
  Provides methods for sharing content in any sharing-enabled apps the user may
  have installed.
- [Splash Screen](https://github.com/ionic-team/capacitor-plugins/tree/main/splash-screen) -
  Provides methods for showing or hiding a Splash image.
- [Status Bar](https://github.com/ionic-team/capacitor-plugins/tree/main/status-bar) -
  Provides methods for configuring the style of the Status Bar, along with
  showing or hiding it.
- [Storage](https://github.com/ionic-team/capacitor-plugins/tree/main/storage) -
  Provides a simple key/value persistent store for lightweight data.
- [Text Zoom](https://github.com/ionic-team/capacitor-plugins/tree/main/text-zoom) -
  Provides the ability to change Web View text size for visual accessibility.
- [Toast](https://github.com/ionic-team/capacitor-plugins/tree/main/toast) -
  Provides a notification pop up for displaying important information to a user.
  Just like real toast!

## Tests

Tests are split by backend (API/plugin), CLI, database SQL, and frontend:

- `tests/` - Backend Vitest tests (API + plugin + CLI)
- `playwright/e2e/` - Frontend Playwright tests
- `backend/tests/` - SQL tests for functions, RLS, and DB logic

Backend test groups (Vitest):

- API tests: public/private endpoints and general backend behavior
- Plugin tests: `tests/updates*.test.ts`, `tests/stats*.test.ts`,
  `tests/channel_self*.test.ts`
- CLI tests: `tests/cli*.test.ts` (CLI auth, upload, metadata, etc.)

Run tests:

Integration tests need the local stack (`bun run db:up -- --auth && bun run db:provision`)
and the local Cloudflare Workers (`bun run backend:workers`) running.

```bash
bun test:all
bun test:backend
bun test:cli
bun test:front

# CLI workspace
bun run cli:build
bun run cli:test
bun run cli:check

# Legacy aliases kept for compatibility
bun test:local
bun test:all:local
bun test:cli:local

# Database pgTAP tests (backend/tests) and SQL-only integration tests
bun run db:test
bun run test:db

# The CI worker configs
bun test:cloudflare:all
bun test:cloudflare:backend
bun test:cloudflare:updates

# Local Cloudflare Workers (required for every integration test)
bun run backend:workers
```

Notes:

- Tests run in parallel across files. If a test mutates shared data, add
  dedicated seed data in `backend/seed.sql`.
- The repository is a Bun workspace monorepo. The Capgo app lives at the root
  and the CLI lives in `cli/`.
- Capgo's Vitest CLI coverage now resolves the local `cli/` workspace by
  default, so monorepo changes are exercised together.
- SQL tests in `backend/tests/` are run by `bun run db:test` (pgTAP over psql).
- Start the local stack first (`bun run db:up -- --auth && bun run db:provision`,
  worktree-isolated).

## Dev contribution

### Clone

Use a blobless clone. It downloads the full commit history but fetches old file
contents only when you need them, so it is much smaller than a full clone:

```bash
git clone --filter=blob:none https://github.com/Cap-go/capgo.app.git
```

Use `--depth 1` instead when you only need the current code (for example in a
throwaway CI job).

### Coding Style

- Use Composition API with
  [`<script setup>` SFC syntax](https://github.com/vuejs/rfcs/pull/227)
- [ESLint](https://eslint.org/) with
  [@antfu/eslint-config](https://github.com/antfu/eslint-config), single quotes,
  no semi.

### Dev tools

- [TypeScript](https://www.typescriptlang.org/)
- [bun](https://bun.sh/) - fast javascript runtime, package manager, bundler,
  test runner an all-in-one toolkit
- [critters](https://github.com/GoogleChromeLabs/critters) - Critical CSS
- [Cloudflare](https://www.cloudflare.com/) - zero-config deployment
- [VS Code Extensions](./.vscode/extensions.json)
  - [Vite](https://marketplace.visualstudio.com/items?itemName=antfu.vite) -
    Fire up Vite server automatically
  - [Volar](https://marketplace.visualstudio.com/items?itemName=johnsoncodehk.volar) -
    Vue 3 `<script setup>` IDE support
  - [i18n Ally](https://marketplace.visualstudio.com/items?itemName=lokalise.i18n-ally) -
    All in one i18n support
  - [Windi CSS Intellisense](https://marketplace.visualstudio.com/items?itemName=voorjaar.windicss-intellisense) -
    IDE support for Windi CSS
  - [ESLint](https://marketplace.visualstudio.com/items?itemName=dbaeumer.vscode-eslint)


### Deploy on Cloudflare Pages

Use the CLI to deploy to preprod

```bash
bun run dev-build
# then deploy
bun run deploy:cloudflare:console:preprod
```

or Prod

```bash
bun run build
# then deploy
bun run deploy:cloudflare:console:prod
```

### Development

You will need to start each local server in separate terminals.

Before continuing, ensure you have the following installed:

- [Docker](https://www.docker.com/)
- [bun](https://bun.sh/) (>= 1.5.0; install via the [official Bun installer](https://bun.sh/docs/installation), or run `bun upgrade` if already installed)

#### Start the local stack

[!WARNING] ⚠️ Ensure Docker is running.

```bash
bun run db:up -- --auth
bun run db:provision
```

This starts, per git worktree, Postgres 18 with pg_cron (like production) and our
GoTrue (`cloudflare_workers/gotrue`) behind a gateway at `<SUPABASE_URL>/auth/v1`, then
applies the migrations and `backend/seed.sql`. `bun run db:env` prints the URLs and
keys for the current worktree; `bun run db:with-env -- <command>` runs a command with
them. `bun run reset` starts again from a fresh seeded database, and `bun run db:down`
stops the containers and deletes their data.

#### Start the backend (Cloudflare Workers) locally

```bash
bun run backend:workers
```

This runs the API (`http://127.0.0.1:8787`), plugin (`:8788`) and files
(`:8789`) workers with wrangler, plus the local queue dispatcher. `bun backend`
starts the local stack and the workers in one command.

#### Start Frontend locally

```bash
bun install
bun serve:local
```

#### Login

Visit http://localhost:5173

There are two login credentials you can use:

| Account    | Username        | Password   |
| ---------- | --------------- | ---------- |
| Demo User  | test@capgo.app  | testtest   |
| Admin User | admin@capgo.app | adminadmin |

The _demo user_ account has some demo data in it. If the data is not fresh, just
reset the db with `bun run reset`. The seed has been made in a way that
ensures the data is always fresh.

The _admin user_ account has administration rights so the user can impersonate
other users. You can find the interface for that in the "Account" section.

#### Local DB Reset

[!WARNING] ⚠️ Ensure Docker is running.

This starts again from a fresh database seeded with demo data.

```bash
bun run reset
```

### Deploy Supabase self hosted

To deploy the supabase instance in self-hosted, use the
[Supabase official guide](https://supabase.com/docs/guides/self-hosting).
Supabase only hosts the database, auth and storage: apply the migrations with
`bunx supabase db push` (copying `backend/{config.toml,migrations,templates}` into a temporary `--workdir/supabase` directory, as shown below, because Supabase CLI v3 rejects symlinked `config.toml` `content_path` targets outside `--workdir`) and deploy the Cloudflare Workers below.

### Deploy Supabase cloud

To deploy the Supabase instance on cloud, you need a paid account, which costs
$25/month.

Link the project to the cloud with the following command:

```bash
(
  set -e
  workdir="$(mktemp -d)"
  trap 'rm -rf "$workdir"' EXIT
  mkdir -p "$workdir/supabase"
  cp "$PWD/backend/config.toml" "$workdir/supabase/"
  cp -R "$PWD/backend/migrations" "$PWD/backend/templates" "$workdir/supabase/"
  bunx supabase link --workdir "$workdir"
  test -f "$workdir/supabase/.temp/project-ref"
  rm -rf "$PWD/backend/.temp"
  mkdir -p "$PWD/backend/.temp"
  cp -R "$workdir/supabase/.temp/." "$PWD/backend/.temp/"
  echo "Linked project: $(cat "$PWD/backend/.temp/project-ref")"
)
```

https://supabase.com/docs/reference/cli/supabase-link

Then you need to push the migrations to the cloud with the following command:

```bash
(
  set -e
  workdir="$(mktemp -d)"
  trap 'rm -rf "$workdir"' EXIT
  mkdir -p "$workdir/supabase"
  cp "$PWD/backend/config.toml" "$workdir/supabase/"
  cp -R "$PWD/backend/migrations" "$PWD/backend/templates" "$workdir/supabase/"
  if [ -d "$PWD/backend/.temp" ]; then
    cp -R "$PWD/backend/.temp" "$workdir/supabase/.temp"
  fi
  bunx supabase db push --workdir "$workdir" --linked
)
```

https://supabase.com/docs/reference/cli/supabase-migration-up

And, if you declare storage buckets in `backend/config.toml`, seed them on the linked project (pass `--remote` instead of `--linked` with Supabase CLI v3):

```bash
(
  set -e
  workdir="$(mktemp -d)"
  trap 'rm -rf "$workdir"' EXIT
  mkdir -p "$workdir/supabase"
  cp "$PWD/backend/config.toml" "$workdir/supabase/"
  cp -R "$PWD/backend/migrations" "$PWD/backend/templates" "$workdir/supabase/"
  if [ -d "$PWD/backend/.temp" ]; then
    cp -R "$PWD/backend/.temp" "$workdir/supabase/.temp"
  fi
  bunx supabase seed buckets --workdir "$workdir" --linked
)
```

https://supabase.com/docs/reference/cli/supabase-seed-buckets

### Deploy the Cloudflare Workers (API, plugin, files)

Every endpoint runs on three workers configured in
`cloudflare_workers/{api,plugin,files}/cloudflare.config.ts`. Add your own mode
(an entry of `modes`) to each one, deploy it with
`bun scripts/cloudflare.ts deploy <worker> <mode>` (set `CLOUDFLARE_API_TOKEN`,
or run `bunx cf auth login` first), and upload its secrets with
`bunx wrangler secret bulk <env file> --name <worker name>` (the same values as
`backend/functions/.env`, plus `CLOUDFLARE_FUNCTION_URL` and
`FILES_PUBLIC_URL`). Add `--dry-run` to check a deploy without uploading it.
Organization invitation emails depend on Bento (`BENTO_PUBLISHABLE_KEY`,
`BENTO_SECRET_KEY`, `BENTO_SITE_UUID` in the API worker secrets).

### Supabase Edge Functions (retired on Capgo cloud)

Capgo Cloud moved its database to PlanetScale on 2026-12-16. Releases push
migrations directly to the database and deploy nothing to the old Supabase
project. The repository no longer contains Supabase Edge Functions or Deno
code: the old `triggers` function was removed. Every Capgo Cloud
endpoint runs on the Cloudflare Workers, pgmq queues run on Queue Durable
Objects, purge and state-sync wakeups route through `API_SELF` (`QUEUE_DO_ROUTING=on`), and
the `legacy_cli_manifest_warning` snippet redirects every
`sb.capgo.app/functions/v1/*` request to the matching Cloudflare Worker.

Self-hosted installs should use the Docker Compose stack (which runs the
Cloudflare Workers runtime): [Self-hosting: getting started](https://capgo.app/docs/self-hosting/getting-started/).

### Environment Variables for Self-Hosted Deployments

By default, the configuration uses Capgo production values from [configs.json](configs.json). For self-hosted deployments, you **must override** all configuration values using environment variables.

#### Required Environment Variables

All configuration keys from `configs.json` can be overridden by setting their uppercase equivalent as environment variables:

| Environment Variable | Description | Default (Prod) | Required for Self-Hosted |
|---------------------|-------------|----------------|--------------------------|
| `BASE_DOMAIN` | Console domain | `console.capgo.app` | ✅ Yes |
| `API_DOMAIN` | API domain (the console only talks to this API) | `api.capgo.app` | ✅ Yes |
| `CAPTCHA_KEY` | Turnstile captcha key | Capgo production key | ⚠️ Optional |

#### Example Self-Hosted Configuration

```bash
# .env file for self-hosted deployment
BASE_DOMAIN=console.yourdomain.com
API_DOMAIN=api.yourdomain.com
CAPTCHA_KEY=your-turnstile-key
```

#### Bento Email Variables

If you want organization invitation emails to work, you also need to configure
these Bento environment variables:

```bash
BENTO_PUBLISHABLE_KEY=your-bento-publishable-key
BENTO_SECRET_KEY=your-bento-secret-key
BENTO_SITE_UUID=your-bento-site-uuid
```

#### How It Works

The configuration system (`scripts/utils.mjs`) checks for environment variables first:
1. If an uppercase environment variable exists (e.g., `API_DOMAIN`), it uses that value
2. Otherwise, it falls back to the appropriate value from `configs.json` based on the branch (`prod`, `preprod`, or `local`)

**Important:** Without setting these environment variables, your self-hosted instance will attempt to connect to Capgo's production infrastructure, which will fail.

### Build

To build the web app in mobile, in order to push to mobile stores, run:

```bash
bun install
bun mobile
```

And you will see the generated files in the `dist` directory, ready to be served
on stores.

## License

All code in this repository, including the `cli/` workspace, is licensed under
the [GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE). The
`LICENSE` file is the authoritative license text.

## Trademarks and forks

The AGPL-3.0 license covers **only the code** (source and works built from it).
It does not grant any rights to Digital Shift OU's trademarks, branding, or
trade dress, including the **Capgo** name, wordmark, logos, and application
icons. This has always been the case; this section only makes it explicit.

If you fork, redistribute, host, or build on Capgo's source code:

- **Use your own name and branding.** Replace the Capgo name, wordmark, logos,
  and application icons in any public fork, redistributed build, hosted
  service, or self-hosted service presented to others, website, package, or app
  store listing. Truthful, plain-text attribution is allowed as described in
  [TRADEMARK.md](./TRADEMARK.md). Private internal self-hosting is fine.
- **Make it clear that your project is not Capgo.** State clearly that your
  project is unofficial and not affiliated with or endorsed by Capgo or Digital
  Shift OU.

See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.
