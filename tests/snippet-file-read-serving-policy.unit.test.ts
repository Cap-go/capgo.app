import { afterEach, describe, expect, it, vi } from 'vitest'

// An enforcing serving-region build: every file read stays with the worker.
vi.mock('../supabase/functions/_backend/plugin_runtime/utils/servingRegionRollout.js', () => ({ servingRegionReaderEpoch: 'epoch-test' }))

const { default: snippet } = await import('../cloudflare_workers/snippet/index.js')

const KEY = `orgs/11111111-2222-4333-8444-555555555555/apps/com.example.files/delta/${'a'.repeat(64)}_main.js`

describe('snippet delta file reads with the regional serving policy on', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('never answers from or fills the edge cache', async () => {
    const cache = { match: vi.fn(), put: vi.fn(), delete: vi.fn() }
    vi.stubGlobal('caches', { default: cache })
    const worker = vi.fn(async () => new Response('bytes', { headers: { 'content-length': '5', 'cache-control': 'private, no-store, no-transform', 'content-disposition': 'attachment' } }))
    vi.stubGlobal('fetch', worker)
    const request = new Request(`https://plugin.eu.capgo.app/files/read/attachments/${KEY}`)
    const response = await snippet.fetch(request)
    expect(await response.text()).toBe('bytes')
    expect(worker).toHaveBeenCalledWith(request)
    expect(cache.match).not.toHaveBeenCalled()
    expect(cache.put).not.toHaveBeenCalled()
  })
})
