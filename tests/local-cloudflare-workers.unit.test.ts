import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { readWorkerConfig } from '../scripts/lib/cloudflare-config.ts'
import { LOCAL_GOTRUE_WORKER } from '../scripts/lib/local-gotrue.ts'
import { localGoTrueVars, prepareLocalWorkerConfig } from '../scripts/local-cloudflare-workers.ts'
import router from '../scripts/local-cloudflare-router.ts'
import { LOCAL_URL_HEADER, LOCAL_WORKER_HEADER } from '../scripts/local-cloudflare-proxy-headers.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

describe('single-owner local Workers launcher', () => {
  it('leaves the remote-only AI binding out, as a single --local wrangler dev does', async () => {
    expect(await readWorkerConfig('api', 'local')).toHaveProperty('ai')
    expect(await prepareLocalWorkerConfig('api', '2026-09-30')).not.toHaveProperty('ai')
  })

  it.each(['api', 'plugin', 'files'] as const)('keeps the %s bindings and flags while resolving its entrypoint and date', async (kind) => {
    const { ai: _ai, ...original } = await readWorkerConfig(kind, 'local')
    expect(await prepareLocalWorkerConfig(kind, '2026-09-30')).toEqual({
      ...original,
      main: join(ROOT, 'cloudflare_workers', kind, 'index.ts'),
      compatibility_date: '2026-09-30',
    })
  })

  it.each(['api', 'files'] as const)('binds GOTRUE in the local %s Worker to the local GoTrue Worker', async (kind) => {
    expect((await readWorkerConfig(kind, 'local')).services).toContainEqual(expect.objectContaining({ binding: 'GOTRUE', service: LOCAL_GOTRUE_WORKER }))
  })

  it('points the local GoTrue Worker at the local stack\'s gateway', () => {
    expect(localGoTrueVars({ SUPABASE_URL: 'http://127.0.0.1:54329//', SUPABASE_SERVICE_ROLE_KEY: 'service' }))
      .toBe('GOTRUE_LOCAL_URL=http://127.0.0.1:54329/auth/v1\nSUPABASE_SERVICE_ROLE_KEY=service\n')
    expect(localGoTrueVars({ SUPABASE_URL: 'http://127.0.0.1:54329' }, '[{"kid":"k"}]')).toContain('GOTRUE_JWT_KEYS=\'[{"kid":"k"}]\'\n')
    expect(() => localGoTrueVars({})).toThrow('no SUPABASE_URL')
  })

  it.each(['api', 'plugin', 'files'])('preserves %s requests and removes private proxy headers', async (kind) => {
    const received: Request[] = []
    const handler = { fetch: async (request: Request) => {
      received.push(request)
      return new Response(await request.text(), { status: 202, headers: { 'x-synthetic-worker': kind } })
    } }
    const incoming = new Request('http://127.0.0.1:12345/body?value=one', { method: 'PATCH', body: 'synthetic-body',
      headers: { [LOCAL_WORKER_HEADER]: kind, [LOCAL_URL_HEADER]: 'http://127.0.0.1:23456/body?value=one', 'x-request': 'kept' } })
    const response = await router.fetch(incoming, { API: handler, PLUGIN: handler, FILES: handler })
    expect(response.status).toBe(202)
    expect(response.headers.get('x-synthetic-worker')).toBe(kind)
    expect(await response.text()).toBe('synthetic-body')
    expect(received[0]?.url).toBe('http://127.0.0.1:23456/body?value=one')
    expect(received[0]?.method).toBe('PATCH')
    expect(received[0]?.headers.get('x-request')).toBe('kept')
    expect(received[0]?.headers.has(LOCAL_WORKER_HEADER)).toBe(false)
    expect(received[0]?.headers.has(LOCAL_URL_HEADER)).toBe(false)
  })

  it('uses the API binding for unwrapped requests', async () => {
    const called: string[] = []
    const binding = (kind: string) => ({ fetch: async () => { called.push(kind); return new Response(kind) } })
    const response = await router.fetch(new Request('http://127.0.0.1:12345/ok'), { API: binding('api'), PLUGIN: binding('plugin'), FILES: binding('files') })
    expect(await response.text()).toBe('api')
    expect(called).toEqual(['api'])
  })

  it('does not dispatch an unknown target', async () => {
    const handler = { fetch: async () => { throw new Error('must not dispatch') } }
    const response = await router.fetch(new Request('http://127.0.0.1/ok', { headers: { [LOCAL_WORKER_HEADER]: 'unknown' } }), { API: handler, PLUGIN: handler, FILES: handler })
    expect(response.status).toBe(400)
  })

  it('keeps per-worker secrets private and removes proxies/configs after child failure', () => {
    const folder = mkdtempSync(join(tmpdir(), 'capgo-single-worker-test-'))
    try {
      const persist = join(folder, 'persist')
      const bin = join(folder, 'bin')
      mkdirSync(persist)
      mkdirSync(bin)
      const runtimeEnv = join(folder, 'runtime.env')
      writeFileSync(runtimeEnv, 'SUPABASE_URL=http://127.0.0.1:54329/\nSUPABASE_SERVICE_ROLE_KEY=synthetic-service-key\nSUPABASE_DB_URL=postgres://synthetic.invalid/test\nLOCAL_READ_REPLICA_SUPABASE_DB_URL=postgres://replica.invalid/test\nSYNTHETIC_SECRET=never-print-this\nPLUGIN_STATE_KV=on\n', { mode: 0o600 })
      const stub = join(folder, 'inspect.ts')
      writeFileSync(stub, `
        import {readFileSync,statSync} from 'node:fs'
        import {dirname,join} from 'node:path'
        import {parse} from ${JSON.stringify(createRequire(import.meta.url).resolve('dotenv'))}
        const configs=[]
        for(let i=2;i<process.argv.length;i++)if(process.argv[i]==='-c')configs.push(process.argv[++i])
        const workers=configs.slice(1).map(path=>{
          const config=JSON.parse(readFileSync(path,'utf8'))
          const secretPath=join(dirname(path),'.dev.vars')
          const secrets=parse(readFileSync(secretPath,'utf8'))
          return {name:config.name,primary:secrets.SUPABASE_DB_URL==='postgres://synthetic.invalid/test',replica:secrets.LOCAL_READ_REPLICA_SUPABASE_DB_URL==='postgres://replica.invalid/test',kv:secrets.PLUGIN_STATE_KV,apiOnly:secrets.UPDATES_CACHE_LOCAL_PURGE_URL!==undefined,mode:statSync(secretPath).mode&0o777,secretInVars:JSON.stringify(config).includes('never-print-this'),gotrueUrl:secrets.GOTRUE_LOCAL_URL,gotrueKeys:secrets.GOTRUE_JWT_KEYS,serviceKey:secrets.SUPABASE_SERVICE_ROLE_KEY,synthetic:secrets.SYNTHETIC_SECRET!==undefined}
        })
        console.log(JSON.stringify({configCount:configs.length,workers}))
        process.exit(42)
      `)
      const bunx = join(bin, 'bunx')
      writeFileSync(bunx, '#!/usr/bin/env bash\nexec bun "$SYNTHETIC_INSPECT_SCRIPT" "$@"\n')
      chmodSync(bunx, 0o755)
      const result = spawnSync('bun', [join(ROOT, 'scripts/local-cloudflare-workers.ts'), runtimeEnv, persist, '18731', '18732', '18733', '18734', '18735'], {
        cwd: ROOT, encoding: 'utf8', timeout: 10000,
        env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ''}`, SYNTHETIC_INSPECT_SCRIPT: stub, GOTRUE_JWT_KEYS: '[{"kty":"EC","kid":"k"}]' },
      })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('Local Workers runtime exited with code 42')
      const output = JSON.parse(result.stdout.trim())
      expect(output.configCount).toBe(5)
      expect(output.workers.slice(0, 3)).toEqual(['api', 'plugin', 'files'].map(kind => ({ name: `capgo_${kind}-local`, primary: true, replica: true, kv: 'on', apiOnly: kind === 'api', mode: 0o600, secretInVars: false, serviceKey: 'synthetic-service-key', synthetic: true })))
      // The local GoTrue Worker gets only what it needs: where GoTrue is, the service key and GoTrue's signing key.
      expect(output.workers[3]).toEqual({ name: LOCAL_GOTRUE_WORKER, primary: false, replica: false, apiOnly: false, mode: 0o600, secretInVars: false, gotrueUrl: 'http://127.0.0.1:54329/auth/v1', gotrueKeys: '[{"kty":"EC","kid":"k"}]', serviceKey: 'synthetic-service-key', synthetic: false })
      expect(result.stdout + result.stderr).not.toContain('never-print-this')
      expect(readdirSync(persist)).toEqual([])
    }
    finally { rmSync(folder, { recursive: true, force: true }) }
  })
})
