import type { WorkersPlan } from '../selfhost/capgo-workers/render-config.ts'
import type { WranglerConfig } from '../scripts/selfhost/workers-plan.ts'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { withReadReplica } from '../cloudflare_workers/plugin/selfhost_env.ts'
import { parseJsonc } from '../scripts/generate-plugin-route-hosts.ts'
import { buildPlan, bundleModules, entryModule, WORKERS, workerPart } from '../scripts/selfhost/workers-plan.ts'
import { defaultPluginRegionTargets, renderConfigTemplate, REQUIRED_ENV } from '../selfhost/capgo-workers/render-config.ts'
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
const ENTRYPOINT = fileURLToPath(new URL('../selfhost/capgo-workers/entrypoint.sh', import.meta.url))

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

describe('capgo-workers config template', () => {
  it('renders the three Workers and the shared services, with no secret in the file', () => {
    const template = renderConfigTemplate(realPlan())
    // Behind the TLS-terminating proxy, request URLs (and download URLs) stay on https.
    expect(template).toContain('(name = "api", address = "*:8787", http = (forwardedProtoHeader = "X-Forwarded-Proto"), service = "api")')
    expect(template).toContain('(name = "files", address = "*:8789", http = (forwardedProtoHeader = "X-Forwarded-Proto"), service = "files")')
    // A network service without tlsOptions cannot make HTTPS requests (SMTP, webhooks, HTTPS S3).
    expect(template).toContain('network = (allow = ["public", "private", "local"], tlsOptions = (trustBrowserCas = true))')
    // Embeds are relative to the config file entrypoint.sh writes, outside the bundle directory.
    expect(template).toContain('esModule = embed "../../app/workers/api/index.js"')
    expect(template).toContain('text = embed "../../app/workers/api/abc-signup.html"')
    expect(template).toContain('esModule = embed "../../app/workers/s3blobs.js"')
    expect(template).toContain('(name = "S3_BUCKETS", text = "capgo-plugin-state-pointers,capgo")')
    expect(template).toContain('(name = "do-storage", disk = (path = "/data/do", writable = true))')
    expect(template).toContain('(name = "CRONS", json = "{\\"api\\":[\\"* * * * *\\"]}")')
    expect(bindingLine(template, 'api', 'GOTRUE')).toContain('service = "gotrue"')
    expect(bindingLine(template, 'api', 'SUPABASE_DB_URL')).toContain('fromEnvironment = "DATABASE_URL"')
    expect(bindingLine(template, 'files', 'ATTACHMENT_BUCKET')).toContain('r2Bucket = (name = "r2", props = (json = "{\\"bucket\\":\\"capgo\\"}"))')
    expect(template).toContain(`#@REQUIRED ${REQUIRED_ENV.join(' ')}`)
    expect(template).toContain('#@IFSET SMTP_HOST (name = "SMTP_HOST", fromEnvironment = "SMTP_HOST"),')
    // The replica binding is set by the plugin's self-host entry, not by the config.
    expect(template).not.toContain('HYPERDRIVE')
    expect(template).not.toContain('postgresql://')
  })

  it('points plugin-state prewarm at its own plugin Worker by default', () => {
    expect(JSON.parse(defaultPluginRegionTargets(realPlan()))).toEqual([{ name: 'selfhost', envName: 'capgo_plugin-eu-prod', url: 'http://127.0.0.1:8788/ok' }])
  })
})

describe('plugin self-host replica binding', () => {
  it('reads from DATABASE_READ_URL, else from the primary', () => {
    expect(withReadReplica({ SUPABASE_DB_URL: 'postgresql://primary' }).HYPERDRIVE_CAPGO_READ_EU).toEqual({ connectionString: 'postgresql://primary' })
    expect(withReadReplica({ SUPABASE_DB_URL: 'postgresql://primary', DATABASE_READ_URL: 'postgresql://replica' }).HYPERDRIVE_CAPGO_READ_EU).toEqual({ connectionString: 'postgresql://replica' })
    expect(withReadReplica({})).toEqual({})
  })
})

/** Runs the real entrypoint.sh against a template in a temporary image layout, with a stub workerd. */
function runEntrypoint(env: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'capgo-workers-'))
  const paths = { planDir: join(root, 'workers'), configDir: join(root, 'run'), dataDir: join(root, 'data') }
  const bin = join(root, 'bin')
  mkdirSync(paths.planDir)
  mkdirSync(bin)
  writeFileSync(join(paths.planDir, 'config.template.capnp'), renderConfigTemplate(realPlan(), paths))
  writeFileSync(join(bin, 'workerd'), '#!/bin/sh\necho "workerd $*"\n', { mode: 0o755 })
  const result = spawnSync('sh', [ENTRYPOINT], {
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}`, CAPGO_WORKERS_DIR: paths.planDir, CAPGO_CONFIG_DIR: paths.configDir, ...env },
  })
  const configPath = join(paths.configDir, 'config.capnp')
  return { ...result, paths, config: existsSync(configPath) ? readFileSync(configPath, 'utf8') : '' }
}

describe('capgo-workers entrypoint.sh', () => {
  it('keeps the bindings of the settings that are set, then runs workerd', () => {
    const run = runEntrypoint({ ...ENV, SMTP_HOST: 'smtp.example.com', SMTP_PORT: '' })
    expect(run.status, run.stderr).toBe(0)
    expect(run.stdout).toContain(`workerd serve --experimental --verbose --external-addr gotrue=gotrue:9999 ${join(run.paths.configDir, 'config.capnp')} config`)
    expect(bindingLine(run.config, 'api', 'SMTP_HOST')?.trim()).toBe('(name = "SMTP_HOST", fromEnvironment = "SMTP_HOST"),')
    // Unset or empty: no binding, so the code never sees null.
    expect(bindingLine(run.config, 'api', 'SMTP_PORT')).toBeUndefined()
    expect(bindingLine(run.config, 'api', 'DATABASE_READ_URL')).toBeUndefined()
    expect(run.config).not.toContain('#@IF')
    // Values never enter the file.
    expect(run.config).not.toContain('smtp.example.com')
    expect(run.config).not.toContain('secret@db')
    expect(bindingLine(run.config, 'api', 'PLUGIN_REGION_TARGETS')).toContain('127.0.0.1:8788')
    expect(existsSync(join(run.paths.dataDir, 'kv', 'blobs'))).toBe(true)
    expect(existsSync(join(run.paths.dataDir, 'do'))).toBe(true)
  })

  it('binds a configured PLUGIN_REGION_TARGETS and GOTRUE_ADDRESS instead of the defaults', () => {
    const run = runEntrypoint({ ...ENV, PLUGIN_REGION_TARGETS: '[]', GOTRUE_ADDRESS: 'auth:9999' })
    expect(run.status, run.stderr).toBe(0)
    expect(bindingLine(run.config, 'api', 'PLUGIN_REGION_TARGETS')).toContain('fromEnvironment = "PLUGIN_REGION_TARGETS"')
    expect(run.stdout).toContain('--external-addr gotrue=auth:9999')
  })

  it('fails fast on a missing or invalid setting, without echoing secrets', () => {
    for (const name of REQUIRED_ENV) {
      const env: Record<string, string> = { ...ENV }
      delete env[name]
      const run = runEntrypoint(env)
      expect(run.status).toBe(1)
      expect(run.stderr).toContain(name)
    }
    const badUrl = runEntrypoint({ ...ENV, DATABASE_URL: 'mysql://u:hunter2@db/x' })
    expect(badUrl.status).toBe(1)
    expect(badUrl.stderr).toContain('DATABASE_URL must start with postgresql://')
    expect(badUrl.stderr).not.toContain('hunter2')
    expect(runEntrypoint({ ...ENV, S3_BUCKET: 'other' }).stderr).toContain('S3_BUCKET must be capgo')
    expect(runEntrypoint({ ...ENV, GOTRUE_ADDRESS: 'http://gotrue' }).stderr).toContain('GOTRUE_ADDRESS')
    expect(runEntrypoint({ ...ENV, GOTRUE_ADDRESS: 'gotrue' }).status).toBe(1)
  })
})
