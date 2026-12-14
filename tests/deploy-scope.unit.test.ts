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
  it.concurrent.each(['cli/src/mcp/skill-catalog.ts', 'cli/src/mcp/skills.generated.json'])('deploys both hosted skill consumers for %s', (file) => {
    expect(resolveDeployScopeFromFiles([file])).toEqual({ ...noBackendDeploys, api: true, supabase: true })
  })

  it.concurrent('reports migration changes separately from the Supabase deploy scope', () => {
    expect(hasMigrationChanges(['supabase/migrations/20260910000000_example.sql'])).toBe(true)
    expect(hasMigrationChanges(['supabase/functions/main/index.ts'])).toBe(false)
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
    ['replica schema code runs the subscriber reconciliation', ['read_replicate/direct_schema_sync.ts', 'scripts/check-read-replica-hyperdrive-schema.sh', 'cloudflare_workers/read-replica-schema-check/index.ts'], { supabase: true }],
    ['release migration push script runs the Supabase deploy step', ['scripts/push-release-migrations.sh'], { supabase: true }],
    ['Capgo cloud function allowlist changes run the Supabase deploy step', ['scripts/supabase-cloud-functions.ts'], { supabase: true }],
    ['source messages deploy only the translation worker', ['messages/en.json'], { translation: true }],
    ['source message contexts deploy only the translation worker', ['messages/en.context.json'], { translation: true }],
    ['plugin endpoints stay scoped to Supabase and plugin workers', ['supabase/functions/_backend/plugin_runtime/plugins/updates.ts'], { plugins: true, supabase: true }],
    ['public API changes stay scoped to Supabase and API workers', ['supabase/functions/_backend/public/app/index.ts'], { api: true, supabase: true }],
    ['hosted MCP server changes deploy with the API worker', ['supabase/functions/_backend/mcp/tools.ts'], { api: true, supabase: true }],
    ['the dedicated MCP worker deploys with the API worker', ['cloudflare_workers/mcp/index.ts'], { api: true }],
    ['the transaction mode helper shared by utils/pg.ts deploys the API and MCP workers', ['supabase/functions/_backend/plugin_runtime/utils/pg_transaction_mode.ts'], { api: true, plugins: true, supabase: true }],
    ['the Postgres error helper shared by utils/pg.ts deploys the API and MCP workers', ['supabase/functions/_backend/plugin_runtime/utils/postgres_error.ts'], { api: true, plugins: true, supabase: true }],
    ['the alert webhook helper behind the shared error handler deploys the API and MCP workers', ['supabase/functions/_backend/plugin_runtime/utils/alert_webhook.ts'], { api: true, plugins: true, supabase: true }],
    ['the analytics index helper deploys API and files workers', ['supabase/functions/_backend/plugin_runtime/utils/analyticsEngineWrite.ts'], { api: true, files: true, plugins: true, supabase: true }],
    ['shared Hono utilities deploy to API/files workers but not isolated plugins', ['supabase/functions/_backend/utils/hono.ts'], { api: true, files: true, supabase: true }],
    ['plugin_runtime Hono changes deploy only to plugin workers', ['supabase/functions/_backend/plugin_runtime/utils/hono.ts'], { plugins: true, supabase: true }],
    ['the Deno-only plugin stats bridge stays off the Cloudflare plugin deploy', ['supabase/functions/shared/plugin_deno_stats_fallbacks.ts'], { supabase: true }],
    ['the shared preview subdomain helper deploys the files worker', ['supabase/functions/shared/preview-subdomain.ts'], { files: true, supabase: true }],
    ['the shared TUS file utility deploys API and files workers', ['supabase/functions/_backend/files/util.ts'], { api: true, files: true, supabase: true }],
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

const SHARED_UTILS = join(ROOT, 'supabase/functions/_backend/utils')
const API_AND_MCP_ENTRIES = [
  ...readdirSync(SHARED_UTILS).filter(file => file.endsWith('.ts')).map(file => join(SHARED_UTILS, file)),
  join(ROOT, 'cloudflare_workers/mcp/index.ts'),
]

describe('API worker dependencies in plugin_runtime', () => {
  it('deploys the API and MCP workers for every plugin_runtime file the shared utils and the MCP worker load', () => {
    const files = runtimeImports(API_AND_MCP_ENTRIES).filter(file => file.startsWith('supabase/functions/_backend/plugin_runtime/'))
    expect(files).toEqual(expect.arrayContaining([
      'supabase/functions/_backend/plugin_runtime/utils/alert_webhook.ts',
      'supabase/functions/_backend/plugin_runtime/utils/postgres_error.ts',
    ]))
    expect(files.filter(file => !matchesDeployTarget('api', [file]))).toEqual([])
  })
})
