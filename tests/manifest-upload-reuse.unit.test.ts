import type { ManifestUploadObjectReader, StoredManifestObject } from '../backend/functions/_backend/utils/manifest_upload_reuse.ts'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveManifestUploadResponse } from '../cli/src/bundle/manifest-upload.ts'
import { MANIFEST_SIZE_RECEIPT_CONCURRENCY, verifyManifestSizeReceiptFacts, verifyManifestSizeReceipts } from '../backend/functions/_backend/utils/manifest_size_receipt.ts'
import { createManifestUploadResponse, validateManifestUploadRequest } from '../backend/functions/_backend/utils/manifest_upload.ts'
import { createManifestReuseReceipts, createR2ManifestObjectReader, describeStorageFailure, findExistingManifestObjects, MANIFEST_REUSE_HEAD_ONLY_MAX_ENTRIES } from '../backend/functions/_backend/utils/manifest_upload_reuse.ts'

const CAPABILITY_SECRET = '0123456789abcdef0123456789abcdef'
const RECEIPT_SECRET = 'receipt-secret-receipt-secret-32b'
const BUCKET = 'capgo'
const PREFIX = 'orgs/org-1/apps/com.example.app/delta/'

function storedObject(size: number): StoredManifestObject {
  return { size, etag: 'd41d8cd98f00b204e9800998ecf8427e', lastModified: Date.now() - 60_000 }
}

/** In-memory bucket that records every storage call the server makes. */
function fakeReader(objects: Map<string, StoredManifestObject>, options: { pageSize?: number, failHead?: Set<string>, failList?: boolean } = {}) {
  const calls = { heads: [] as string[], listPages: 0 }
  const keys = [...objects.keys()].sort()
  const pageSize = options.pageSize ?? 1_000
  const reader: ManifestUploadObjectReader = {
    head: async (key) => {
      calls.heads.push(key)
      if (options.failHead?.has(key))
        throw new Error('storage unavailable')
      return objects.get(key) ?? null
    },
    listPage: async (prefix, token) => {
      calls.listPages++
      if (options.failList)
        throw new Error('list unavailable')
      const matching = keys.filter(key => key.startsWith(prefix))
      const start = token ? Number(token) : 0
      const page = matching.slice(start, start + pageSize)
      const next = start + pageSize
      return {
        objects: page.map(key => ({ key, ...objects.get(key)! })),
        nextToken: next < matching.length ? String(next) : null,
      }
    },
  }
  return { reader, calls }
}

function paths(count: number) {
  return Array.from({ length: count }, (_, index) => `${PREFIX}${index.toString(16).padStart(64, '0')}_file-${index}.js`)
}

describe('server-side manifest existence check', () => {
  it('uses HEADs for small manifests and finds only existing exact keys', async () => {
    const wanted = paths(5)
    const { reader, calls } = fakeReader(new Map([[wanted[1]!, storedObject(10)], [wanted[3]!, storedObject(30)]]))
    const result = await findExistingManifestObjects(reader, PREFIX, wanted)
    expect([...result.found.keys()].sort()).toEqual([wanted[1], wanted[3]].sort())
    expect(calls.listPages).toBe(0)
    expect(calls.heads.sort()).toEqual([...wanted].sort())
  })

  it('answers a large manifest from a complete listing without per-file HEADs', async () => {
    const wanted = paths(MANIFEST_REUSE_HEAD_ONLY_MAX_ENTRIES * 4)
    const objects = new Map(wanted.filter((_, index) => index % 2 === 0).map(path => [path, storedObject(7)]))
    objects.set(`${PREFIX}${'f'.repeat(64)}_other-version.js`, storedObject(1))
    const { reader, calls } = fakeReader(objects, { pageSize: 50 })
    const result = await findExistingManifestObjects(reader, PREFIX, wanted)
    expect(result.found.size).toBe(wanted.length / 2)
    expect(calls.heads).toEqual([])
    expect(calls.listPages).toBeGreaterThan(1)
  })

  it('falls back to bounded HEADs when the listing exceeds its page budget', async () => {
    const wanted = paths(MANIFEST_REUSE_HEAD_ONLY_MAX_ENTRIES * 2)
    const objects = new Map(wanted.map(path => [path, storedObject(3)]))
    for (let index = 0; index < 500; index++)
      objects.set(`${PREFIX}!unrelated-${String(index).padStart(3, "0")}`, storedObject(1))
    const { reader, calls } = fakeReader(objects, { pageSize: 10 })
    const result = await findExistingManifestObjects(reader, PREFIX, wanted, { listPageBudget: 2, subrequestBudget: 40 })
    // The first page went past no wanted key, so the budget goes to HEADs instead of a second one.
    expect(calls.listPages).toBe(1)
    expect(calls.heads.length).toBe(39)
    // Only what the budget proved; the rest stays a client-side check.
    expect(result.found.size).toBe(39)
  })

  it('treats storage errors as unknown, never as existing', async () => {
    const wanted = paths(3)
    const { reader } = fakeReader(new Map(wanted.map(path => [path, storedObject(5)])), { failHead: new Set([wanted[0]!]) })
    const result = await findExistingManifestObjects(reader, PREFIX, wanted)
    expect(result.found.has(wanted[0]!)).toBe(false)
    expect(result.found.size).toBe(2)
    expect(result.failures).toBe(1)
    expect(result.firstFailure).toMatch(/^head:/)

    const large = paths(MANIFEST_REUSE_HEAD_ONLY_MAX_ENTRIES + 1)
    const failingList = fakeReader(new Map(large.map(path => [path, storedObject(5)])), { failList: true })
    const listed = await findExistingManifestObjects(failingList.reader, PREFIX, large)
    expect(listed.failures).toBe(1)
    expect(listed.firstFailure).toMatch(/^list:/)
    expect(describeStorageFailure(new Error('Storage HEAD returned 503'))).toBe('Error:503')
    expect(describeStorageFailure(Object.assign(new Error('x'), { statusCode: 403 }))).toBe('Error:403')
    expect(describeStorageFailure(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }))).toBe('TypeError:ECONNREFUSED')
    expect(describeStorageFailure(null)).toBe('null')
    expect(listed.found.size).toBe(large.length)
  })

  it('returns at the deadline even while a storage call is still in flight', async () => {
    const wanted = paths(MANIFEST_REUSE_HEAD_ONLY_MAX_ENTRIES + 1)
    let listResolved = false
    let releaseList: () => void = () => {}
    const reader: ManifestUploadObjectReader = {
      head: async () => storedObject(1),
      listPage: () => new Promise((resolve) => {
        releaseList = () => {
          listResolved = true
          resolve({ objects: wanted.map(key => ({ key, ...storedObject(1) })), nextToken: null })
        }
      }),
    }
    const result = await findExistingManifestObjects(reader, PREFIX, wanted, { deadlineMs: 20 })
    expect(listResolved).toBe(false)
    expect(result.found.size).toBe(0)
    // A late answer must not change the set already returned.
    releaseList()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(result.found.size).toBe(0)
  })

  it('signs receipts the set_manifest verifier accepts for that exact path only', async () => {
    const wanted = paths(2)
    const { reader } = fakeReader(new Map([[wanted[0]!, storedObject(1234)]]))
    const { receipts } = await createManifestReuseReceipts(reader, RECEIPT_SECRET, BUCKET, PREFIX, wanted)
    expect([...receipts.keys()]).toEqual([wanted[0]])
    const receipt = receipts.get(wanted[0]!)!
    await expect(verifyManifestSizeReceipts(RECEIPT_SECRET, [{ path: wanted[0]!, receipt }], BUCKET)).resolves.toEqual([1234])
    // A client cannot move a receipt to another path or forge it without the secret.
    await expect(verifyManifestSizeReceipts(RECEIPT_SECRET, [{ path: wanted[1]!, receipt }], BUCKET)).resolves.toBeNull()
    await expect(verifyManifestSizeReceipts('another-secret-another-secret-32', [{ path: wanted[0]!, receipt }], BUCKET)).resolves.toBeNull()
  })

  it('signs nothing without a receipt secret', async () => {
    const wanted = paths(1)
    const { reader, calls } = fakeReader(new Map([[wanted[0]!, storedObject(1)]]))
    const { receipts } = await createManifestReuseReceipts(reader, '', BUCKET, PREFIX, wanted)
    expect(receipts.size).toBe(0)
    expect(calls.heads).toEqual([])
  })

  it('signs 5,000 and 10,000 reused entries with one key import, bounded concurrency, preserved order, and real verification', { timeout: 30_000 }, async () => {
    for (const count of [5_000, 10_000]) {
      const wanted = paths(count)
      const objects = new Map(wanted.map((path, index) => [path, storedObject(100 + index)]))
      const { reader } = fakeReader(objects, { pageSize: 1_000 })

      const importSpy = vi.spyOn(crypto.subtle, 'importKey')
      const originalSign = crypto.subtle.sign.bind(crypto.subtle)
      let active = 0
      let maxActive = 0
      vi.spyOn(crypto.subtle, 'sign').mockImplementation(async (...args) => {
        maxActive = Math.max(maxActive, ++active)
        try {
          return await originalSign(...args)
        }
        finally {
          active--
        }
      })

      const result = await createManifestReuseReceipts(reader, RECEIPT_SECRET, BUCKET, PREFIX, wanted)
      expect(result.failures).toBe(0)
      expect(result.allMissingProven).toBe(true)
      expect(result.receipts.size).toBe(count)
      expect([...result.receipts.keys()]).toEqual(wanted)
      expect(importSpy).toHaveBeenCalledTimes(1)
      expect(maxActive).toBeGreaterThan(1)
      expect(maxActive).toBeLessThanOrEqual(MANIFEST_SIZE_RECEIPT_CONCURRENCY)

      vi.restoreAllMocks()

      const facts = await verifyManifestSizeReceiptFacts(
        RECEIPT_SECRET,
        BUCKET,
        wanted.map(path => ({ path, receipt: result.receipts.get(path)! })),
      )
      expect(facts).toHaveLength(count)
      expect(facts![0]!.size).toBe(100)
      expect(facts![count - 1]!.size).toBe(100 + count - 1)
    }
  })

  it('handles partial receipt signing failures deterministically without claiming allMissingProven', async () => {
    const wanted = paths(10)
    const objects = new Map(wanted.map((path, index) => [
      path,
      index === 2 || index === 7 ? { ...storedObject(10), size: -1 } : storedObject(50 + index),
    ]))
    const { reader } = fakeReader(objects)
    const result = await createManifestReuseReceipts(reader, RECEIPT_SECRET, BUCKET, PREFIX, wanted)
    expect(result.failures).toBe(2)
    expect(result.firstFailure).toBe('receipt:Error')
    expect(result.allMissingProven).toBe(false)
    expect([...result.receipts.keys()]).toEqual(wanted.filter((_, index) => index !== 2 && index !== 7))
    const verified = await verifyManifestSizeReceipts(
      RECEIPT_SECRET,
      [...result.receipts.entries()].map(([path, receipt]) => ({ path, receipt })),
      BUCKET,
    )
    expect(verified).toEqual([50, 51, 53, 54, 55, 56, 58, 59])
  })

  it('falls back cleanly if HMAC key import fails during reuse receipt signing', async () => {
    const wanted = paths(4)
    const { reader } = fakeReader(new Map(wanted.map(path => [path, storedObject(12)])))
    vi.spyOn(crypto.subtle, 'importKey').mockRejectedValueOnce(new Error('crypto unavailable'))
    try {
      const result = await createManifestReuseReceipts(reader, RECEIPT_SECRET, BUCKET, PREFIX, wanted)
      expect(result.receipts.size).toBe(0)
      expect(result.failures).toBe(4)
      expect(result.firstFailure).toBe('receipt:Error')
      expect(result.allMissingProven).toBe(false)
    }
    finally {
      vi.restoreAllMocks()
    }
  })

  afterEach(() => vi.restoreAllMocks())
})

/** Keys as production builds them: sha256 of the file hash, then the file name. */
function hashedPaths(label: string, count: number) {
  return Array.from({ length: count }, (_, index) => `${PREFIX}${createHash('sha256').update(`${label}-${index}`).digest('hex')}_${label}-${index}.js`)
}

/** R2 as a Worker sees it: a fixed latency per call and at most 6 calls waiting, on fake timers. */
function simulatedR2(stored: Iterable<string>, options: {
  headMs?: number
  listMs?: number
  onList?: (prefix: string, token: string | null) => Promise<void> | void
} = {}) {
  const objects = new Set(stored)
  let sorted = [...objects].sort()
  const calls = { heads: 0, lists: [] as string[] }
  const waiting: Array<() => void> = []
  let free = 6
  const slot = async <T>(ms: number, run: () => T | Promise<T>): Promise<T> => {
    if (free > 0)
      free--
    else
      await new Promise<void>(resolve => waiting.push(resolve))
    try {
      await new Promise(resolve => setTimeout(resolve, ms))
      return await run()
    }
    finally {
      const next = waiting.shift()
      if (next)
        next()
      else
        free++
    }
  }
  const lowerBound = (value: string) => {
    let low = 0
    let high = sorted.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (sorted[middle]! < value)
        low = middle + 1
      else
        high = middle
    }
    return low
  }
  const meta = { size: 7, etag: 'etag', lastModified: 1 }
  const reader: ManifestUploadObjectReader = {
    head: key => slot(options.headMs ?? 280, () => {
      calls.heads++
      return objects.has(key) ? meta : null
    }),
    listPage: (prefix, token) => slot(options.listMs ?? 400, async () => {
      calls.lists.push(prefix)
      await options.onList?.(prefix, token)
      // A cursor is the last key already returned, so deletes do not shift later pages.
      const start = token ? lowerBound(`${token}\0`) : lowerBound(prefix)
      const page: string[] = []
      let index = start
      for (; index < sorted.length && page.length < 1_000 && sorted[index]!.startsWith(prefix); index++)
        page.push(sorted[index]!)
      const more = index < sorted.length && sorted[index]!.startsWith(prefix)
      return { objects: page.map(key => ({ key, ...meta })), nextToken: more ? page.at(-1)! : null }
    }),
  }
  const remove = (key: string) => {
    objects.delete(key)
    sorted = sorted.filter(candidate => candidate !== key)
  }
  return { reader, calls, objects, remove }
}

describe('server-side manifest existence check against a large folder', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** Runs the check on the fake clock and asserts no answer contradicts the bucket. */
  async function check(r2: ReturnType<typeof simulatedR2>, wanted: string[], options: Parameters<typeof findExistingManifestObjects>[3] = {}) {
    const startedAt = Date.now()
    let elapsedMs = -1
    const pending = findExistingManifestObjects(r2.reader, PREFIX, wanted, options).then((result) => {
      elapsedMs = Date.now() - startedAt
      return result
    })
    await vi.advanceTimersByTimeAsync(30_000)
    const result = await pending
    expect([...result.found.keys()].filter(key => !r2.objects.has(key))).toEqual([])
    expect([...result.checkedMissing].filter(key => r2.objects.has(key))).toEqual([])
    const unproven = wanted.filter(key => !result.found.has(key) && !result.checkedMissing.has(key))
    expect(result.allMissingProven).toBe(unproven.length === 0 && result.failures === 0 && !result.timedOut)
    return { ...result, unproven, elapsedMs }
  }

  it.each([
    { stored: 0, reused: 0, added: 5_000 },
    { stored: 900, reused: 300, added: 50 },
    { stored: 3_500, reused: 300, added: 50 },
    { stored: 20_000, reused: 900, added: 100 },
    { stored: 50_000, reused: 4_500, added: 500 },
    { stored: 60_000, reused: 9_000, added: 1_000 },
  ])('proves every file with listings only: $stored stored, $reused reused, $added new', async ({ stored, reused, added }) => {
    const storedKeys = hashedPaths('stored', stored)
    const r2 = simulatedR2(storedKeys)
    const result = await check(r2, [...storedKeys.slice(0, reused), ...hashedPaths('new', added)])
    expect(result.found.size).toBe(reused)
    expect(result.checkedMissing.size).toBe(added)
    expect(result.allMissingProven).toBe(true)
    expect(r2.calls.heads).toBe(0)
  })

  it('leaves the files to the CLI after one page when the folder is too large for the manifest', async () => {
    const storedKeys = hashedPaths('stored', 150_000)
    const r2 = simulatedR2(storedKeys)
    const result = await check(r2, storedKeys.slice(0, 351))
    expect(r2.calls).toEqual({ heads: 0, lists: [PREFIX] })
    expect(result.checkedMissing.size).toBe(0)
    expect(result.unproven.length).toBeGreaterThan(300)
    expect(result.timedOut).toBe(false)
  })

  it.each([5_000, 10_000])('keeps what completed shards proved when 150k stored objects outlast the deadline (%i files)', async (count) => {
    const storedKeys = hashedPaths('stored', 150_000)
    const r2 = simulatedR2(storedKeys, { listMs: 600 })
    const result = await check(r2, [...storedKeys.slice(0, count - 500), ...hashedPaths('new', 500)])
    expect(result.timedOut).toBe(true)
    expect(result.elapsedMs).toBeLessThanOrEqual(10_000)
    expect(result.found.size).toBeGreaterThan(count / 4)
    expect(result.checkedMissing.size).toBeGreaterThan(0)
    expect(result.unproven.length).toBeGreaterThan(0)
  })

  it('never calls a file missing when its shard failed, and still proves the other shards', async () => {
    const storedKeys = hashedPaths('stored', 20_000)
    const wanted = [...storedKeys.slice(0, 1_500), ...hashedPaths('new', 500)]
    const r2 = simulatedR2(storedKeys, {
      onList: (prefix, token) => {
        // The first page of the shard succeeds: a partial listing must not count as a proof either.
        if (prefix === `${PREFIX}7` && token)
          throw new Error('list unavailable')
      },
    })
    const result = await check(r2, wanted)
    expect(result.failures).toBe(1)
    expect(result.firstFailure).toBe('list:Error')
    expect([...result.checkedMissing].some(key => key.startsWith(`${PREFIX}7`))).toBe(false)
    expect(result.unproven.length).toBeGreaterThan(0)
    expect(result.unproven.every(key => key.startsWith(`${PREFIX}7`))).toBe(true)
  })

  it('returns the finished shards at the deadline when one shard stalls', async () => {
    const storedKeys = hashedPaths('stored', 20_000)
    const r2 = simulatedR2(storedKeys, {
      onList: prefix => prefix === `${PREFIX}7` ? new Promise<void>(() => {}) : undefined,
    })
    const result = await check(r2, [...storedKeys.slice(0, 400), ...hashedPaths('new', 100)])
    expect(result.timedOut).toBe(true)
    // 500 files cost the CLI about 5 s to check: the server never waits longer than that.
    expect(result.elapsedMs).toBe(5_000)
    expect(result.unproven.length).toBeGreaterThan(0)
    expect(result.unproven.every(key => key.startsWith(`${PREFIX}7`))).toBe(true)
  })

  it('does not return a file that was deleted before its shard was read', async () => {
    const storedKeys = hashedPaths('stored', 20_000)
    const deleted = [...storedKeys].sort()[10]!
    const r2 = simulatedR2(storedKeys, {
      onList: (prefix) => {
        if (prefix !== PREFIX)
          r2.remove(deleted)
      },
    })
    const result = await check(r2, [...new Set([deleted, ...storedKeys.slice(0, 1_000)])])
    expect(result.found.has(deleted)).toBe(false)
    expect(result.checkedMissing.has(deleted)).toBe(true)
  })

  it('keeps concurrent checks of the same app independent', async () => {
    const storedKeys = hashedPaths('stored', 20_000)
    const r2 = simulatedR2(storedKeys)
    const results = await Promise.all([
      check(r2, [...storedKeys.slice(0, 1_000), ...hashedPaths('first', 50)]),
      check(r2, [...storedKeys.slice(500, 1_500), ...hashedPaths('second', 70)]),
    ])
    expect(results.map(result => [result.found.size, result.checkedMissing.size])).toEqual([[1_000, 50], [1_000, 70]])
  })

  it('finds keys that do not start with a hash', async () => {
    const odd = ['Zebra.js', '_x.js', 'é.js', '😀.js'].map(name => `${PREFIX}${name}`)
    const oddMissing = ['Yak.js', '😁.js'].map(name => `${PREFIX}${name}`)
    const storedKeys = hashedPaths('stored', 20_000)
    const r2 = simulatedR2([...storedKeys, ...odd])
    const result = await check(r2, [...storedKeys.slice(0, 1_000), ...odd, ...oddMissing])
    expect(odd.every(key => result.found.has(key))).toBe(true)
    expect(oddMissing.every(key => result.checkedMissing.has(key))).toBe(true)
    expect(r2.calls.heads).toBe(0)
    expect(result.unproven).toEqual([])
  })

  it('stops an encrypted check as soon as every file is found', async () => {
    const storedKeys = hashedPaths('stored', 5_000).sort()
    const r2 = simulatedR2(storedKeys)
    const result = await check(r2, storedKeys.slice(0, 10), { preferList: true })
    expect(result.found.size).toBe(10)
    expect(r2.calls).toEqual({ heads: 0, lists: [PREFIX] })
  })

  it('stays within the page budget without guessing', async () => {
    const storedKeys = hashedPaths('stored', 20_000)
    const r2 = simulatedR2(storedKeys)
    const result = await check(r2, [...storedKeys.slice(0, 1_500), ...hashedPaths('new', 500)], { listPageBudget: 5 })
    expect(r2.calls.lists).toHaveLength(5)
    expect(result.unproven.length).toBeGreaterThan(0)
  })
})

describe('request_manifest_upload reuse response', () => {
  const request = validateManifestUploadRequest({
    protocol_version: 1,
    version_id: 77,
    delta_encryption: { enabled: false },
    manifest_upload_auto_enabled: false,
    file_hash_format: 'sha256_hex',
    entries: [0, 1, 2].map(id => ({
      id,
      file_name: `file-${id}.js`,
      compression: 'none',
      file_hash: String(id).repeat(64),
      uploaded_bytes_sha256: 'b'.repeat(64),
      uploaded_bytes_size: 10,
    })),
  })
  const baseOptions = {
    ownerOrg: 'org-1',
    appId: 'com.example.app',
    sessionKey: null,
    secret: CAPABILITY_SECRET,
    keyId: '2026-11-a',
    publicBaseUrl: 'https://api.example.invalid',
  }

  it('returns reuse with a receipt and no upload token for existing objects', async () => {
    let checkedPaths: string[] = []
    const response = await createManifestUploadResponse(request, {
      ...baseOptions,
      resolveReuseReceipts: async (prefix, paths) => {
        expect(prefix).toBe(PREFIX)
        checkedPaths = paths
        return new Map([[paths[1]!, 'v2.receipt-for-1']])
      },
    })
    expect(checkedPaths).toHaveLength(3)
    expect(response.default_action).toBe('upload_if_doesnt_exist')
    expect(response.entries[1]).toEqual({
      id: 1,
      s3_path_suffix: checkedPaths[1]!.slice(PREFIX.length),
      action: 'reuse',
      file_size_receipt: 'v2.receipt-for-1',
    })
    expect(response.entries[0]!.upload_token).toMatch(/^[\w-]{43}$/)
    expect(response.entries[0]).not.toHaveProperty('action')
    expect(response.entries[2]!.upload_token).toMatch(/^[\w-]{43}$/)

    // The published CLI contract accepts the mixed response.
    const resolved = resolveManifestUploadResponse(request, JSON.parse(JSON.stringify(response)))
    expect(resolved.entries.map(entry => entry.action)).toEqual(['upload_if_doesnt_exist', 'reuse', 'upload_if_doesnt_exist'])
    expect(resolved.entries[1]!.fileSizeReceipt).toBe('v2.receipt-for-1')
    expect(resolved.entries[1]!.uploadAuthorization).toBeUndefined()
  })

  it('keeps every entry on the client check when the server check fails', async () => {
    const response = await createManifestUploadResponse(request, {
      ...baseOptions,
      resolveReuseReceipts: async () => {
        throw new Error('storage down')
      },
    })
    expect(response.entries.every(entry => typeof entry.upload_token === 'string' && entry.action === undefined)).toBe(true)
  })

  it('sets default_action to upload when server exhaustively proves missing keys so CLI skips fallback HEAD probes', async () => {
    const response = await createManifestUploadResponse(request, {
      ...baseOptions,
      resolveReuseReceipts: async (_prefix, paths) => ({
        receipts: new Map([[paths[1]!, 'v2.receipt-for-1']]),
        checkedMissing: new Set([paths[0]!, paths[2]!]),
        allMissingProven: true,
      }),
    })
    expect(response.default_action).toBe('upload')
    expect(response.entries[0]!.action).toBeUndefined()
    expect(response.entries[1]!.action).toBe('reuse')
    expect(response.entries[2]!.action).toBeUndefined()

    const resolved = resolveManifestUploadResponse(request, JSON.parse(JSON.stringify(response)))
    expect(resolved.entries.map(entry => entry.action)).toEqual(['upload', 'reuse', 'upload'])
  })

  it('marks only proven-missing entries as upload when the server check is partial', async () => {
    const response = await createManifestUploadResponse(request, {
      ...baseOptions,
      resolveReuseReceipts: async (_prefix, paths) => ({
        receipts: new Map([[paths[1]!, 'v2.receipt-for-1']]),
        checkedMissing: new Set([paths[0]!]),
        allMissingProven: false,
      }),
    })
    expect(response.default_action).toBe('upload_if_doesnt_exist')
    expect(response.entries[0]!.action).toBe('upload')
    expect(response.entries[1]!.action).toBe('reuse')
    expect(response.entries[2]!.action).toBeUndefined()

    const resolved = resolveManifestUploadResponse(request, JSON.parse(JSON.stringify(response)))
    expect(resolved.entries.map(entry => entry.action)).toEqual(['upload', 'reuse', 'upload_if_doesnt_exist'])
  })

  it('prefers one listPage for encrypted delta uploads even below the HEAD-only entry threshold', async () => {
    const wanted = paths(10)
    const { reader, calls } = fakeReader(new Map())
    const result = await findExistingManifestObjects(reader, PREFIX, wanted, { preferList: true })
    expect(calls.listPages).toBe(1)
    expect(calls.heads).toEqual([])
    expect(result.allMissingProven).toBe(true)
    expect(result.checkedMissing.size).toBe(10)
  })

  it('reads object metadata and paginated listings from a native R2Bucket binding', async () => {
    const uploadedAt = Date.now() - 10_000
    const r2Bucket = {
      head: async (key: string) => key === `${PREFIX}a`
        ? { key, size: 42, etag: '"abc123"', uploaded: new Date(uploadedAt) }
        : null,
      list: async ({ cursor }: { cursor?: string }) => {
        if (!cursor) {
          return {
            objects: [{ key: `${PREFIX}a`, size: 42, etag: '"abc123"', uploaded: new Date(uploadedAt) }],
            truncated: true,
            cursor: 'page-2',
          }
        }
        return {
          objects: [{ key: `${PREFIX}b`, size: 99, etag: 'def456', uploaded: new Date(uploadedAt) }],
          truncated: false,
        }
      },
    } as unknown as R2Bucket

    const reader = createR2ManifestObjectReader(r2Bucket)
    expect(await reader.head(`${PREFIX}a`)).toEqual({ size: 42, etag: 'abc123', lastModified: uploadedAt })
    expect(await reader.head(`${PREFIX}missing`)).toBeNull()

    const page1 = await reader.listPage(PREFIX, null)
    expect(page1).toEqual({
      objects: [{ key: `${PREFIX}a`, size: 42, etag: 'abc123', lastModified: uploadedAt }],
      nextToken: 'page-2',
    })
    const page2 = await reader.listPage(PREFIX, page1.nextToken)
    expect(page2).toEqual({
      objects: [{ key: `${PREFIX}b`, size: 99, etag: 'def456', lastModified: uploadedAt }],
      nextToken: null,
    })
  })
})
