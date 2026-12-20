# Cloudflare Workers Testing Guide

This guide explains how the tests run against the local Cloudflare Workers.

## Overview

Every endpoint is a Cloudflare Worker, in production and locally (wrangler).
All integration tests call the local workers. The local stack
(`bun run db:up -- --auth`) provides the database (Postgres 18 with pg_cron, like
production) and auth (our GoTrue behind `<SUPABASE_URL>/auth/v1`); the workers'
S3 calls go to a local S3 front over their R2 bucket. pgmq queues run on the API
worker's Queue Durable Objects, and the API worker takes the `plugin_state_sync`
and `updates_cache_purge` wakeups itself, so no Supabase Edge Function runs
locally.

## Architecture

The application has three Cloudflare Workers:

1. **API Worker** (port 8787): Handles most API endpoints
   - `/bundle`, `/app`, `/device`, `/channel`, `/apikey`, `/organization`,
     `/statistics`
   - Private endpoints: `/private/*`
   - Trigger endpoints for cron jobs and database triggers

2. **Plugin Worker** (port 8788): Handles plugin-specific endpoints
   - `/updates`, `/channel_self`, `/stats`, `/ok`, `/latency`

3. **Files Worker** (port 8789): Handles file operations
   - File upload and download

4. **Local S3 front** (port 8790, local only): S3 API over the files worker's
   R2 bucket (`scripts/local-s3-r2.ts`). The workers' `S3_*` settings point at
   it, so presigned uploads and downloads use the same bucket, like R2 in prod.

## Prerequisites

1. The local stack must be running: `bun run db:up -- --auth` (Postgres 18 and our GoTrue)
2. Database must be provisioned and seeded: `bun run db:provision`
3. Environment variables must be configured in `cloudflare_workers/.env.local`
   Note: `./scripts/start-cloudflare-workers.sh` takes the stack URLs and keys from `bun run db:env` to match your local instance, and also sets Cloudflare-local defaults like `CLOUDFLARE_FUNCTION_URL`. Values already exported in your shell (`SUPABASE_URL`, `SUPABASE_DB_URL`, the keys) win over `db:env`; unset stale ones, or run the tests through `bun run db:with-env -- <command>` so the Workers and the tests use the same stack.
## Running Tests

### Option 1: Manual Setup (Recommended for Development)

1. Start the Cloudflare Workers:

   ```bash
   ./scripts/start-cloudflare-workers.sh
   ```

   This will start all three workers in the background. Press Ctrl+C to stop
   them.

   `wrangler dev` refuses a `compatibility_date` that is still in the future, so this script runs Wrangler with `--compatibility-date` set to today in UTC (override with `WRANGLER_DEV_COMPATIBILITY_DATE`). Deployed Workers still use the date in each `cloudflare.config.ts`.

2. In another terminal, run the tests:
   ```bash
   bun test:cloudflare:all
   ```

### Option 2: Individual Test Suites

You can run specific test suites:

```bash
# Run all Cloudflare tests (excluding CLI tests)
bun test:cloudflare:backend

# Run only update-related tests
bun test:cloudflare:updates
```

### Option 3: Quick Test (Single Command)

For a quick test run without keeping workers alive:

```bash
# Start workers in background, run tests, then stop workers
./scripts/start-cloudflare-workers.sh &
WORKERS_PID=$!
sleep 5
bun test:cloudflare:all
kill $WORKERS_PID
```

## Environment Variables

The tests use the following environment variables (set automatically by every
`vitest.config*.ts` from `CLOUDFLARE_WORKER_PORT_OFFSET`):

- `CLOUDFLARE_API_URL=http://127.0.0.1:8787` - API Worker URL
- `CLOUDFLARE_PLUGIN_URL=http://127.0.0.1:8788` - Plugin Worker URL
- `CLOUDFLARE_FILES_URL=http://127.0.0.1:8789` - Files Worker URL

## How It Works

The test utilities (`tests/test-utils.ts`) automatically route requests to the
correct worker:

- Plugin endpoints (`/updates`, `/channel_self`, `/stats`) → Plugin Worker
  (8788)
- All other endpoints → API Worker (8787)

This is done via the `getEndpointUrl()` helper function which determines the
correct worker based on the endpoint path.

## `/functions/v1` paths

`QueueDispatcher` sends pgmq wakeups to the queue's Durable Object through
`QUEUE_CONSUMER`. With `QUEUE_DO_ROUTING=on`, it sends `updates_cache_purge`
and `plugin_state_sync` wakeups to the API Worker through `API_SELF`.

In production, the
`legacy_cli_manifest_warning` snippet forwards any external
`sb.capgo.app/functions/v1/*` request to the matching Cloudflare Worker. The
workers themselves do not mount `/functions/v1` prefixes.

## Troubleshooting

### Workers won't start

```bash
# Check if ports are already in use
lsof -i :8787
lsof -i :8788
lsof -i :8789

# Kill any existing wrangler processes
pkill -f "wrangler dev"
```

### Tests timeout

- Ensure the local stack is running: `docker ps` shows `capgo-db-…-db-1`, `-auth-1` and `-gateway-1`
- Check workers are responding:
  ```bash
  curl http://127.0.0.1:8787/ok
  curl http://127.0.0.1:8788/ok
  ```

### Database connection issues

- Verify `internal/cloudflare/.env.local` has correct database credentials
- Reset database: `bun run reset`

## CI/CD Integration

To run Cloudflare Worker tests in CI:

```yaml
- name: Start the local stack
  run: bun run db:up -- --auth && bun run db:provision

- name: Start Cloudflare Workers
  run: ./scripts/start-cloudflare-workers.sh &

- name: Wait for workers
  run: sleep 5

- name: Run tests
  run: bun test:cloudflare:all

- name: Stop workers
  run: pkill -f "wrangler dev"
```

## Development Tips

1. **Keep workers running**: Start workers once and run tests multiple times for
   faster iteration
2. **Watch mode**: Wrangler supports hot reload, changes to backend code will
   automatically restart workers
3. **Debug mode**: Add `--log-level debug` to wrangler commands in the start
   script for verbose logging
4. **Separate terminal**: Run workers in a dedicated terminal to see logs in
   real-time
