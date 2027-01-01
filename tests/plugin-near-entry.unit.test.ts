/**
 * The pass-through of the near worker (cloudflare_workers/plugin/near.ts) must
 * survive anything wrong in the answering code. The real entry, bundled and run
 * in workerd in front of a stand-in EU worker, with broken variants of nearAnswer.ts.
 */
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ENTRY = resolve(import.meta.dirname, '../cloudflare_workers/plugin/near.ts')
const PLAN = 'export const planNearAnswer = () => ({ shadow: false, bps: 10000 });'
/** What replaces nearAnswer.ts; undefined keeps the real one. */
const VARIANTS: Record<string, string | undefined> = {
  real: undefined,
  loading: 'throw new Error("broken module")',
  // Still loading when the EU answer arrives.
  slow: `await new Promise(() => {}); ${PLAN}`,
  planning: 'export function planNearAnswer() { throw new Error("broken plan") }',
  racing: `${PLAN} export function race() { throw new Error("broken race") }`,
  // Fails after the EU answer arrived, with its own copy of the body read.
  late: `${PLAN} export async function race(request, eu) { await request.text(); await eu; throw new Error("broken late") }`,
}
const EU_WORKER = `
  let seen = 0
  export default { async fetch(request) {
    if (new URL(request.url).pathname === '/seen') return new Response(String(seen))
    seen++
    return Response.json({ url: request.url, method: request.method, ip: request.headers.get('cf-connecting-ip'), colo: request.cf?.colo, body: await request.text() }, { status: 418, headers: { 'x-eu': '1' } })
  } }`
const BODY = JSON.stringify({ app_id: 'com.example.app', device_id: '44444444-4444-4444-8444-444444444444' })
const ENDPOINTS = [
  ['POST', '/updates'], ['GET', '/updates?app_id=com.example.app'], ['POST', '/updates/manifest_size'], ['POST', '/stats'],
  ['POST', '/channel_self'], ['PUT', '/channel_self'], ['DELETE', '/channel_self'], ['GET', '/channel_self'], ['OPTIONS', '/updates'],
  ['GET', '/files/read/attachments/a.js'], ['GET', '/ok'],
] as const

async function bundle(variant: string | undefined) {
  const { outputFiles } = await build({
    entryPoints: [ENTRY],
    bundle: true, write: false, format: 'esm', platform: 'neutral', target: 'es2024', logLevel: 'silent',
    conditions: ['workerd', 'worker', 'import', 'default'], mainFields: ['module', 'main'],
    external: ['node:*', 'cloudflare:*'], loader: { '.html': 'text', '.txt': 'text' },
    plugins: variant === undefined ? [] : [{ name: 'broken', setup: ({ onLoad }) => onLoad({ filter: /nearAnswer\.ts$/ }, () => ({ contents: variant })) }],
  })
  return outputFiles[0]!.text
}

let mf: Miniflare

async function send(worker: string, method: string, path: string) {
  const near = await mf.getWorker(worker)
  const response = await near.fetch(`https://plugin.capgo.app${path}`, {
    method,
    headers: { 'cf-connecting-ip': '203.0.113.7' },
    body: method === 'GET' || method === 'OPTIONS' ? undefined : BODY,
    cf: { colo: 'SYD' } as never,
  })
  return { status: response.status, eu: response.headers.get('x-eu'), body: await response.json() }
}
const seen = async () => Number(await (await (await mf.getWorker('eu')).fetch('https://eu/seen')).text())
function passedThrough(method: string, path: string) {
  return { status: 418, eu: '1', body: { url: `https://plugin.capgo.app${path}`, method, ip: '203.0.113.7', colo: 'SYD', body: method === 'GET' || method === 'OPTIONS' ? '' : BODY } }
}

beforeAll(async () => {
  const text = (value: string) => ({ type: 'text' as const, value })
  const worker = (name: string, contents: string, env: Record<string, unknown> = {}) => ({
    config: {
      name,
      compatibilityDate: '2026-11-10',
      compatibilityFlags: ['nodejs_compat', 'nodejs_compat_populate_process_env', 'enable_request_signal'],
      manifest: { mainModule: 'worker.mjs', modules: { 'worker.mjs': { type: 'esm' as const, contents } } },
      env,
    },
    dev: { stripCfConnectingIp: false },
  })
  const near = await Promise.all(Object.entries(VARIANTS).map(async ([name, variant]) => {
    const script = await bundle(variant)
    return ['on', 'off', undefined].map(value => worker(`${name}-${value}`, script, {
      PLUGIN_EU: { type: 'worker', worker: 'eu' },
      ...(value === undefined ? {} : { PLUGIN_NEAR_ANSWER: text(value) }),
    }))
  }))
  mf = new Miniflare({ handleStructuredLogs: () => undefined, workers: [...near.flat(), worker('eu', EU_WORKER)] } as never)
  await mf.ready
}, 60_000)
afterAll(async () => {
  await mf?.dispose()
})

describe('near worker pass-through', () => {
  it.each(Object.keys(VARIANTS).flatMap(variant => ['on', 'off', 'undefined'].map(value => [variant, value])))('answering code "%s", switch %s: every endpoint gets the EU answer, asked once', async (variant, value) => {
    const before = await seen()
    // Twice: the first request of an isolate loads the code, the next ones reuse the result.
    for (let round = 0; round < 2; round++) {
      for (const [method, path] of ENDPOINTS)
        expect(await send(`${variant}-${value}`, method, path)).toEqual(passedThrough(method, path))
    }
    expect(await seen()).toBe(before + 2 * ENDPOINTS.length)
  })

  it('imports nothing before it can pass a request through', async () => {
    const { metafile } = await build({ entryPoints: [ENTRY], bundle: true, write: false, format: 'esm', platform: 'neutral', packages: 'external', metafile: true, logLevel: 'silent', external: ['node:*', 'cloudflare:*'], loader: { '.html': 'text', '.txt': 'text' } })
    const entry = Object.entries(metafile.inputs).find(([file]) => file.endsWith('plugin/near.ts'))![1]
    expect(entry.imports.map(({ kind, original }) => [kind, original])).toEqual([['dynamic-import', './nearAnswer.ts']])
  })
})
