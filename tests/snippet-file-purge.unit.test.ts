import { beforeEach, describe, expect, it, vi } from 'vitest'
import { snippetFileAppTag, snippetFileTag } from '../supabase/functions/_backend/files/snippet_file_cache.ts'

const purgeUpdatesCacheTags = vi.hoisted(() => vi.fn())
const cloudlogErr = vi.hoisted(() => vi.fn())

vi.mock('../supabase/functions/_backend/triggers/updates_cache_purge.ts', () => ({ purgeUpdatesCacheTags }))
vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({ cloudlog: vi.fn(), cloudlogErr, serializeError: (error: unknown) => String(error) }))

const { purgeSnippetAppFiles, purgeSnippetFileCache } = await import('../supabase/functions/_backend/utils/snippet_file_purge.ts')

const ORG = '11111111-2222-4333-8444-555555555555'
const delta = (name: string) => `orgs/${ORG}/apps/com.example.files/delta/${'a'.repeat(64)}_${name}`
const c = { get: () => 'request-id' } as any

describe('snippet file cache purge', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    purgeUpdatesCacheTags.mockResolvedValue({ configured: true, calls: 1, failed: 0, retryAfterSeconds: 0 })
  })

  it('purges the per-file tag of every key the snippet caches, once each', async () => {
    await purgeSnippetFileCache(c, [delta('a.js'), delta('b.js.br'), delta('a.js'), `orgs/${ORG}/apps/com.example.files/1.0.0.zip`, delta('.env')])
    expect(purgeUpdatesCacheTags).toHaveBeenCalledExactlyOnceWith(c, [snippetFileTag(delta('a.js')), snippetFileTag(delta('b.js.br'))])
  })

  it('makes no call when no key was cacheable', async () => {
    await purgeSnippetFileCache(c, [`orgs/${ORG}/apps/com.example.files/1.0.0.zip`])
    expect(purgeUpdatesCacheTags).not.toHaveBeenCalled()
  })

  it('purges the app tag on app deletion', async () => {
    await purgeSnippetAppFiles(c, ORG, 'com.example.files')
    expect(purgeUpdatesCacheTags).toHaveBeenCalledExactlyOnceWith(c, [snippetFileAppTag(ORG, 'com.example.files')])
  })

  it('logs a failed purge and never throws (the snippet refill is the backstop)', async () => {
    purgeUpdatesCacheTags.mockResolvedValueOnce({ configured: true, calls: 2, failed: 1, retryAfterSeconds: 5 })
    await purgeSnippetFileCache(c, [delta('a.js')])
    purgeUpdatesCacheTags.mockRejectedValueOnce(new Error('network'))
    await expect(purgeSnippetFileCache(c, [delta('a.js')])).resolves.toBeUndefined()
    expect(cloudlogErr).toHaveBeenCalledTimes(2)
  })
})
