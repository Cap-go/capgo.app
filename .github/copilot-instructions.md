# Capgo AI Coding Agent Instructions

## Pull Request Lifecycle (MANDATORY)

Follow **`AGENTS.md` → “Pull Request Lifecycle (MANDATORY for every agent)”** exactly:

1. Keep the PR a **draft** while coding.
2. When implementation is done and **all CI is green**, mark the PR **Ready for review** (that starts automatic AI review — not human review).
3. Wait for AI review; fix **every** comment until zero threads remain and AI is clear.
4. **Only then** ping a human.

Never ping a human while the PR is draft, CI is red/pending, AI review is unfinished, or any review thread is still open.

## Project Overview

Capgo is a live update platform for Capacitor apps, consisting of:
- **Frontend**: Vue 3 SPA built with Vite, Tailwind CSS, and DaisyUI
- **Backend**: Cloudflare Workers serve all endpoints, including triggers
- **Database**: PostgreSQL on PlanetScale in production
- **Mobile**: Capacitor iOS/Android apps with OTA update capabilities

## Critical Architecture Patterns

### Backend deployment

QueueDispatcher sends pgmq wakeups to Queue Durable Objects via `QUEUE_CONSUMER`.
In prod, preprod and local development, `QUEUE_DO_ROUTING=on` routes cache
purges and plugin state sync through `API_SELF`. Self-hosted Compose uses
`capgo-proxy`. Capgo Cloud no longer deploys Supabase Edge Functions.

Code lives in `backend/functions/_backend/`. Workers are split:
- **API Worker** (8787): `/bundle`, `/app`, `/device`, `/channel`, `/private/*`, `/triggers`
- **Plugin Worker** (8788): `/updates`, `/channel_self`, `/stats` 
- **Files Worker** (8789): File upload/download operations

Use `cloudflare_workers/{api,plugin,files}/index.ts` to see routing. All routes use Hono framework (`createHono` from `utils/hono.ts`).

### Database Layer: Postgres

Primary data stays in PostgreSQL, with read paths using region replicas and Cloudflare bindings.
- **functions**: `pg.ts` - `getPgClient()`, `getPgExecutor()` using Drizzle's standalone PostgreSQL driver (`plugin_runtime/utils/pg_driver.ts`, `pg_sql.ts`, `pg_executor.ts`)
- Static PostgreSQL queries live in `.sql` files compiled with Reylo (`bun run db:generate-queries`, `bun run db:check-queries`; see `docs/reylo.md`)

**Never edit committed migrations** in `backend/migrations/`. Create new migrations via a temporary `--workdir` symlink (Supabase CLI expects `<workdir>/supabase/migrations`): `(workdir="$(mktemp -d)"; trap 'rm -rf "$workdir"' EXIT; ln -s "$PWD/backend" "$workdir/supabase"; bunx supabase migration new --workdir "$workdir" <feature_slug>)`.

### Request Context Flow

All endpoints receive Hono `Context` object:
```typescript
import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'

function myEndpoint(c: Context<MiddlewareKeyVariables>) {
  const requestId = c.get('requestId')  // For logging
  const apikey = c.get('apikey')        // Authenticated API key
  const auth = c.get('auth')            // Auth info (userId, authType)
}
```

Use `cloudlog({ requestId: c.get('requestId'), message: '...' })` for structured logging.

### Authentication Middleware

- API endpoints use `middlewareAPISecret` (internal) or `middlewareKey` (external API keys)
- Keys stored in `apikeys` table, validated against `owner_org` for authorization
- JWT auth available via `middlewareAuth` for user sessions
- Check `c.get('auth')?.authType` to determine 'apikey' vs 'jwt'

## Development Workflows

### Local Development Setup

```bash
# Start the local stack (required for all development): Postgres 18 + our GoTrue
bun run db:up -- --auth
bun run db:provision   # migrations + seed

# Start again from a fresh seeded database
bun run reset

# Start frontend (localhost:5173)
bun serve:local  # Uses local env

# Start the backend: the local stack + local Cloudflare Workers
bun backend  # API :8787, plugin :8788, files :8789, plus the local queue dispatcher by default
```

Test accounts (after `bun run reset`):
- `test@capgo.app` / `testtest` (demo user with data)
- `admin@capgo.app` / `adminadmin` (admin user)

### Testing Strategy

**Backend tests** (`tests/` directory, Vitest):
```bash
bun test:cloudflare:all      # All tests against the local Workers
bun test:cloudflare:backend  # Backend tests (no CLI)
bun test:cli                 # Only CLI tests (requires LOCAL_CLI_PATH=true)
```

Tests use `tests/test-utils.ts` helpers:
- `getEndpointUrl(path)` routes to correct worker based on endpoint
- Integration tests always target the local Workers (`bun run backend:workers`)
- Tests modify local database; always reset before test runs

**Frontend tests** (Playwright):
```bash
bun test:front  # E2E tests in playwright/e2e/
```

### Code Quality Commands

```bash
bun lint          # oxlint (+ oxlint-plugin-vize) and ESLint for .vue templates, frontend (src/**/*.{vue,ts,js})
bun lint:fix      # Auto-fix linting issues
bun lint:backend  # ESLint for backend (backend/**/*.{ts,js})
bun typecheck     # Vue + TypeScript type checking
bun types         # Generate Supabase types (after migrations)
```

**Never commit without running `bun lint:fix`** before validation.

## Database Conventions

### Migrations Workflow

1. Create migration: `(workdir="$(mktemp -d)"; trap 'rm -rf "$workdir"' EXIT; ln -s "$PWD/backend" "$workdir/supabase"; bunx supabase migration new --workdir "$workdir" <feature_slug>)`
2. Edit the **single migration file** until feature ships
3. Test locally: `bun run reset` (applies all migrations + seed)
4. Update `backend/seed.sql` for new/changed test fixtures
5. The release workflow applies migrations to the configured database.

**Critical rules:**
- One migration per feature, edit until merged
- Never modify previously committed migrations
- Seed data should support current tests, not historical states
- Run `bun types` after schema changes to regenerate TypeScript types

### PostgreSQL Query Patterns

Put static PostgreSQL queries in `.sql` files in your domain's `queries/` directory, generate typed bindings with `bun run db:generate-queries` (`reylo generate typescript`), and execute them with `.run(client, params)` on `getPgClient()` or `getPgExecutor()` (checked in CI via `bun run db:check-queries`; see `docs/reylo.md`):
```typescript
import { getAppPreviewById } from './queries.generated.ts'

const app = await getAppPreviewById.run(pgClient, { appId })
```

## Frontend Conventions

### Component Reuse & Composability

Before creating any new component in `src/components/`, check **`docs/frontend-ui-components.md`** and **`AGENTS.md` → “Frontend UI Components & Reuse”**:
- Reuse existing primitives (`AppPageFrame`, `PageHeader`, `SectionIntro`, `Tabs`, `DialogV2`, `BillingModal`, `InfoPopover`, `useAnchorPopover`, `DataTable`, `InfoRow`, `FormField`, `FormCheckbox`, `Toggle`, `SearchInput`, `PageLoader`, `Spinner`, `EmptyState`, `ChartCard`, `PeriodDaySelector`, `Toast`).
- Make an existing component more composable (backward-compatible props, slots, variants, or composables) instead of creating a similar component for no reason.

### Vue 3 Composition API

Use `<script setup>` syntax exclusively:
```vue
<script setup lang="ts">
import { ref } from 'vue'
import { useRoute } from 'vue-router'

const count = ref(0)
const route = useRoute()
</script>
```

### Styling Standards

- **Tailwind utility classes** for layout/spacing
- **DaisyUI components** (`d-btn`, `d-input`, `d-card`) for interactive elements
- **Konsta components** ONLY for safe area helpers (top/bottom insets)
- Color palette from `src/styles/style.css`: `--color-azure-500: #119eff` (primary), `--color-primary-500: #515271` (text/backgrounds)

Avoid custom CSS; prefer utility composition and DaisyUI theming.

### File-Based Routing

Routes auto-generated from `src/pages/` via `unplugin-vue-router`:
- `src/pages/app/[id].vue` → `/app/:id`
- Use `useRoute()` for params, `useRouter()` for navigation
- TypeScript types in `src/typed-router.d.ts` (auto-generated)

## Deployment & CI/CD

**Do not manually deploy or commit version bumps.** CI/CD handles:
- Version bumping in `package.json`
- `CHANGELOG.md` generation (semantic-release)
- Cloudflare deployment and database migrations through the release workflow

If deployment is needed (exceptional cases):
```bash
# Cloudflare Workers
bun deploy:cloudflare:api:prod
bun deploy:cloudflare:plugins:prod
```

## Key Files Reference

| Path | Purpose |
|------|---------|
| `backend/functions/_backend/` | Shared backend code for all platforms |
| `cloudflare_workers/{api,plugin,files}/index.ts` | Platform-specific entry points |
| `backend/functions/_backend/utils/hono.ts` | Hono app factory, middleware, error handling |
| `backend/functions/_backend/utils/pg.ts` | Postgres database layer |
| `tests/test-utils.ts` | Test helpers, endpoint routing, seeding |
| `scripts/utils.mjs` | Environment config, branch detection |
| `src/services/supabase.ts` | Frontend Supabase client setup |

## Common Pitfalls
1. **Mixing backend platforms**: Use shared code in `backend/functions/_backend/`
2. **Editing old migrations**: Always create new migration files
3. **Forgetting lint before commit**: `bun lint:fix` is required
4. **Hard-coding URLs**: Use `getRightKey()` from `scripts/utils.mjs` for environment-specific config
5. **Missing requestId in logs**: Always use `cloudlog({ requestId: c.get('requestId'), ... })`
6. **Importing from wrong paths**: Backend uses `./utils/`, frontend uses `~/` alias for `src/`
7. **Testing without CF Workers**: Run `./scripts/start-cloudflare-workers.sh` for full coverage

## Environment Variables

Managed in `configs.json` (local) and `internal/cloudflare/.env.*` (deployed):
- `BRANCH=local|preprod|main` selects config environment
- Local: `bun serve:local` (localhost Supabase)

Use `getRightKey(keyname)` to access environment-specific values.
