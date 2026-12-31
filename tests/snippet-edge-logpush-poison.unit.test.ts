import { Buffer } from 'node:buffer'
import { gzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import {
  decodeSnippetEdgeStat,
  enqueueSnippetEdgeStatsFile,
  handleSnippetEdgeStatsMessage,
  isLogpushDecodePoisonError,
  isSnippetEdgeStatsLogKey,
  isTransientSnippetEdgeIoError,
  logpushPayloadIsGzip,
  readLogpushRecords,
  reopenLogpushByteStream,
  SNIPPET_EDGE_DEAD_PREFIX,
  SNIPPET_EDGE_PROGRESS_PREFIX,
  unpackSnippetEdgeChunk,
} from '../backend/functions/_backend/plugin_runtime/utils/snippetEdgeReplay.ts'

vi.mock('../backend/functions/_backend/plugin_runtime/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  serializeError: vi.fn((error: unknown) => error),
}))

function encodeStat(value: unknown) {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

function logLine(stat: unknown) {
  return JSON.stringify({ ResponseHeaders: { 'x-capgo-edge-stat': encodeStat(stat) } })
}

function memoryBucket(initial: Record<string, BodyInit> = {}) {
  const objects = new Map<string, BodyInit>(Object.entries(initial))
  const bodyOf = (key: string) => ({
    body: new Response(objects.get(key)).body,
    text: async () => new Response(objects.get(key)).text(),
    arrayBuffer: async () => new Response(objects.get(key)).arrayBuffer(),
    httpMetadata: {},
    customMetadata: {},
  })
  return {
    objects,
    head: vi.fn(async (key: string) => (objects.has(key) ? { key } : null)),
    get: vi.fn(async (key: string) => (objects.has(key) ? bodyOf(key) : null)),
    put: vi.fn(async (key: string, value: string | ReadableStream<Uint8Array>) => {
      objects.set(key, await new Response(value as BodyInit).arrayBuffer())
    }),
    delete: vi.fn(async (key: string) => {
      objects.delete(key)
    }),
  }
}

describe('snippet edge logpush poison handling', () => {
  const stat = { e: 'updates' as const, b: '{"app_id":"com.edge.app"}', n: '1.0.0' }

  it.each(['native', 'legacy'])('decodes each header independently with the %s decoder', (mode) => {
    const native = Object.getOwnPropertyDescriptor(Uint8Array, 'fromBase64')
    // Node 24 lacks fromBase64. Use atob for strict input validation in the stand-in.
    const decoder = mode === 'native'
      ? vi.fn(Uint8Array.fromBase64 ?? ((value: string) => Buffer.from(atob(value), 'latin1')))
      : vi.spyOn(globalThis, 'atob')
    try {
      Object.defineProperty(Uint8Array, 'fromBase64', { configurable: true, value: mode === 'native' ? decoder : undefined })
      // Exercises both URL-safe characters and two omitted padding bytes.
      const record = { e: 'stats', b: '🚀東京ÿÿ' }
      const header = encodeStat(record)
      const bom = Buffer.from(`\uFEFF${JSON.stringify(record)}`).toString('base64url')
      const padded = Buffer.from(JSON.stringify(record)).toString('base64')
      expect(decodeSnippetEdgeStat(header)).toEqual(record)
      expect(decoder).toHaveBeenCalledWith(padded)
      expect(decodeSnippetEdgeStat(`${header}=`)).toEqual(record)
      expect(decodeSnippetEdgeStat(padded)).toEqual(record)
      expect(decodeSnippetEdgeStat(` \t\r\n${header}`)).toEqual(record)
      expect(decodeSnippetEdgeStat(bom)).toEqual(record)
      for (const invalid of ['', 'a', `${header}===`, `!${header}`, header.slice(0, -1), ` ${header}`])
        expect(decodeSnippetEdgeStat(invalid)).toBeNull()
      expect(decodeSnippetEdgeStat(bom)).toEqual(record)
    }
    finally {
      decoder.mockRestore()
      if (native)
        Object.defineProperty(Uint8Array, 'fromBase64', native)
      else
        Reflect.deleteProperty(Uint8Array, 'fromBase64')
    }
  })

  it('detects gzip from magic bytes, not only the key suffix', () => {
    expect(logpushPayloadIsGzip(new Uint8Array([0x1F, 0x8B, 0x08]))).toBe(true)
    expect(logpushPayloadIsGzip(new Uint8Array([0x7B, 0x22]))).toBe(false)
    expect(isSnippetEdgeStatsLogKey(`${SNIPPET_EDGE_PROGRESS_PREFIX}20261128/a.log.gz`)).toBe(false)
    expect(isSnippetEdgeStatsLogKey(`${SNIPPET_EDGE_DEAD_PREFIX}20261128/a.log.gz`)).toBe(false)
    expect(isSnippetEdgeStatsLogKey('20261128/a.log.gz')).toBe(true)
  })

  it('detects gzip when the magic bytes span chunk boundaries', async () => {
    const file = gzipSync(logLine(stat))
    const split = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(file.subarray(0, 1))
        controller.enqueue(file.subarray(1))
        controller.close()
      },
    })
    const { stream, gzip } = await reopenLogpushByteStream(split)
    expect(gzip).toBe(true)
    const records = []
    for await (const record of readLogpushRecords(stream))
      records.push(record)
    expect(records).toHaveLength(1)
  })

  it('classifies gunzip failures as poison, not transient stream errors', () => {
    expect(isLogpushDecodePoisonError(new TypeError('Decompression failed.'))).toBe(true)
    expect(isLogpushDecodePoisonError(new Error('R2 read timeout'))).toBe(false)
  })

  it('still replays valid gzip logpush bodies', async () => {
    const file = gzipSync([logLine(stat), logLine({ e: 'stats', b: '[]' })].join('\n'))
    const records = []
    for await (const record of readLogpushRecords(new Response(file).body!))
      records.push(record)
    expect(records.map(record => record.e)).toEqual(['updates', 'stats'])
  })

  it('acks progress object notifications without gunzip or looping', async () => {
    const logKey = '20261128/a.log.gz'
    const progressKey = `${SNIPPET_EDGE_PROGRESS_PREFIX}${logKey}`
    const bucket = memoryBucket({ [progressKey]: JSON.stringify({ groupsSent: 1 }) })
    const sent: unknown[] = []
    const env = {
      SNIPPET_EDGE_STATS_LOGS: bucket,
      SNIPPET_EDGE_STATS_REPLAY: {
        sendBatch: vi.fn(async (messages: { body: unknown }[]) => {
          sent.push(...messages.map(message => message.body))
        }),
        send: vi.fn(),
      },
    }
    await expect(handleSnippetEdgeStatsMessage(env as any, 'rq-1', { action: 'PutObject', object: { key: progressKey } }, vi.fn())).resolves.toBeUndefined()
    expect(sent).toHaveLength(0)
    expect(bucket.get).not.toHaveBeenCalledWith(logKey)
  })

  it('rethrows transient body read errors so the queue can retry', async () => {
    const logKey = '20261128/transient.log.gz'
    const env = {
      SNIPPET_EDGE_STATS_LOGS: {
        get: vi.fn(async () => ({
          body: new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.error(new Error('R2 read timeout'))
            },
          }),
          arrayBuffer: async () => new ArrayBuffer(0),
          text: async () => '',
          httpMetadata: {},
          customMetadata: {},
        })),
        head: vi.fn(),
        put: vi.fn(),
        delete: vi.fn(),
      },
      SNIPPET_EDGE_STATS_REPLAY: { sendBatch: vi.fn(), send: vi.fn() },
    }
    await expect(handleSnippetEdgeStatsMessage(env as any, 'rq-transient', { action: 'PutObject', object: { key: logKey } }, vi.fn()))
      .rejects.toThrow('R2 read timeout')
    expect(env.SNIPPET_EDGE_STATS_LOGS.put).not.toHaveBeenCalled()
    expect(env.SNIPPET_EDGE_STATS_LOGS.delete).not.toHaveBeenCalled()
  })

  it('drops corrupt gzip without throwing from the handler', async () => {
    const logKey = '20261128/bad.log.gz'
    const corrupt = new Uint8Array([0x1F, 0x8B, 0x08, 0x00, 0x01, 0x02])
    const bucket = memoryBucket({ [logKey]: corrupt })
    const env = {
      SNIPPET_EDGE_STATS_LOGS: bucket,
      SNIPPET_EDGE_STATS_REPLAY: { sendBatch: vi.fn(), send: vi.fn() },
    }
    await expect(handleSnippetEdgeStatsMessage(env as any, 'rq-2', { action: 'PutObject', object: { key: logKey } }, vi.fn())).resolves.toBeUndefined()
    expect(bucket.objects.has(logKey)).toBe(false)
    expect(bucket.objects.has(`${SNIPPET_EDGE_DEAD_PREFIX}${logKey}`)).toBe(true)
    expect(env.SNIPPET_EDGE_STATS_REPLAY.sendBatch).not.toHaveBeenCalled()
  })

  it('drops plain text under a .gz key without throwing', async () => {
    const logKey = '20261128/plain.log.gz'
    const bucket = memoryBucket({ [logKey]: logLine(stat) })
    const sent: unknown[] = []
    const env = {
      SNIPPET_EDGE_STATS_LOGS: bucket,
      SNIPPET_EDGE_STATS_REPLAY: {
        sendBatch: vi.fn(async (messages: { body: unknown }[]) => {
          sent.push(...messages.map(message => message.body))
        }),
        send: vi.fn(),
      },
    }
    await expect(handleSnippetEdgeStatsMessage(env as any, 'rq-3', { action: 'PutObject', object: { key: logKey } }, vi.fn())).resolves.toBeUndefined()
    expect(sent).toHaveLength(1)
    expect(await unpackSnippetEdgeChunk((sent[0] as any).snippetEdgeStatsPacked[0])).toHaveLength(1)
    expect(bucket.objects.has(logKey)).toBe(false)
  })

  it('classifies Cloudflare transient I/O errors without matching poison decode errors', () => {
    expect(isTransientSnippetEdgeIoError(new Error('Network connection lost.'))).toBe(true)
    expect(isTransientSnippetEdgeIoError(Object.assign(new Error('boom'), { retryable: true }))).toBe(true)
    expect(isTransientSnippetEdgeIoError(new Error('wrapper', { cause: new Error('Network connection lost.') }))).toBe(true)
    expect(isTransientSnippetEdgeIoError(new TypeError('Decompression failed.'))).toBe(false)
  })

  it('retries once when reading a Logpush object stream hits Network connection lost.', async () => {
    const logKey = '20261128/retry-read.log.gz'
    const invalidLine = JSON.stringify({ ResponseHeaders: { 'x-capgo-edge-stat': '!!!not-valid-base64!!!' } })
    const onPremLine = JSON.stringify({
      ClientRequestPath: '/updates',
      ResponseHeaders: { 'x-onprem-cached': 'true', 'x-onprem-app-id': 'com.oss.retry' },
    })
    const validFile = gzipSync([invalidLine, onPremLine, logLine(stat)].join('\n'))
    let getAttempts = 0
    const sent: unknown[] = []
    const writeDataPoint = vi.fn()
    const env = {
      APP_LOG_EXTERNAL: { writeDataPoint },
      SNIPPET_EDGE_STATS_LOGS: {
        get: vi.fn(async (key: string) => {
          if (key !== logKey)
            return null
          getAttempts += 1
          if (getAttempts === 1) {
            return {
              body: new ReadableStream<Uint8Array>({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode(`${invalidLine}\n${onPremLine}\n`))
                },
                pull(controller) {
                  controller.error(new Error('Network connection lost.'))
                },
              }),
              arrayBuffer: async () => new ArrayBuffer(0),
              text: async () => '',
              httpMetadata: {},
              customMetadata: {},
            }
          }
          return {
            body: new Response(validFile).body,
            arrayBuffer: async () => new Response(validFile).arrayBuffer(),
            text: async () => new Response(validFile).text(),
            httpMetadata: {},
            customMetadata: {},
          }
        }),
        head: vi.fn(),
        put: vi.fn(),
        delete: vi.fn(async () => undefined),
      },
      SNIPPET_EDGE_STATS_REPLAY: {
        sendBatch: vi.fn(async (messages: { body: unknown }[]) => {
          sent.push(...messages.map(message => message.body))
        }),
        send: vi.fn(),
      },
    }

    const result = await enqueueSnippetEdgeStatsFile(env as any, logKey)
    expect(getAttempts).toBe(2)
    expect(result.records).toBe(1)
    expect(result.invalid).toBe(1)
    expect(result.onPremPoints).toBe(1)
    expect(result.onPremEvents).toBe(1)
    expect(writeDataPoint).toHaveBeenCalledOnce()
    expect(sent).toHaveLength(1)
    expect(env.SNIPPET_EDGE_STATS_LOGS.delete).toHaveBeenCalledWith(logKey)
  })

  it('retries once when re-enqueuing failed replay records hits Network connection lost.', async () => {
    const send = vi.fn()
      .mockRejectedValueOnce(new Error('Network connection lost.'))
      .mockResolvedValueOnce(undefined)
    const env = {
      SNIPPET_EDGE_STATS_LOGS: memoryBucket(),
      SNIPPET_EDGE_STATS_REPLAY: { sendBatch: vi.fn(), send },
    }
    const failingFetch = vi.fn(async () => new Response('boom', { status: 500 }))

    await expect(handleSnippetEdgeStatsMessage(env as any, 'rq-replay', {
      snippetEdgeStats: [stat],
      attempt: 0,
    }, failingFetch)).resolves.toBeUndefined()

    expect(send).toHaveBeenCalledTimes(2)
  })

  it('rethrows when Network connection lost. persists past the in-process retry', async () => {
    const logKey = '20261128/persistent-network-loss.log.gz'
    const get = vi.fn(async () => {
      throw new Error('Network connection lost.')
    })
    const env = {
      SNIPPET_EDGE_STATS_LOGS: {
        get,
        head: vi.fn(),
        put: vi.fn(),
        delete: vi.fn(),
      },
      SNIPPET_EDGE_STATS_REPLAY: { sendBatch: vi.fn(), send: vi.fn() },
    }

    await expect(enqueueSnippetEdgeStatsFile(env as any, logKey)).rejects.toThrow('Network connection lost.')
    expect(get).toHaveBeenCalledTimes(2)
  })
})