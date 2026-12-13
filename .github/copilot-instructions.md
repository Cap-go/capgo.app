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
- **Backend**: Cloudflare Workers (API, plugin, files); Supabase provides Postgres, Auth and Storage, plus the `triggers` Edge Function where the QueueDispatcher wakes the queue consumers
- **Database**: PostgreSQL via Supabase, with Cloudflare read path
- **Mobile**: Capacitor iOS/Android apps with OTA update capabilities

## Critical Architecture Patterns

### Multi-Platform Backend Deployment

The backend runs on:
1. **Cloudflare Workers** (every endpoint, ports 8787/8788/8789 locally)
2. **Supabase Edge Functions**: only `triggers`, where the QueueDispatcher wakes the queue consumers while the Queue DO rollout finishes

Code lives in `supabase/functions/_backend/`. Workers are split:
- **API Worker** (8787): `/bundle`, `/app`, `/device`, `/channel`, `/private/*`, `/triggers`
- **Plugin Worker** (8788): `/updates`, `/channel_self`, `/stats` 
- **Files Worker** (8789): File upload/download operations

Use `cloudflare_workers/{api,plugin,files}/index.ts` to see routing. All routes use Hono framework (`createHono` from `utils/hono.ts`).

### Database Layer: Postgres

Primary data stays in Postgres via Supabase, with read paths using region replicas and Cloudflare bindings.
- **functions**: `pg.ts` - `getPgClient()`, `getPgExecutor()` using Drizzle's standalone PostgreSQL driver (`plugin_runtime/utils/pg_driver.ts`, `pg_sql.ts`, `pg_executor.ts`)
- Raw PostgreSQL queries are checked against the migrated schema with Reylo (`bun run db:check-queries`, generated row types in `reylo.generated.ts`; see `docs/reylo.md`)

**Never edit committed migrations** in `supabase/migrations/`. Create new migrations with `supabase migration new <feature_slug>`.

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
# Start Supabase (required for all development)
bun run supabase:start

# Seed database with fresh test data
bun run supabase:db:reset

# Start frontend (localhost:5173)
bun serve:local  # Uses local env
bun serve:dev    # Uses development branch env

# Start the backend: Supabase (DB/Auth/Storage) + local Cloudflare Workers
bun backend  # API :8787, plugin :8788, files :8789, plus the `triggers` Edge Function
```

Test accounts (after `bun run supabase:db:reset`):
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
bun lint:backend  # ESLint for backend (supabase/**/*.{ts,js})
bun typecheck     # Vue + TypeScript type checking
bun types         # Generate Supabase types (after migrations)
```

**Never commit without running `bun lint:fix`** before validation.

## Database Conventions

### Migrations Workflow

1. Create migration: `supabase migration new <feature_slug>`
2. Edit the **single migration file** until feature ships
3. Test locally: `bun run supabase:db:reset` (applies all migrations + seed)
4. Update `supabase/seed.sql` for new/changed test fixtures
5. Push to cloud: `supabase db push --linked` (prod only)

**Critical rules:**
- One migration per feature, edit until merged
- Never modify previously committed migrations
- Seed data should support current tests, not historical states
- Run `bun types` after schema changes to regenerate TypeScript types

### PostgreSQL Query Patterns

Use parameterized SQL with `getPgExecutor()` / `sql` (or `getPgClient()`), checked against the migrated schema with Reylo (`bun run db:check-queries`, generated row types in `reylo.generated.ts`; see `docs/reylo.md`):
```typescript
import type { ReyloRows } from '../reylo.generated.ts'
import { sql } from '../plugin_runtime/utils/pg_sql.ts'

const { rows } = await pgExecutor.execute<ReyloRows['myQuery']>(
  sql`SELECT id, name FROM public.apps WHERE owner_org = ${orgId} LIMIT 1`,
)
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
- Deployment to Cloudflare/Supabase after merge to `main`

If deployment is needed (exceptional cases):
```bash
# Cloudflare Workers
bun deploy:cloudflare:api:prod
bun deploy:cloudflare:plugins:prod

# Supabase Functions  
bun deploy:supabase:prod
```

## Key Files Reference

| Path | Purpose |
|------|---------|
| `supabase/functions/_backend/` | Shared backend code for all platforms |
| `cloudflare_workers/{api,plugin,files}/index.ts` | Platform-specific entry points |
| `supabase/functions/_backend/utils/hono.ts` | Hono app factory, middleware, error handling |
| `supabase/functions/_backend/utils/pg.ts` | Postgres database layer |
| `tests/test-utils.ts` | Test helpers, endpoint routing, seeding |
| `scripts/utils.mjs` | Environment config, branch detection |
| `src/services/supabase.ts` | Frontend Supabase client setup |

## Common Pitfalls
1. **Mixing backend platforms**: Use shared code in `supabase/functions/_backend/`
2. **Editing old migrations**: Always create new migration files
3. **Forgetting lint before commit**: `bun lint:fix` is required
4. **Hard-coding URLs**: Use `getRightKey()` from `scripts/utils.mjs` for environment-specific config
5. **Missing requestId in logs**: Always use `cloudlog({ requestId: c.get('requestId'), ... })`
6. **Importing from wrong paths**: Backend uses `./utils/`, frontend uses `~/` alias for `src/`
7. **Testing without CF Workers**: Run `./scripts/start-cloudflare-workers.sh` for full coverage

## Environment Variables

Managed in `configs.json` (local) and `internal/cloudflare/.env.*` (deployed):
- `BRANCH=local|development|main` selects config environment
- Local: `bun serve:local` (localhost Supabase)
- Dev: `bun serve:dev` (development branch config)

Use `getRightKey(keyname)` to access environment-specific values.
