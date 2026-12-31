import type { _Object, ListObjectsV2Command, ListObjectsV2CommandOutput } from '@aws-sdk/client-s3'
import fs, { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assembleJsonArrayFromNdjson,
  buildSupabaseOrgBundleCsv,
  fetchObjectsInventory,
  type BundleSizeResult,
  type Checkpoint,
  type SupabaseOrgVersion,
} from '../scripts/check_r2_big_files.ts'

function createFakeS3(
  pages: Array<{ token: string | undefined, contents: _Object[], nextToken?: string, failOnce?: boolean }>,
) {
  const byToken = new Map(pages.map(page => [page.token ?? '__START__', { ...page }]))
  const requestedTokens: Array<string | undefined> = []

  return {
    requestedTokens,
    send: async (command: unknown): Promise<ListObjectsV2CommandOutput> => {
      const cmd = command as ListObjectsV2Command
      const token = cmd.input.ContinuationToken
      requestedTokens.push(token)
      const entry = byToken.get(token ?? '__START__')
      if (!entry) {
        throw new Error(`Unexpected continuation token: ${String(token)}`)
      }
      if (entry.failOnce) {
        entry.failOnce = false
        throw new Error('Simulated R2 transient failure')
      }
      return {
        $metadata: {},
        Contents: entry.contents,
        IsTruncated: entry.nextToken !== undefined,
        NextContinuationToken: entry.nextToken,
      }
    },
  }
}

function legacyBuildSupabaseOrgBundleCsv(
  orgVersions: SupabaseOrgVersion[],
  sizeResults: BundleSizeResult[],
) {
  const csvData: Array<{
    app_id: string
    version_name: string
    version_id: string | number
    size_bytes: number
    size_gb: string
    link: string
  }> = []
  let foundSizes = 0
  let missingSizes = 0

  orgVersions.forEach((version) => {
    let sizeBytes = 0
    let found = false

    if (version.r2_path) {
      const sizeResult = sizeResults.find(result => result.version.id === version.id)
      if (sizeResult) {
        sizeBytes = sizeResult.size
        found = sizeResult.found
        if (found) {
          foundSizes++
        }
        else {
          missingSizes++
        }
      }
    }
    else {
      missingSizes++
    }

    const sizeGB = (sizeBytes / (1024 * 1024 * 1024)).toFixed(6)
    const webLink = `https://console.capgo.app/app/${version.app_id}/bundle/${version.id}`

    csvData.push({
      app_id: version.app_id ?? '',
      version_name: version.name ?? '',
      version_id: version.id ?? '',
      size_bytes: sizeBytes,
      size_gb: sizeGB,
      link: webLink,
    })
  })

  csvData.sort((a, b) => b.size_bytes - a.size_bytes)

  const csvHeaders = ['app_id', 'version_name', 'version_id', 'size_bytes', 'size_gb', 'link']
  const csvRows = csvData.filter(row => row.size_bytes > 0).map(row => [
    `"${row.app_id}"`,
    `"${row.version_name}"`,
    row.version_id,
    row.size_bytes,
    row.size_gb,
    `"${row.link}"`,
  ].join(','))

  return {
    csvData,
    csvContent: [csvHeaders.join(','), ...csvRows].join('\n'),
    foundSizes,
    missingSizes,
  }
}

describe('check_r2_big_files streaming inventory & CSV helpers', () => {
  const tempDirs: string[] = []

  function makeTempDir() {
    const dir = mkdtempSync(join(tmpdir(), 'check-r2-big-files-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    vi.restoreAllMocks()
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  it('streams multi-page inventory into byte-for-byte identical final JSON and cleans up temp files', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const dir = makeTempDir()
    const checkpointFile = join(dir, 'objects_checkpoint.json')
    const outputFile = join(dir, 'objects.json')
    const ndjsonFile = join(dir, 'objects.ndjson.tmp')

    const page1: _Object[] = [
      {
        Key: 'orgs/org-a/apps/app-1/1.0.0.zip',
        Size: 1024,
        ETag: '"etag-1"',
        LastModified: new Date('2026-01-01T00:00:00.000Z'),
      },
      {
        Key: 'orgs/org-a/apps/app-1/café\nline.zip',
        Size: 2048,
        ChecksumAlgorithm: ['SHA256'],
      },
    ]
    const page2: _Object[] = [
      {
        Key: 'orgs/org-b/apps/app-2/2.0.0.zip',
        Size: 0,
        Owner: { ID: 'owner-1', DisplayName: 'example' },
      },
    ]

    const s3 = createFakeS3([
      { token: undefined, contents: page1, nextToken: 'tok-2' },
      { token: 'tok-2', contents: page2 },
    ])

    const result = await fetchObjectsInventory(s3, {
      checkpointFile,
      outputFile,
      ndjsonFile,
      batchSize: 2,
    })

    expect(result).toEqual({
      objectCount: 3,
      outputFile,
      pagesFetched: 2,
    })
    expect(readFileSync(outputFile, 'utf8')).toBe(JSON.stringify([...page1, ...page2], null, 2))
    expect(existsSync(checkpointFile)).toBe(false)
    expect(existsSync(ndjsonFile)).toBe(false)
    expect(existsSync(`${outputFile}.tmp`)).toBe(false)
  })

  it('writes identical empty array JSON when bucket prefix has zero objects', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const dir = makeTempDir()
    const checkpointFile = join(dir, 'objects_checkpoint.json')
    const outputFile = join(dir, 'objects.json')
    const ndjsonFile = join(dir, 'objects.ndjson.tmp')

    const s3 = createFakeS3([{ token: undefined, contents: [] }])
    const result = await fetchObjectsInventory(s3, { checkpointFile, outputFile, ndjsonFile })

    expect(result.objectCount).toBe(0)
    expect(readFileSync(outputFile, 'utf8')).toBe(JSON.stringify([], null, 2))
    expect(existsSync(ndjsonFile)).toBe(false)
    expect(existsSync(checkpointFile)).toBe(false)
  })

  it('recovers from mid-run crash and truncates uncommitted/corrupted NDJSON tail on resume', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const dir = makeTempDir()
    const checkpointFile = join(dir, 'objects_checkpoint.json')
    const outputFile = join(dir, 'objects.json')
    const ndjsonFile = join(dir, 'objects.ndjson.tmp')

    const page1: _Object[] = [
      { Key: 'orgs/demo/apps/a/1.zip', Size: 100 },
      { Key: 'orgs/demo/apps/a/2-émoji-🚀.zip', Size: 200 },
    ]
    const page2: _Object[] = [
      { Key: 'orgs/demo/apps/a/3.zip', Size: 300 },
    ]
    const page3: _Object[] = [
      { Key: 'orgs/demo/apps/a/4.zip', Size: 400 },
    ]

    const s3 = createFakeS3([
      { token: undefined, contents: page1, nextToken: 'tok-2' },
      { token: 'tok-2', contents: page2, nextToken: 'tok-3', failOnce: true },
      { token: 'tok-3', contents: page3 },
    ])

    await expect(
      fetchObjectsInventory(s3, { checkpointFile, outputFile, ndjsonFile, batchSize: 2 }),
    ).rejects.toThrow('Simulated R2 transient failure')

    // Checkpoint is valid at end of page 1; simulate a half-written crashed append after it.
    const checkpoint = JSON.parse(readFileSync(checkpointFile, 'utf8')) as Checkpoint
    expect(checkpoint.continuationToken).toBe('tok-2')
    expect(checkpoint.objectCount).toBe(2)
    expect(typeof checkpoint.ndjsonBytes).toBe('number')

    appendFileSync(ndjsonFile, '{"Key":"orgs/demo/apps/a/partial-crash-garbage')

    const resumed = await fetchObjectsInventory(s3, { checkpointFile, outputFile, ndjsonFile, batchSize: 2 })
    expect(resumed.objectCount).toBe(4)
    expect(s3.requestedTokens).toEqual([undefined, 'tok-2', 'tok-2', 'tok-3'])
    expect(readFileSync(outputFile, 'utf8')).toBe(JSON.stringify([...page1, ...page2, ...page3], null, 2))
    expect(existsSync(checkpointFile)).toBe(false)
    expect(existsSync(ndjsonFile)).toBe(false)
  })

  it('migrates a legacy JSON checkpoint (without ndjsonBytes) on resume', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const dir = makeTempDir()
    const checkpointFile = join(dir, 'objects_checkpoint.json')
    const outputFile = join(dir, 'objects.json')
    const ndjsonFile = join(dir, 'objects.ndjson.tmp')

    const existing: _Object[] = [{ Key: 'orgs/legacy/apps/a/1.zip', Size: 512 }]
    const remaining: _Object[] = [{ Key: 'orgs/legacy/apps/a/2.zip', Size: 1024 }]

    writeFileSync(outputFile, JSON.stringify(existing, null, 2))
    writeFileSync(checkpointFile, JSON.stringify({
      continuationToken: 'legacy-tok-2',
      objectCount: 1,
      lastUpdate: '2026-01-01T00:00:00.000Z',
    }, null, 2))

    const s3 = createFakeS3([
      { token: 'legacy-tok-2', contents: remaining },
    ])

    const result = await fetchObjectsInventory(s3, { checkpointFile, outputFile, ndjsonFile })
    expect(result.objectCount).toBe(2)
    expect(readFileSync(outputFile, 'utf8')).toBe(JSON.stringify([...existing, ...remaining], null, 2))
    expect(existsSync(checkpointFile)).toBe(false)
    expect(existsSync(ndjsonFile)).toBe(false)
  })

  it('truncates extra uncommitted page during legacy checkpoint migration to prevent duplicates', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const dir = makeTempDir()
    const checkpointFile = join(dir, 'objects_checkpoint.json')
    const outputFile = join(dir, 'objects.json')
    const ndjsonFile = join(dir, 'objects.ndjson.tmp')

    const objA: _Object = { Key: 'orgs/legacy/apps/a/A.zip', Size: 100 }
    const objB: _Object = { Key: 'orgs/legacy/apps/a/B.zip', Size: 200 }

    // Legacy writer saved [A, B] before crashing prior to updating checkpoint from count=1 / token-for-B
    writeFileSync(outputFile, JSON.stringify([objA, objB], null, 2))
    writeFileSync(checkpointFile, JSON.stringify({
      continuationToken: 'tok-B',
      objectCount: 1,
      lastUpdate: '2026-01-01T00:00:00.000Z',
    }, null, 2))

    const s3 = createFakeS3([
      { token: 'tok-B', contents: [objB] },
    ])

    const result = await fetchObjectsInventory(s3, { checkpointFile, outputFile, ndjsonFile })
    expect(result.objectCount).toBe(2)
    expect(JSON.parse(readFileSync(outputFile, 'utf8'))).toEqual([objA, objB])
    expect(readFileSync(outputFile, 'utf8')).toBe(JSON.stringify([objA, objB], null, 2))
    expect(existsSync(checkpointFile)).toBe(false)
    expect(existsSync(ndjsonFile)).toBe(false)
  })

  it('fails explicitly when legacy checkpoint has objectCount > 0 but output file is missing, invalid, or truncated', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const dir = makeTempDir()
    const checkpointFile = join(dir, 'objects_checkpoint.json')
    const outputFile = join(dir, 'objects.json')
    const ndjsonFile = join(dir, 'objects.ndjson.tmp')
    const s3 = createFakeS3([
      { token: 'tok-B', contents: [{ Key: 'orgs/legacy/apps/a/B.zip', Size: 200 }] },
    ])

    // 1. Missing output file with objectCount = 1 must throw (never silently drop A)
    writeFileSync(checkpointFile, JSON.stringify({
      continuationToken: 'tok-B',
      objectCount: 1,
      lastUpdate: '2026-01-01T00:00:00.000Z',
    }, null, 2))
    await expect(
      fetchObjectsInventory(s3, { checkpointFile, outputFile, ndjsonFile }),
    ).rejects.toThrow('output file is missing')
    expect(s3.requestedTokens).toEqual([])

    // 2. Output file with invalid JSON
    writeFileSync(outputFile, '{not valid json')
    await expect(
      fetchObjectsInventory(s3, { checkpointFile, outputFile, ndjsonFile }),
    ).rejects.toThrow('not valid JSON')

    // 3. Output file is not an array
    writeFileSync(outputFile, JSON.stringify({ not: 'an array' }))
    await expect(
      fetchObjectsInventory(s3, { checkpointFile, outputFile, ndjsonFile }),
    ).rejects.toThrow('does not contain a JSON array')

    // 4. Output file has fewer objects than checkpoint.objectCount
    writeFileSync(outputFile, JSON.stringify([]))
    await expect(
      fetchObjectsInventory(s3, { checkpointFile, outputFile, ndjsonFile }),
    ).rejects.toThrow('only contains 0')

    // 5. Invalid legacy checkpoint objectCount (negative or non-integer)
    writeFileSync(checkpointFile, JSON.stringify({
      continuationToken: 'tok-B',
      objectCount: -1,
      lastUpdate: '2026-01-01T00:00:00.000Z',
    }, null, 2))
    await expect(
      fetchObjectsInventory(s3, { checkpointFile, outputFile, ndjsonFile }),
    ).rejects.toThrow('Invalid legacy checkpoint objectCount')
    expect(s3.requestedTokens).toEqual([])
  })

  it('starts cleanly with 0-byte NDJSON for legacy checkpoint with objectCount === 0 and no output file', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const dir = makeTempDir()
    const checkpointFile = join(dir, 'objects_checkpoint.json')
    const outputFile = join(dir, 'objects.json')
    const ndjsonFile = join(dir, 'objects.ndjson.tmp')

    writeFileSync(checkpointFile, JSON.stringify({
      continuationToken: 'tok-1',
      objectCount: 0,
      lastUpdate: '2026-01-01T00:00:00.000Z',
    }, null, 2))

    const page: _Object[] = [{ Key: 'orgs/empty-start/apps/a/1.zip', Size: 42 }]
    const s3 = createFakeS3([{ token: 'tok-1', contents: page }])

    const result = await fetchObjectsInventory(s3, { checkpointFile, outputFile, ndjsonFile })
    expect(result.objectCount).toBe(1)
    expect(readFileSync(outputFile, 'utf8')).toBe(JSON.stringify(page, null, 2))
    expect(existsSync(checkpointFile)).toBe(false)
    expect(existsSync(ndjsonFile)).toBe(false)
  })

  it('atomically persists converted checkpoint before fetching so a crash after migration resumes cleanly', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const dir = makeTempDir()
    const checkpointFile = join(dir, 'objects_checkpoint.json')
    const outputFile = join(dir, 'objects.json')
    const ndjsonFile = join(dir, 'objects.ndjson.tmp')

    const objA: _Object = { Key: 'orgs/legacy/apps/a/A.zip', Size: 100 }
    const objB: _Object = { Key: 'orgs/legacy/apps/a/B.zip', Size: 200 }

    // Legacy state with uncommitted extra object B in outputFile
    writeFileSync(outputFile, JSON.stringify([objA, objB], null, 2))
    writeFileSync(checkpointFile, JSON.stringify({
      continuationToken: 'tok-B',
      objectCount: 1,
      lastUpdate: '2026-01-01T00:00:00.000Z',
    }, null, 2))

    const s3 = createFakeS3([
      { token: 'tok-B', contents: [objB], failOnce: true },
    ])

    // First attempt migrates checkpoint atomically, then fails when fetching page tok-B
    await expect(
      fetchObjectsInventory(s3, { checkpointFile, outputFile, ndjsonFile }),
    ).rejects.toThrow('Simulated R2 transient failure')

    const migratedCheckpoint = JSON.parse(readFileSync(checkpointFile, 'utf8')) as Checkpoint
    expect(migratedCheckpoint.continuationToken).toBe('tok-B')
    expect(migratedCheckpoint.objectCount).toBe(1)
    expect(migratedCheckpoint.ndjsonBytes).toBe(Buffer.byteLength(`${JSON.stringify(objA)}\n`, 'utf8'))
    expect(readFileSync(ndjsonFile, 'utf8')).toBe(`${JSON.stringify(objA)}\n`)

    // Remove the old legacy outputFile to prove the resumed run relies on the converted streaming checkpoint
    rmSync(outputFile)

    const resumed = await fetchObjectsInventory(s3, { checkpointFile, outputFile, ndjsonFile })
    expect(resumed.objectCount).toBe(2)
    expect(s3.requestedTokens).toEqual(['tok-B', 'tok-B'])
    expect(readFileSync(outputFile, 'utf8')).toBe(JSON.stringify([objA, objB], null, 2))
    expect(existsSync(checkpointFile)).toBe(false)
    expect(existsSync(ndjsonFile)).toBe(false)
  })

  it('removes checkpoint before NDJSON after publishing final JSON and recovers cleanly if interrupted between unlinks', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const dir = makeTempDir()
    const checkpointFile = join(dir, 'objects_checkpoint.json')
    const outputFile = join(dir, 'objects.json')
    const ndjsonFile = join(dir, 'objects.ndjson.tmp')

    const page1: _Object[] = [{ Key: 'orgs/order/apps/a/1.zip', Size: 100 }]
    const page2: _Object[] = [{ Key: 'orgs/order/apps/a/2.zip', Size: 200 }]

    // Verify unlink ordering: checkpointFile MUST be removed before ndjsonFile
    const unlinkedPaths: string[] = []
    const realUnlinkSync = fs.unlinkSync
    let failOnNdjsonUnlink = true
    const unlinkSpy = vi.spyOn(fs, 'unlinkSync').mockImplementation((targetPath) => {
      const pathStr = String(targetPath)
      unlinkedPaths.push(pathStr)
      if (failOnNdjsonUnlink && pathStr === ndjsonFile) {
        failOnNdjsonUnlink = false
        throw new Error('Simulated crash after checkpoint removal before NDJSON unlink')
      }
      return realUnlinkSync(targetPath)
    })

    const firstS3 = createFakeS3([
      { token: undefined, contents: page1, nextToken: 'tok-2' },
      { token: 'tok-2', contents: page2 },
    ])

    await expect(
      fetchObjectsInventory(firstS3, { checkpointFile, outputFile, ndjsonFile, batchSize: 1 }),
    ).rejects.toThrow('Simulated crash after checkpoint removal before NDJSON unlink')

    // Checkpoint was unlinked first, output JSON is already published, NDJSON was left behind
    expect(unlinkedPaths).toEqual([checkpointFile, ndjsonFile])
    expect(readFileSync(outputFile, 'utf8')).toBe(JSON.stringify([...page1, ...page2], null, 2))
    expect(existsSync(checkpointFile)).toBe(false)
    expect(existsSync(ndjsonFile)).toBe(true)

    // Subsequent fresh run succeeds cleanly despite the leftover NDJSON file
    unlinkSpy.mockRestore()
    const secondUnlinked: string[] = []
    vi.spyOn(fs, 'unlinkSync').mockImplementation((targetPath) => {
      secondUnlinked.push(String(targetPath))
      return realUnlinkSync(targetPath)
    })

    const freshS3 = createFakeS3([
      { token: undefined, contents: page1, nextToken: 'tok-2' },
      { token: 'tok-2', contents: page2 },
    ])
    const freshResult = await fetchObjectsInventory(freshS3, {
      checkpointFile,
      outputFile,
      ndjsonFile,
      batchSize: 1,
    })

    expect(freshResult.objectCount).toBe(2)
    expect(secondUnlinked).toEqual([checkpointFile, ndjsonFile])
    expect(readFileSync(outputFile, 'utf8')).toBe(JSON.stringify([...page1, ...page2], null, 2))
    expect(existsSync(checkpointFile)).toBe(false)
    expect(existsSync(ndjsonFile)).toBe(false)
  })

  it('fails fast when checkpoint references a missing or truncated NDJSON file', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const dir = makeTempDir()
    const checkpointFile = join(dir, 'objects_checkpoint.json')
    const outputFile = join(dir, 'objects.json')
    const ndjsonFile = join(dir, 'objects.ndjson.tmp')

    writeFileSync(checkpointFile, JSON.stringify({
      continuationToken: 'tok-2',
      objectCount: 5,
      ndjsonBytes: 500,
      lastUpdate: '2026-01-01T00:00:00.000Z',
    }))

    const s3 = createFakeS3([])
    await expect(
      fetchObjectsInventory(s3, { checkpointFile, outputFile, ndjsonFile }),
    ).rejects.toThrow('missing inventory temp file')

    writeFileSync(ndjsonFile, 'short')
    await expect(
      fetchObjectsInventory(s3, { checkpointFile, outputFile, ndjsonFile }),
    ).rejects.toThrow('shorter than checkpoint offset')
  })

  it('assembles large multi-chunk NDJSON with multi-byte UTF-8 keys byte-identically to JSON.stringify', () => {
    const dir = makeTempDir()
    const ndjsonFile = join(dir, 'large.ndjson')
    const outputFile = join(dir, 'large.json')

    // Exceed the 1 MiB read chunk size so UTF-8 characters cross chunk boundaries
    const objects: _Object[] = Array.from({ length: 12_000 }, (_, i) => ({
      Key: `orgs/org-${i % 10}/apps/app-émoji-🚀-${i}/bundle-${i}.zip`,
      Size: i * 1024,
      ETag: `"etag-${i}"`,
    }))

    writeFileSync(ndjsonFile, `${objects.map(obj => JSON.stringify(obj)).join('\n')}\n`)
    assembleJsonArrayFromNdjson(ndjsonFile, outputFile)

    expect(readFileSync(outputFile, 'utf8')).toBe(JSON.stringify(objects, null, 2))
  })

  it('matches legacy Array.find CSV output, first-match duplicate handling, sorting, and counters', () => {
    const orgVersions: SupabaseOrgVersion[] = [
      { id: 'v-1', app_id: 'com.example.a', name: '1.0.0', r2_path: 'orgs/o/apps/a/1.zip' },
      { id: 'v-2', app_id: 'com.example.a', name: '1.0.1', r2_path: 'orgs/o/apps/a/2.zip' },
      { id: 'v-3', app_id: 'com.example.b', name: '2.0.0', r2_path: 'orgs/o/apps/b/3.zip' },
      { id: 'v-4', app_id: 'com.example.b', name: '2.0.1', r2_path: 'orgs/o/apps/b/not-in-local.zip' },
      { id: 'v-5', app_id: 'com.example.c', name: '3.0.0', r2_path: null },
      { id: 'v-6', app_id: 'com.example.c', name: '3.0.1', r2_path: 'orgs/o/apps/c/zero-found.zip' },
      { id: 'v-7', app_id: 'com.example.d', name: '4.0.0', r2_path: 'orgs/o/apps/d/tie.zip' },
      { id: 'v-8', app_id: 'com.example.d', name: '4.0.1', r2_path: 'orgs/o/apps/d/dup.zip' },
    ]

    const sizeResults: BundleSizeResult[] = [
      { version: orgVersions[0]!, size: 5_000_000, found: true },
      { version: orgVersions[1]!, size: 0, found: false },
      { version: orgVersions[2]!, size: 12_000_000, found: true },
      { version: orgVersions[5]!, size: 0, found: true },
      { version: orgVersions[6]!, size: 5_000_000, found: true },
      // Duplicate ID entries: first entry MUST win to match Array.prototype.find
      { version: orgVersions[7]!, size: 7_500_000, found: true },
      { version: orgVersions[7]!, size: 99_999_999, found: false },
    ]

    const actual = buildSupabaseOrgBundleCsv(orgVersions, sizeResults)
    const expected = legacyBuildSupabaseOrgBundleCsv(orgVersions, sizeResults)

    expect(actual).toEqual(expected)
    expect(actual.foundSizes).toBe(5)
    expect(actual.missingSizes).toBe(2)
    expect(actual.csvData.map(row => row.version_id)).toEqual([
      'v-3', 'v-8', 'v-1', 'v-7', 'v-2', 'v-4', 'v-5', 'v-6',
    ])
    // Only rows with size_bytes > 0 appear in CSV content
    expect(actual.csvContent.split('\n')).toHaveLength(5)
  })
})
