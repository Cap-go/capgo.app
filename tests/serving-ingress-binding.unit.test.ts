import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import plugin from '../cloudflare_workers/plugin/index.ts'
import { enforceServingPolicy } from '../supabase/functions/_backend/plugin_runtime/utils/servingPolicy.ts'

const rollout = vi.hoisted((): { epoch: string | null } => ({ epoch: 'staging-test-epoch' }))
vi.mock('../supabase/functions/_backend/plugin_runtime/utils/servingRegionRollout.js', () => ({ get servingRegionReaderEpoch() { return rollout.epoch } }))

const appId = 'com.example.ingress-binding'

function request(path: string, colo: string | undefined, headers: Record<string, string> = {}) {
  const req = new Request('https://plugin.eu.capgo.app' + path, { headers: { 'cf-connecting-ip': '192.0.2.7', ...headers } })
  Object.defineProperty(req, 'cf', { value: colo ? { colo } : {} })
  return req
}

function harness() {
  const dataAccess = vi.fn()
  const get = vi.fn(async () => ({ json: async () => ({ f: 1, app_id: appId, generation: '1', policy: { regions: ['NA'], mode: 'block' } }) }))
  const app = new Hono()
  app.get('/', async (c) => {
    await enforceServingPolicy(c, appId)
    dataAccess()
    return c.json({ status: 'ok' })
  })
  const env = { ENV_NAME: 'capgo_plugin-eu-prod', PLUGIN_STATE_POINTERS: { get } }
  return { app, env, get, dataAccess }
}

beforeEach(() => { rollout.epoch = 'staging-test-epoch' })
afterEach(() => { vi.restoreAllMocks() })

describe('serving ingress attestation', () => {
  it('answers the status gateway with the published document and no receipt', async () => {
    const { env } = harness()
    const response = await plugin.fetch(request('/serving_policy/' + appId, 'IAD'), env)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = await response.json()
    expect(body).toEqual({ f: 1, app_id: appId, generation: '1', policy: { regions: ['NA'], mode: 'block' }, active: true, epoch: 'staging-test-epoch' })
  })

  it.each<Record<string, string>>([
    { 'x-capgo-serving-ingress': 'forged-receipt' },
    { 'X-Region': 'NA' },
    { 'cf-ipcountry': 'US' },
  ])('gives client header %j no ingress authority', async (headers) => {
    const { app, env, dataAccess } = harness()
    expect((await app.fetch(request('/', 'CDG', headers), env)).status).toBe(403)
    expect(dataAccess).not.toHaveBeenCalled()
  })

  it('binds every request to its own trusted request.cf.colo', async () => {
    const { app, env, dataAccess } = harness()
    expect((await app.fetch(request('/', 'CDG'), env)).status).toBe(403)
    expect((await app.fetch(request('/', 'IAD'), env)).status).toBe(200)
    expect(dataAccess).toHaveBeenCalledOnce()
  })

  it('denies an unattested ingress of a restricted app before app data', async () => {
    const { app, env, dataAccess } = harness()
    const denied = await app.fetch(request('/', undefined), env)
    expect(denied.status).toBe(403)
    expect(denied.headers.get('X-Serving-Regions')).toBe('NA')
    // The publication generation travels with it, so the snippet never stores an older policy.
    expect(denied.headers.get('X-Serving-Policy-Generation')).toBe('1')
    expect(dataAccess).not.toHaveBeenCalled()
  })

  it('keeps the disabled gateway free of policy reads', async () => {
    rollout.epoch = null
    const { env, get } = harness()
    const response = await plugin.fetch(request('/serving_policy/' + appId, 'IAD'), env)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ app_id: appId, active: false, phase: 'disabled' })
    expect(get).not.toHaveBeenCalled()
  })
})
