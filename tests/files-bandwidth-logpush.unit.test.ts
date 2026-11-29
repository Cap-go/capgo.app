import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import pluginWorker from '../cloudflare_workers/plugin/index.ts'
import { parseJsonc, WRANGLER_PATH } from '../scripts/generate-plugin-route-hosts.ts'
import { consumerAddArgs, FIELD_NAMES, logpushJobBody, logpushJobNeedsUpdate, wranglerSetupSteps } from '../scripts/setup-files-bandwidth-logpush.ts'
import {
  aggregateFilesBandwidth,
  buildFilesBandwidthMessages,
  chunkFilesBandwidth,
  deviceIdOfRequestUri,
  emptyFilesBandwidthReadStats,
  enqueueFilesBandwidthFile,
  FILES_BANDWIDTH_DONE_PREFIX,
  FILES_BANDWIDTH_FILES_QUEUE,
  FILES_BANDWIDTH_READ_PREFIXES,
  FILES_BANDWIDTH_REPLAY_QUEUE,
  handleFilesBandwidthMessage,
  MAX_ENTRIES_PER_CHUNK,
  parseFilesBandwidthLine,
  replayFilesBandwidthChunk,
} from '../supabase/functions/_backend/plugin_runtime/utils/filesBandwidthReplay.ts'

const ORG = '046a36ac-e03c-4590-9257-bd6c9dba9ee8'
const DEVICE = '6f0a1b2c-3d4e-4f50-8a6b-7c8d9e0f1a2b'

function logLine(overrides: Record<string, unknown> = {}) {
  const path = overrides.ClientRequestPath ?? `/files/read/attachments/orgs/${ORG}/apps/com.demo.app/delta/abc_main.js`
  return JSON.stringify({
    ClientRequestHost: 'plugin.eu.capgo.app',
    ClientRequestPath: path,
    ClientRequestURI: `${path}?key=sum&device_id=${DEVICE}`,
    EdgeResponseStatus: 200,
    EdgeResponseBodyBytes: 1000,
    EdgeStartTimestamp: 1764115200000000000,
    RayID: 'ray-1',
    CacheCacheStatus: 'dynamic',
    WorkerSubrequest: false,
    ...overrides,
  })
}

/** In-memory R2 bucket with create-only puts (If-None-Match: *). */
function memoryBucket(initial: Record<string, string> = {}) {
  const objects = new Map(Object.entries(initial))
  const body = (text: string) => ({ body: new Response(text).body, text: async () => text })
  return {
    objects,
    get: vi.fn(async (key: string) => (objects.has(key) ? body(objects.get(key)!) : null)),
    head: vi.fn(async (key: string) => (objects.has(key) ? { key } : null)),
    put: vi.fn(async (key: string, value: string, options?: { onlyIf?: Headers }) => {
      if (options?.onlyIf instanceof Headers && options.onlyIf.get('if-none-match') === '*' && objects.has(key))
        return null
      objects.set(key, value)
      return { key }
    }),
    delete: vi.fn(async (key: string) => {
      objects.delete(key)
    }),
  }
}

function memoryQueue() {
  const sent: unknown[] = []
  return {
    sent,
    sendBatch: vi.fn(async (messages: { body: unknown }[]) => {
      sent.push(...messages.map(message => message.body))
    }),
    send: vi.fn(async (body: unknown) => {
      sent.push(body)
    }),
  }
}

function dataset() {
  return { writeDataPoint: vi.fn() }
}

describe('files bandwidth Logpush line parser', () => {
  it('reads app_id from the path and device_id from the query', () => {
    expect(parseFilesBandwidthLine(logLine())).toEqual({ appId: 'com.demo.app', deviceId: DEVICE, bytes: 1000, rayId: 'ray-1' })
    expect(parseFilesBandwidthLine(logLine({ ClientRequestPath: `/private/files/read/attachments/orgs/${ORG}/apps/com.demo.app/1.0.0.zip`, EdgeResponseStatus: 206 })))
      .toMatchObject({ appId: 'com.demo.app', bytes: 1000 })
    // Percent-encoded app id segment, as the files handler decodes it.
    expect(parseFilesBandwidthLine(logLine({ ClientRequestPath: `/files/read/attachments/orgs/${ORG}/apps/com%2Edemo%2Eapp/x.zip` })))
      .toMatchObject({ appId: 'com.demo.app' })
  })

  it('ignores what is not a billed eyeball download', () => {
    const stats = emptyFilesBandwidthReadStats()
    const ignored = [
      logLine({ EdgeResponseStatus: 304 }),
      logLine({ EdgeResponseStatus: 404 }),
      logLine({ EdgeResponseBodyBytes: 0 }),
      logLine({ WorkerSubrequest: true }),
      logLine({ ClientRequestHost: 'plugin.preprod.capgo.app' }),
      logLine({ ClientRequestHost: 'api.dev.capgo.app' }),
      logLine({ ClientRequestPath: '/updates' }),
      logLine({ ClientRequestPath: `/files/read/attachments/orgs/${ORG}/apps/../x` }),
      logLine({ ClientRequestPath: '/files/read/attachments/legacy/file.zip' }),
    ]
    for (const line of ignored)
      expect(parseFilesBandwidthLine(line, stats)).toBeNull()
    expect(stats.ignored).toBe(ignored.length)

    expect(parseFilesBandwidthLine(logLine({ ClientRequestURI: '/files/read/attachments/x?key=1' }), stats)).toBeNull()
    expect(stats.noDevice).toBe(1)
    expect(parseFilesBandwidthLine('{not json', stats)).toBeNull()
    expect(parseFilesBandwidthLine(logLine({ RayID: undefined }), stats)).toBeNull()
    expect(stats.invalid).toBe(2)
    expect(parseFilesBandwidthLine('', stats)).toBeNull()
  })

  it('takes device_id from the query only, bounded', () => {
    expect(deviceIdOfRequestUri('/a?device_id=d1&key=k')).toBe('d1')
    expect(deviceIdOfRequestUri('/a?key=k')).toBeNull()
    expect(deviceIdOfRequestUri('/a/device_id=d1')).toBeNull()
    expect(deviceIdOfRequestUri(`/a?device_id=${'x'.repeat(129)}`)).toBeNull()
  })

  it('covers the paths of the files worker cache key', () => {
    const cacheKey = readFileSync('cloudflare_workers/files/cache_key.ts', 'utf8')
    for (const prefix of FILES_BANDWIDTH_READ_PREFIXES)
      expect(cacheKey).toContain(`'${prefix}'`)
  })
})

describe('files bandwidth aggregation', () => {
  it('sums bytes per (app_id, device_id) and drops repeated RayIDs', async () => {
    const stats = emptyFilesBandwidthReadStats()
    const aggregates = await aggregateFilesBandwidth([
      logLine({ RayID: 'r1', EdgeResponseBodyBytes: 100 }),
      logLine({ RayID: 'r2', EdgeResponseBodyBytes: 200 }),
      logLine({ RayID: 'r2', EdgeResponseBodyBytes: 200 }),
      logLine({ RayID: 'r3', EdgeResponseBodyBytes: 50, ClientRequestURI: '/f?device_id=other' }),
      logLine({ RayID: 'r4', EdgeResponseBodyBytes: 7, ClientRequestPath: `/files/read/attachments/orgs/${ORG}/apps/com.another.app/a.js` }),
    ], stats)
    expect(aggregates.map(aggregate => aggregate.entry)).toEqual([
      ['com.another.app', DEVICE, 7],
      ['com.demo.app', DEVICE, 300],
      ['com.demo.app', 'other', 50],
    ])
    expect(stats).toMatchObject({ lines: 5, counted: 4, duplicates: 1, bytes: 357 })
  })

  it('chunks under the Analytics Engine limit, deterministically', async () => {
    const lines = Array.from({ length: 450 }, (_, index) => logLine({ RayID: `r${index}`, ClientRequestURI: `/f?device_id=d${index}` }))
    const chunks = chunkFilesBandwidth(await aggregateFilesBandwidth(lines))
    expect(chunks.map(chunk => chunk.length)).toEqual([MAX_ENTRIES_PER_CHUNK, MAX_ENTRIES_PER_CHUNK, 50])

    const first = await buildFilesBandwidthMessages('a.log.gz', lines)
    const reversed = await buildFilesBandwidthMessages('b.log.gz', [...lines].reverse())
    expect(reversed.map(message => message.filesBandwidth.claim)).toEqual(first.map(message => message.filesBandwidth.claim))
    expect(new Set(first.map(message => message.filesBandwidth.claim)).size).toBe(3)
  })
})

describe('files bandwidth replay idempotency', () => {
  it('writes a chunk once, whatever the number of deliveries', async () => {
    const env = { FILES_BANDWIDTH_LOGS: memoryBucket(), BANDWIDTH_USAGE: dataset() }
    const [message] = await buildFilesBandwidthMessages('f.log.gz', [logLine({ RayID: 'r1' }), logLine({ RayID: 'r2', EdgeResponseBodyBytes: 24 })])
    expect(await replayFilesBandwidthChunk(env as any, message!)).toEqual({ written: 1, rejected: 0, invalid: 0, duplicate: false })
    expect(await replayFilesBandwidthChunk(env as any, message!)).toEqual({ written: 0, duplicate: true })
    expect(env.BANDWIDTH_USAGE.writeDataPoint).toHaveBeenCalledOnce()
    expect(env.BANDWIDTH_USAGE.writeDataPoint).toHaveBeenCalledWith({ blobs: [DEVICE], doubles: [1024], indexes: ['com.demo.app'] })
    expect([...env.FILES_BANDWIDTH_LOGS.objects.keys()]).toEqual([`${FILES_BANDWIDTH_DONE_PREFIX}${message!.filesBandwidth.claim}`])
  })

  it('writes nothing when a concurrent delivery claimed the chunk first', async () => {
    const bucket = memoryBucket()
    const env = { FILES_BANDWIDTH_LOGS: bucket, BANDWIDTH_USAGE: dataset() }
    const [message] = await buildFilesBandwidthMessages('f.log.gz', [logLine()])
    // Both deliveries find no claim; only one create-only put succeeds.
    bucket.get.mockResolvedValueOnce(null).mockResolvedValueOnce(null)
    await Promise.all([replayFilesBandwidthChunk(env as any, message!, { id: 'a', attempt: 1 }), replayFilesBandwidthChunk(env as any, message!, { id: 'b', attempt: 1 })])
    expect(env.BANDWIDTH_USAGE.writeDataPoint).toHaveBeenCalledOnce()
  })

  it('retries (throws) without writing when the claim cannot be stored', async () => {
    const bucket = memoryBucket()
    bucket.put.mockRejectedValueOnce(new Error('R2 down'))
    const env = { FILES_BANDWIDTH_LOGS: bucket, BANDWIDTH_USAGE: dataset() }
    const [message] = await buildFilesBandwidthMessages('f.log.gz', [logLine()])
    await expect(replayFilesBandwidthChunk(env as any, message!)).rejects.toThrow('R2 down')
    expect(env.BANDWIDTH_USAGE.writeDataPoint).not.toHaveBeenCalled()
    expect(await replayFilesBandwidthChunk(env as any, message!)).toEqual({ written: 1, rejected: 0, invalid: 0, duplicate: false })
  })

  it('counts a log object once: repeated notification, retried file, and the same file pushed twice', async () => {
    const content = Array.from({ length: 300 }, (_, index) => logLine({ RayID: `r${index}`, ClientRequestURI: `/f?device_id=d${index}` })).join('\n')
    const bucket = memoryBucket({ '20261127/a.log': content, '20261127/a-again.log': content })
    const queue = memoryQueue()
    const env = { FILES_BANDWIDTH_LOGS: bucket, FILES_BANDWIDTH_REPLAY: queue, BANDWIDTH_USAGE: dataset() }

    const notification = (key: string) => ({ action: 'PutObject', object: { key } })
    await handleFilesBandwidthMessage(env as any, 'm1', notification('20261127/a.log'))
    await handleFilesBandwidthMessage(env as any, 'm2', notification('20261127/a.log'))
    await handleFilesBandwidthMessage(env as any, 'm3', notification('20261127/a-again.log'))
    expect(bucket.objects.has('20261127/a.log')).toBe(false)
    expect(queue.sent).toHaveLength(4)

    // Each chunk message delivered twice.
    for (const body of [...queue.sent, ...queue.sent])
      await handleFilesBandwidthMessage(env as any, 'replay', body)
    expect(env.BANDWIDTH_USAGE.writeDataPoint).toHaveBeenCalledTimes(300)
  })

  it('resumes a file from the first group it failed to send', async () => {
    const content = Array.from({ length: 20_500 }, (_, index) => logLine({ RayID: `r${index}`, ClientRequestURI: `/f?device_id=d${index}` })).join('\n')
    const bucket = memoryBucket({ 'big.log': content })
    const queue = memoryQueue()
    queue.sendBatch.mockImplementationOnce(async (messages: { body: unknown }[]) => {
      queue.sent.push(...messages.map(message => message.body))
    }).mockRejectedValueOnce(new Error('queue down'))
    const env = { FILES_BANDWIDTH_LOGS: bucket, FILES_BANDWIDTH_REPLAY: queue }

    const first = await enqueueFilesBandwidthFile(env as any, 'big.log')
    expect(first).toMatchObject({ chunks: 103, resumeFromGroup: 1 })
    expect(bucket.objects.has('big.log')).toBe(true)
    const resume = queue.sent.at(-1)
    expect(resume).toEqual({ filesBandwidthFile: 'big.log', fromGroup: 1, attempt: 1 })
    const firstGroup = queue.sent.length - 1
    expect(firstGroup).toBeGreaterThan(0)
    expect(firstGroup).toBeLessThan(103)

    queue.sent.length = 0
    await handleFilesBandwidthMessage(env as any, 'resume', resume)
    // The rest of the chunks, none of the first group again.
    expect(queue.sent).toHaveLength(103 - firstGroup)
    expect(bucket.objects.has('big.log')).toBe(false)
    expect([...bucket.objects.keys()]).toEqual([])
  })

  it('stops rescheduling after the resume budget and lets the queue retry it', async () => {
    const content = Array.from({ length: 20_500 }, (_, index) => logLine({ RayID: `r${index}`, ClientRequestURI: `/f?device_id=d${index}` })).join('\n')
    const bucket = memoryBucket({ 'big.log': content })
    const queue = memoryQueue()
    queue.sendBatch.mockRejectedValue(new Error('queue down'))
    const env = { FILES_BANDWIDTH_LOGS: bucket, FILES_BANDWIDTH_REPLAY: queue }
    let message: unknown = { action: 'PutObject', object: { key: 'big.log' } }
    for (let attempt = 1; attempt < 5; attempt++) {
      await handleFilesBandwidthMessage(env as any, `m${attempt}`, message)
      message = queue.sent.at(-1)
      expect(message).toEqual({ filesBandwidthFile: 'big.log', fromGroup: 0, attempt })
    }
    await expect(handleFilesBandwidthMessage(env as any, 'm5', message)).rejects.toThrow('queue down')
    expect(queue.send).toHaveBeenCalledTimes(4)
  })

  it('validates Analytics Engine indexes before the claim and isolates rejected points', async () => {
    const longApp = `com.${'a'.repeat(100)}`
    expect(parseFilesBandwidthLine(logLine({ ClientRequestPath: `/files/read/attachments/orgs/${ORG}/apps/${longApp}/delta/abc_main.js` }))).toBeNull()
    const ds = dataset()
    ds.writeDataPoint.mockImplementationOnce(() => {
      throw new Error('rejected')
    })
    const env = { FILES_BANDWIDTH_LOGS: memoryBucket(), BANDWIDTH_USAGE: ds }
    const message = { filesBandwidth: { file: 'f', chunk: 0, claim: 'c1', entries: [[longApp, DEVICE, 10], ['com.a.app', DEVICE, 10], ['com.b.app', DEVICE, 20]] } }
    expect(await replayFilesBandwidthChunk(env as any, message as any)).toEqual({ written: 1, rejected: 1, invalid: 1, duplicate: false })
    expect(ds.writeDataPoint).toHaveBeenCalledTimes(2)
  })

  it('writes the points once when a claim put commits but its response is lost', async () => {
    const bucket = memoryBucket()
    const realPut = bucket.put.getMockImplementation()!
    bucket.put.mockImplementationOnce(async (key: string, value: string, options?: { onlyIf?: Headers }) => {
      await realPut(key, value, options)
      throw new Error('connection reset')
    })
    // The re-read after the lost response fails too, so this attempt is retried.
    bucket.get.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('R2 down'))
    const env = { FILES_BANDWIDTH_LOGS: bucket, BANDWIDTH_USAGE: dataset() }
    const [message] = await buildFilesBandwidthMessages('f.log.gz', [logLine()])
    await expect(replayFilesBandwidthChunk(env as any, message!, { id: 'm', attempt: 1 })).rejects.toThrow('connection reset')
    expect(env.BANDWIDTH_USAGE.writeDataPoint).not.toHaveBeenCalled()
    // The retry finds its own unfinished claim and writes the points.
    expect(await replayFilesBandwidthChunk(env as any, message!, { id: 'm', attempt: 2 })).toMatchObject({ written: 1, duplicate: false })
    // Once done, nothing writes again.
    expect(await replayFilesBandwidthChunk(env as any, message!, { id: 'm', attempt: 3 })).toEqual({ written: 0, duplicate: true })
    expect(env.BANDWIDTH_USAGE.writeDataPoint).toHaveBeenCalledOnce()
  })

  it('owns a claim whose put response was lost when the re-read shows its token', async () => {
    const bucket = memoryBucket()
    const realPut = bucket.put.getMockImplementation()!
    bucket.put.mockImplementationOnce(async (key: string, value: string, options?: { onlyIf?: Headers }) => {
      await realPut(key, value, options)
      throw new Error('connection reset')
    })
    const env = { FILES_BANDWIDTH_LOGS: bucket, BANDWIDTH_USAGE: dataset() }
    const [message] = await buildFilesBandwidthMessages('f.log.gz', [logLine()])
    expect(await replayFilesBandwidthChunk(env as any, message!, { id: 'm', attempt: 1 })).toMatchObject({ written: 1, duplicate: false })
    expect(env.BANDWIDTH_USAGE.writeDataPoint).toHaveBeenCalledOnce()
  })

  it('does not let another message finish a pending claim', async () => {
    const bucket = memoryBucket()
    const env = { FILES_BANDWIDTH_LOGS: bucket, BANDWIDTH_USAGE: dataset() }
    const [message] = await buildFilesBandwidthMessages('f.log.gz', [logLine()])
    bucket.objects.set(`${FILES_BANDWIDTH_DONE_PREFIX}${message!.filesBandwidth.claim}`, 'pending|other|1')
    expect(await replayFilesBandwidthChunk(env as any, message!, { id: 'm', attempt: 2 })).toEqual({ written: 0, duplicate: true })
  })

  it('reads base64 TUS upload IDs like the files worker', () => {
    const tusId = btoa(`capgo/orgs/${ORG}/apps/com.demo.app/delta/abc_main.js/upload-id`)
    const path = `/files/read/attachments/${tusId}`
    expect(parseFilesBandwidthLine(logLine({ ClientRequestPath: path, ClientRequestURI: `${path}?device_id=${DEVICE}` }))).toMatchObject({ appId: 'com.demo.app', deviceId: DEVICE })
  })

  it('never reads its own claims and progress objects as logs', async () => {
    const bucket = memoryBucket({ [`${FILES_BANDWIDTH_DONE_PREFIX}abc`]: '' })
    const env = { FILES_BANDWIDTH_LOGS: bucket, FILES_BANDWIDTH_REPLAY: memoryQueue() }
    expect(await enqueueFilesBandwidthFile(env as any, `${FILES_BANDWIDTH_DONE_PREFIX}abc`)).toEqual({ skipped: true })
    expect(bucket.objects.has(`${FILES_BANDWIDTH_DONE_PREFIX}abc`)).toBe(true)
  })
})

describe('plugin worker files bandwidth queues', () => {
  it('handles them in the queue invocation, without the placed relay', async () => {
    const fetch = vi.fn()
    const bucket = memoryBucket()
    const env = { PLACED_SELF: { fetch }, API_SECRET: 's', FILES_BANDWIDTH_LOGS: bucket, FILES_BANDWIDTH_REPLAY: memoryQueue(), BANDWIDTH_USAGE: dataset() }
    const [chunk] = await buildFilesBandwidthMessages('f.log.gz', [logLine()])
    const messages = [{ id: 'm0', body: chunk, ack: vi.fn(), retry: vi.fn() }]
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    await pluginWorker.queue({ queue: FILES_BANDWIDTH_REPLAY_QUEUE, messages } as any, env as any, {} as any)
    expect(fetch).not.toHaveBeenCalled()
    expect(env.BANDWIDTH_USAGE.writeDataPoint).toHaveBeenCalledOnce()
    expect(messages[0]!.ack).toHaveBeenCalledOnce()

    const missing = [{ id: 'm1', body: { action: 'PutObject', object: { key: 'gone.log.gz' } }, ack: vi.fn(), retry: vi.fn() }]
    await pluginWorker.queue({ queue: FILES_BANDWIDTH_FILES_QUEUE, messages: missing } as any, env as any, {} as any)
    expect(bucket.get).toHaveBeenCalledWith('gone.log.gz')
    expect(missing[0]!.ack).toHaveBeenCalledOnce()
  })

  it('retries a message when the bindings are missing', async () => {
    const messages = [{ id: 'm0', body: { action: 'PutObject', object: { key: 'a.log.gz' } }, ack: vi.fn(), retry: vi.fn() }]
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    await pluginWorker.queue({ queue: FILES_BANDWIDTH_FILES_QUEUE, messages } as any, {} as any, {} as any)
    expect(messages[0]!.retry).toHaveBeenCalledOnce()
  })
})

describe('files-bandwidth:setup', () => {
  it('pushes successful eyeball file reads with the fields the replay reads', () => {
    const job = logpushJobBody('r2://bucket/{DATE}')
    expect(job.dataset).toBe('http_requests')
    for (const field of ['ClientRequestHost', 'ClientRequestPath', 'ClientRequestURI', 'EdgeResponseStatus', 'EdgeResponseBodyBytes', 'EdgeStartTimestamp', 'RayID', 'WorkerSubrequest'])
      expect(job.output_options.field_names).toContain(field)
    expect(job.output_options.field_names).toEqual(FIELD_NAMES)
    const [paths, statuses, subrequest] = JSON.parse(job.filter).where.and
    expect(paths.or.map((condition: { operator: string, value: string }) => [condition.operator, condition.value])).toEqual(FILES_BANDWIDTH_READ_PREFIXES.map(prefix => ['startsWith', prefix]))
    expect(statuses.or.map((condition: { value: number }) => condition.value)).toEqual([200, 206])
    expect(subrequest).toEqual({ key: 'WorkerSubrequest', operator: 'eq', value: false })
  })

  it('updates an existing Logpush job only when a setting differs', () => {
    const { destination_conf: _destination, ...current } = logpushJobBody('r2://bucket/{DATE}')
    expect(logpushJobNeedsUpdate({ id: 1, ...current })).toBe(false)
    expect(logpushJobNeedsUpdate({ id: 1, ...current, filter: null })).toBe(true)
    expect(logpushJobNeedsUpdate({ id: 1, ...current, output_options: { ...current.output_options, field_names: ['RayID'] } })).toBe(true)
    // A sampled job would undercount; an omitted rate means unsampled.
    expect(logpushJobNeedsUpdate({ id: 1, ...current, output_options: { ...current.output_options, sample_rate: 0.1 } })).toBe(true)
    expect(logpushJobNeedsUpdate({ id: 1, ...current, output_options: { ...current.output_options, sample_rate: undefined } })).toBe(false)
  })

  it('notifies only for Logpush files and keeps claims past queue retries', () => {
    const steps = wranglerSetupSteps()
    const notification = steps.find(step => step.includes('notification'))!
    expect(notification[notification.indexOf('--suffix') + 1]).toBe('.log.gz')
    const lifecycle = steps.find(step => step.includes('lifecycle'))!
    expect(Number(lifecycle[lifecycle.indexOf('--expire-days') + 1])).toBeGreaterThanOrEqual(5)
  })

  it('attaches the EU worker consumers, one chunk per replay invocation, within the retry budget', () => {
    const args = consumerAddArgs(parseJsonc(readFileSync(WRANGLER_PATH, 'utf8')))
    expect(args).toEqual([
      ['queues', 'consumer', 'add', 'capgo-files-bandwidth-files', 'capgo_plugin-eu-prod', '--batch-size', '5', '--batch-timeout', '5', '--message-retries', '3', '--dead-letter-queue', 'capgo-files-bandwidth-dlq'],
      ['queues', 'consumer', 'add', 'capgo-files-bandwidth-replay', 'capgo_plugin-eu-prod', '--batch-size', '1', '--batch-timeout', '1', '--message-retries', '3', '--dead-letter-queue', 'capgo-files-bandwidth-dlq'],
    ])
  })
})
