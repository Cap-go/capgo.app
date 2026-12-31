import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  hasMigrationChanges,
  matchesDeployTarget,
  requiresSchemaTypesSync,
  resolveDeployScopeFromFiles,
} from '../scripts/deploy-scope.ts'

const noBackendDeploys = {
  api: false,
  files: false,
  gotrue: false,
  plugins: false,
  supabase: false,
  terminal: false,
  translation: false,
}

describe('deploy scope matching', () => {
  it.concurrent.each(['cli/src/ai/sse.ts', 'cli/src/mcp/skill-catalog.ts', 'cli/src/mcp/skills.generated.json'])('deploys the API/MCP worker for %s without triggering Supabase', (file) => {
    expect(resolveDeployScopeFromFiles([file])).toEqual({ ...noBackendDeploys, api: true })
  })

  it.concurrent('reports migration changes separately from the Supabase deploy scope', () => {
    expect(hasMigrationChanges(['backend/migrations/20260910000000_example.sql'])).toBe(true)
    expect(hasMigrationChanges(['backend/functions/main/index.ts'])).toBe(false)
  })

  it.concurrent('synchronizes schema types for the first Capgo release', () => {
    expect(requiresSchemaTypesSync({
      base: null,
      files: [],
      head: 'HEAD',
      scope: {
        api: true,
        files: true,
        gotrue: true,
        plugins: true,
        supabase: true,
        terminal: true,
        translation: true,
      },
    })).toBe(true)
  })

  it.concurrent.each([
    ['frontend-only changes deploy no backend target', ['src/pages/index.vue'], {}],
    ['CLI-only lockfile changes deploy no backend target', ['bun.lock', 'cli/src/index.ts'], {}],
    ['CLI analysis client changes deploy no backend target', ['cli/src/ai/analyze.ts'], {}],
    ['database migrations run the Supabase deploy step', ['backend/migrations/20260910000000_example.sql'], { supabase: true }],
    ['Supabase config changes run the Supabase deploy step', ['backend/config.toml'], { supabase: true }],
    ['release migration push script runs the Supabase deploy step', ['scripts/push-release-migrations.sh'], { supabase: true }],
    ['concurrent production index script runs the Supabase deploy step', ['scripts/ops/top_queries_concurrent_indexes.sql'], { supabase: true }],
    ['source messages deploy only the translation worker', ['messages/en.json'], { translation: true }],
    ['source message contexts deploy only the translation worker', ['messages/en.context.json'], { translation: true }],
    ['plugin endpoints deploy only the plugin workers', ['backend/functions/_backend/plugin_runtime/plugins/updates.ts'], { plugins: true }],
    ['public API changes deploy only the API workers', ['backend/functions/_backend/public/app/index.ts'], { api: true }],
    ['hosted MCP server changes deploy with the API worker', ['backend/functions/_backend/mcp/tools.ts'], { api: true }],
    ['the dedicated MCP worker deploys with the API worker', ['cloudflare_workers/mcp/index.ts'], { api: true }],
    ['the transaction mode helper shared by utils/pg.ts deploys the API, MCP and plugin workers', ['backend/functions/_backend/plugin_runtime/utils/pg_transaction_mode.ts'], { api: true, plugins: true }],
    ['the Postgres error helper shared by utils/pg.ts deploys the API, MCP and plugin workers', ['backend/functions/_backend/plugin_runtime/utils/postgres_error.ts'], { api: true, plugins: true }],
    ['the alert webhook helper behind the shared error handler deploys the API, MCP and plugin workers', ['backend/functions/_backend/plugin_runtime/utils/alert_webhook.ts'], { api: true, plugins: true }],
    ['the analytics index helper deploys API, files and plugin workers', ['backend/functions/_backend/plugin_runtime/utils/analyticsEngineWrite.ts'], { api: true, files: true, plugins: true }],
    ['the canonical cache helper deploys API, files and plugin workers', ['backend/functions/_backend/plugin_runtime/utils/cache.ts'], { api: true, files: true, plugins: true }],
    ['shared Hono utilities deploy to API/files workers but not isolated plugins or Supabase', ['backend/functions/_backend/utils/hono.ts'], { api: true, files: true }],
    ['the plugin Hono helper also reaches the API through the file read cache', ['backend/functions/_backend/plugin_runtime/utils/hono.ts'], { api: true, plugins: true }],
    ['plugin update responses deploy only to plugin workers', ['backend/functions/_backend/plugin_runtime/utils/update_response.ts'], { plugins: true }],
    ['registration changes deploy only the API workers', ['backend/functions/_backend/auth/register.ts'], { api: true }],
    ['file read cache changes deploy the API and files workers', ['backend/functions/_backend/files/file_read_cache.ts'], { api: true, files: true }],
    ['the self-host plugin stats bridge stays off Cloudflare and Supabase deploys', ['backend/functions/shared/plugin_stats_fallbacks.ts'], {}],
    ['the shared preview subdomain helper deploys only the files worker', ['backend/functions/shared/preview-subdomain.ts'], { files: true }],
    ['the shared TUS file utility deploys API and files workers', ['backend/functions/_backend/files/util.ts'], { api: true, files: true }],
    ['the GoTrue worker deploys only from its own folder', ['cloudflare_workers/gotrue/cloudflare.config.ts'], { gotrue: true }],
    ['the terminal worker deploys only from its own folder', ['cloudflare_workers/terminal/Dockerfile'], { terminal: true }],
    ['package dependency changes deploy Cloudflare workers without forcing Supabase', ['package.json'], { api: true, files: true, plugins: true, translation: true, terminal: true }],
  ] as const)('%s', (_name, files, deploys) => {
    expect(resolveDeployScopeFromFiles([...files])).toEqual({ ...noBackendDeploys, ...deploys })
  })
})

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const RUNTIME_IMPORT = /^(?:import|export)\s+(?!type\b)[^'"]*?from\s+'(\.[^']+)'/gm

function resolveImport(file: string, specifier: string) {
  const target = resolve(dirname(file), specifier)
  if (existsSync(target) || !target.endsWith('.js'))
    return target
  return target.replace(/\.js$/, '.ts')
}

/** Every source file the given modules load at runtime, directly or through other modules. */
function runtimeImports(entries: string[]) {
  const found = new Set<string>()
  const pending = [...entries]
  while (pending.length) {
    const file = pending.pop()!
    for (const [, specifier] of readFileSync(file, 'utf8').matchAll(RUNTIME_IMPORT)) {
      const target = resolveImport(file, specifier)
      if (/\.(?:ts|js)$/.test(target) && existsSync(target) && !found.has(target)) {
        found.add(target)
        pending.push(target)
      }
    }
  }
  return [...found].map(file => relative(ROOT, file))
}

const SHARED_UTILS = join(ROOT, 'backend/functions/_backend/utils')
const API_AND_MCP_ENTRIES = [
  ...readdirSync(SHARED_UTILS).filter(file => file.endsWith('.ts')).map(file => join(SHARED_UTILS, file)),
  join(ROOT, 'cloudflare_workers/mcp/index.ts'),
]

describe('API worker dependencies in plugin_runtime', () => {
  it('deploys the API and MCP workers for every plugin_runtime file the shared utils and the MCP worker load', () => {
    const files = runtimeImports(API_AND_MCP_ENTRIES).filter(file => file.startsWith('backend/functions/_backend/plugin_runtime/'))
    expect(files).toEqual(expect.arrayContaining([
      'backend/functions/_backend/plugin_runtime/utils/alert_webhook.ts',
      'backend/functions/_backend/plugin_runtime/utils/postgres_error.ts',
    ]))
    expect(files.filter(file => !matchesDeployTarget('api', [file]))).toEqual([])
  })
})

it('deploys the API for each backend and CLI runtime dependency without selecting database migrations', () => {
  const files = runtimeImports([join(ROOT, 'cloudflare_workers/api/index.ts'), join(ROOT, 'cloudflare_workers/mcp/index.ts')])
    .filter(file => file.startsWith('backend/functions/') || file.startsWith('cli/'))
  expect(files).toEqual(expect.arrayContaining([
    'backend/functions/_backend/auth/register.ts',
    'backend/functions/_backend/files/file_read_cache.ts',
    'backend/functions/_backend/plugin_runtime/utils/hono.ts',
    'backend/functions/shared/bundle-columns.ts',
    'backend/functions/shared/code-sync-inputs.ts',
    'backend/functions/shared/invite-name.ts',
    'backend/functions/shared/plan-usage-pace.ts',
    'backend/functions/shared/signup-attribution.ts',
    'backend/functions/shared/stripe-amount.ts',
    'cli/src/ai/sse.ts',
  ]))
  expect(files.filter(file => !matchesDeployTarget('api', [file]))).toEqual([])
  expect(matchesDeployTarget('supabase', files)).toBe(false)
})
