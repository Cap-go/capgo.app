import type { WorkersPlan } from '../selfhost/capgo-workers/render-config.ts'
import type { WranglerConfig } from '../scripts/selfhost/workers-plan.ts'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseJsonc } from '../scripts/generate-plugin-route-hosts.ts'
import { buildPlan, bundleModules, entryModule, WORKERS, workerPart } from '../scripts/selfhost/workers-plan.ts'
import { defaultPluginRegionTargets, renderConfig, REQUIRED_ENV } from '../selfhost/capgo-workers/render-config.ts'
import { pluginSkipsSupabaseStatsFallback } from '../supabase/functions/_backend/plugin_runtime/utils/supabase_write_guard.ts'

const ENV = {
  DATABASE_URL: 'postgresql://postgres:secret@db:5432/postgres',
  API_SECRET: 'api-secret',
  SUPABASE_URL: 'https://capgo.example.com',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role',
  SUPABASE_ANON_KEY: 'anon',
  S3_ENDPOINT: 'http://s3:9000',
  S3_ACCESS_KEY_ID: 'access',
  S3_SECRET_ACCESS_KEY: 'secret',
}
const PATHS = { planDir: '/app/workers', configDir: '/tmp/capgo-workers', dataDir: '/data' }

function wranglerConfig(name: string): WranglerConfig {
  return parseJsonc(readFileSync(new URL(`../cloudflare_workers/${name}/wrangler.jsonc`, import.meta.url), 'utf8')) as WranglerConfig
}

/** The plan the real env.selfhost sections give, with stand-in bundle file lists. */
function realPlan(): WorkersPlan {
  const parts = WORKERS.map(({ name, port }) => {
    const config = wranglerConfig(name)
    const entry = entryModule(config.env?.selfhost?.main as string | undefined ?? config.main!)
    const files = name === 'api' ? [entry, 'abc-signup.html', 'abc-signup.txt', `${entry}.map`, 'README.md'] : [entry]
    return workerPart(name, port, config, bundleModules(files, name, entry))
  })
  return buildPlan(parts, 's3blobs.js')
}

function bindingLine(config: string, worker: string, binding: string): string | undefined {
  const section = config.slice(config.indexOf(`const ${worker}Worker`))
  return section.split('\n').find(line => line.includes(`(name = "${binding}",`))
}

describe('plugin stats policy', () => {
  it('skips the Postgres stats fallback only where Analytics Engine records stats', () => {
    expect(pluginSkipsSupabaseStatsFallback({ DEVICE_USAGE: {} })).toBe(true)
    expect(pluginSkipsSupabaseStatsFallback({})).toBe(false)
    expect(pluginSkipsSupabaseStatsFallback(undefined)).toBe(false)
  })
})

describe('capgo-workers plan', () => {
  it('builds from the env.selfhost sections of the three wrangler configs', () => {
    const plan = realPlan()
    expect(plan.workers.map(w => [w.name, w.port, w.vars.ENV_NAME])).toEqual([
      ['api', 8787, 'capgo_api-prod'],
      ['plugin', 8788, 'capgo_plugin-eu-prod'],
      ['files', 8789, 'capgo_files-prod'],
    ])
    expect(plan.attachmentBucket).toBe('capgo')
    expect(plan.crons).toEqual({ api: ['* * * * *'] })
    // The API queue handler only accepts the capgo-*-<environment> queues of its ENV_NAME.
    expect(Object.keys(plan.queueConsumers)).toEqual(['capgo-posthog-events-prod'])
    const api = plan.workers[0]
    expect(api.services).toEqual([{ binding: 'API_SELF', target: 'api' }, { binding: 'GOTRUE', target: 'gotrue' }])
    expect(api.durableObjects.map(d => [d.className, d.sql])).toEqual([
      ['ConsoleEvents', true],
      ['QueueDispatcher', true],
      ['QueueConsumer', true],
      ['QueueMessage', true],
    ])
    // The plugin entry registers the Postgres stats writers; Cloud keeps index.ts.
    expect(plan.workers[1].modules[0].name).toBe('selfhost.js')
    expect(plan.workers[2].durableObjects).toEqual([{ binding: 'ATTACHMENT_UPLOAD_HANDLER', className: 'AttachmentUploadHandler', sql: false }])
    // api and plugin share the same KV namespaces.
    expect(api.kv.map(k => k.namespace)).toEqual(plan.workers[1].kv.map(k => k.namespace))
  })

  it('keeps the entry module first and skips source maps', () => {
    expect(bundleModules(['b.txt', 'index.js', 'a.html', 'index.js.map', 'README.md'], 'api').map(m => [m.name, m.kind])).toEqual([
      ['index.js', 'esModule'],
      ['a.html', 'text'],
      ['b.txt', 'text'],
    ])
    expect(entryModule('./selfhost.ts')).toBe('selfhost.js')
    expect(() => bundleModules(['index.js', 'data.xyz'], 'api')).toThrow('unknown module type')
    expect(() => bundleModules(['other.js'], 'api')).toThrow('no index.js')
  })

  it('refuses Cloud-only bindings and unknown service targets', () => {
    const base = { main: './index.ts', compatibility_date: '2026-11-10' }
    expect(() => workerPart('api', 8787, { ...base, env: { selfhost: { vars: { ENV_NAME: 'x' }, ai: { binding: 'AI' } } } }, [])).toThrow('ai')
    expect(() => workerPart('api', 8787, { ...base, env: { selfhost: { vars: { ENV_NAME: 'x' }, services: [{ binding: 'ADMIN', service: 'capgo-admin' }] } } }, [])).toThrow('ADMIN')
    expect(() => workerPart('api', 8787, { ...base, env: {} }, [])).toThrow('no env.selfhost')
    expect(() => workerPart('api', 8787, { ...base, env: { selfhost: {} } }, [])).toThrow('ENV_NAME')
  })
})

describe('capgo-workers config', () => {
  it('renders the three Workers and the shared services', () => {
    const config = renderConfig(realPlan(), ENV, PATHS)
    // Behind the TLS-terminating proxy, request URLs (and download URLs) stay on https.
    expect(config).toContain('(name = "api", address = "*:8787", http = (forwardedProtoHeader = "X-Forwarded-Proto"), service = "api")')
    expect(config).toContain('(name = "files", address = "*:8789", http = (forwardedProtoHeader = "X-Forwarded-Proto"), service = "files")')
    // A network service without tlsOptions cannot make HTTPS requests (SMTP, webhooks, HTTPS S3).
    expect(config).toContain('network = (allow = ["public", "private", "local"], tlsOptions = (trustBrowserCas = true))')
    // Embeds are relative to the config file, which lives outside the plan directory.
    expect(config).toContain('esModule = embed "../../app/workers/api/index.js"')
    expect(config).toContain('text = embed "../../app/workers/api/abc-signup.html"')
    expect(config).toContain('esModule = embed "../../app/workers/s3blobs.js"')
    expect(config).toContain('(name = "S3_BUCKETS", text = "capgo-plugin-state-pointers,capgo")')
    expect(config).toContain('(name = "gotrue", external = (address = "gotrue:9999", http = ()))')
    expect(config).toContain('(name = "do-storage", disk = (path = "/data/do", writable = true))')
    expect(config).toContain('(name = "CRONS", json = "{\\"api\\":[\\"* * * * *\\"]}")')
    expect(bindingLine(config, 'api', 'GOTRUE')).toContain('service = "gotrue"')
    expect(bindingLine(config, 'files', 'ATTACHMENT_BUCKET')).toContain('r2Bucket = (name = "r2", props = (json = "{\\"bucket\\":\\"capgo\\"}"))')
  })

  it('binds only the variables that are set, so unset ones never reach the code as null', () => {
    const config = renderConfig(realPlan(), { ...ENV, SMTP_HOST: 'smtp.example.com', SMTP_PORT: '' }, PATHS)
    expect(bindingLine(config, 'api', 'SMTP_HOST')).toContain('fromEnvironment = "SMTP_HOST"')
    expect(bindingLine(config, 'api', 'SMTP_PORT')).toBeUndefined()
    expect(bindingLine(config, 'api', 'STRIPE_SECRET_KEY')).toBeUndefined()
    expect(bindingLine(config, 'api', 'SUPABASE_DB_URL')).toContain('fromEnvironment = "DATABASE_URL"')
    expect(bindingLine(config, 'api', 'MAIN_SUPABASE_DB_URL')).toContain('fromEnvironment = "DATABASE_URL"')
  })

  it('stands the replica in with a {connectionString} binding', () => {
    const plan = realPlan()
    const line = bindingLine(renderConfig(plan, ENV, PATHS), 'plugin', 'HYPERDRIVE_CAPGO_READ_EU')
    expect(line).toContain(`json = ${JSON.stringify(JSON.stringify({ connectionString: ENV.DATABASE_URL }))}`)
    const read = bindingLine(renderConfig(plan, { ...ENV, DATABASE_READ_URL: 'postgresql://reader:pw@replica:5432/postgres' }, PATHS), 'plugin', 'HYPERDRIVE_CAPGO_READ_EU')
    expect(read).toContain('replica:5432')
  })

  it('points plugin-state prewarm at its own plugin Worker unless configured', () => {
    const plan = realPlan()
    expect(JSON.parse(defaultPluginRegionTargets(plan))).toEqual([{ name: 'selfhost', envName: 'capgo_plugin-eu-prod', url: 'http://127.0.0.1:8788/ok' }])
    expect(bindingLine(renderConfig(plan, ENV, PATHS), 'api', 'PLUGIN_REGION_TARGETS')).toContain('127.0.0.1:8788')
    const configured = renderConfig(plan, { ...ENV, PLUGIN_REGION_TARGETS: '[{"name":"eu","envName":"x","url":"https://p/ok"}]' }, PATHS)
    expect(bindingLine(configured, 'api', 'PLUGIN_REGION_TARGETS')).toContain('fromEnvironment = "PLUGIN_REGION_TARGETS"')
  })

  it('fails fast on a missing or invalid setting, without echoing secrets', () => {
    const plan = realPlan()
    for (const name of REQUIRED_ENV) {
      const env: Record<string, string> = { ...ENV }
      delete env[name]
      expect(() => renderConfig(plan, env, PATHS)).toThrow(name)
    }
    expect(() => renderConfig(plan, { ...ENV, DATABASE_URL: 'mysql://u:hunter2@db/x' }, PATHS)).toThrow('must start with postgresql://')
    expect(() => renderConfig(plan, { ...ENV, DATABASE_URL: 'not a url hunter2' }, PATHS)).toThrow(/^DATABASE_URL is not a valid URL/)
    expect(() => renderConfig(plan, { ...ENV, S3_BUCKET: 'other' }, PATHS)).toThrow('S3_BUCKET must be capgo')
    expect(() => renderConfig(plan, { ...ENV, GOTRUE_ADDRESS: 'http://gotrue' }, PATHS)).toThrow('GOTRUE_ADDRESS')
    let message = ''
    try {
      renderConfig(plan, { ...ENV, DATABASE_URL: 'not a url hunter2' }, PATHS)
    }
    catch (error) {
      message = (error as Error).message
    }
    expect(message).not.toContain('hunter2')
  })
})
