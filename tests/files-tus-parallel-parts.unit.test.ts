import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_RETRY_PARAMS, RetryBucket } from '../backend/functions/_backend/files/retry.ts'
import { countIsolateParts, UploadHandler } from '../backend/functions/_backend/files/uploadHandler.ts'
import { BUFFER_SIZE, TUS_VERSION, UPLOAD_INFO_KEY, X_CHECKSUM_SHA256 } from '../backend/functions/_backend/files/util.ts'

vi.mock('cloudflare:workers', () => ({ DurableObject: class {}, WorkerEntrypoint: class {} }))
vi.mock('hono/adapter', async importOriginal => ({ ...await importOriginal<typeof import('hono/adapter')>(), getRuntimeKey: () => 'node' }))
vi.mock('../backend/functions/_backend/utils/discord.ts', () => ({ sendDiscordAlert500: vi.fn(async () => {}), sendDiscordAlert: vi.fn(async () => {}) }))

const MB = 1024 * 1024
const r2Key = 'orgs/test/apps/com.test.parallel/bundle.zip'
const url = `http://localhost/files/upload/attachments/${r2Key}`
const md5 = (bytes: Uint8Array) => createHash('md5').update(bytes).digest('hex')

interface Call { partNumber: number, bytes: Uint8Array, answer: () => void, fail: (message: string) => void, answered: boolean }

/** R2 as documented: a part ETag is the MD5 of the part, and complete refuses a part whose latest write differs. */
function fakeR2() {
  const calls: Call[] = []
  const objects = new Map<string, Uint8Array>()
  const uploads: Map<number, Uint8Array>[] = []
  const completed: number[][] = []
  const control = { auto: false, maxOnTheWay: 0 }
  const onTheWay = () => calls.filter(call => !call.answered).length
  const multipart = (id: number) => ({
    uploadId: String(id),
    uploadPart: (partNumber: number, view: Uint8Array) => new Promise((resolve, reject) => {
      const call: Call = {
        partNumber,
        bytes: view,
        answered: false,
        // Reads the bytes only now, so a buffer that is reused too early corrupts the object.
        answer: () => {
          call.answered = true
          uploads[id].set(partNumber, view.slice())
          resolve({ partNumber, etag: md5(view) })
        },
        fail: (message) => {
          call.answered = true
          reject(new Error(message))
        },
      }
      calls.push(call)
      control.maxOnTheWay = Math.max(control.maxOnTheWay, onTheWay())
      if (control.auto)
        setTimeout(call.answer, Math.random() * 10)
    }),
    abort: async () => {},
    complete: async (parts: { partNumber: number, etag: string }[]) => {
      for (const part of parts) {
        if (md5(uploads[id].get(part.partNumber)!) !== part.etag)
          throw new Error('completeMultipartUpload: One or more of the specified parts could not be found. (10025)')
      }
      completed.push(parts.map(part => part.partNumber))
      const bytes = Buffer.concat(parts.map(part => uploads[id].get(part.partNumber)!))
      objects.set(r2Key, bytes)
      return { key: r2Key, size: bytes.byteLength, uploaded: new Date(), etag: 'e', version: 'v' }
    },
  })
  const bucket = {
    createMultipartUpload: async () => multipart(uploads.push(new Map()) - 1),
    resumeMultipartUpload: (_key: string, id: string) => multipart(Number(id)),
    head: async (key: string) => objects.has(key) ? { key, size: objects.get(key)!.byteLength } : null,
    get: async (key: string) => objects.has(key) ? { size: objects.get(key)!.byteLength, body: new Response(objects.get(key)! as any).body } : null,
    delete: async (key: string) => { objects.delete(key) },
    put: async (key: string, value: Uint8Array) => { objects.set(key, value.slice()) },
  }
  return { bucket, calls, uploads, objects, completed, control, onTheWay }
}

async function setup() {
  const r2 = fakeR2()
  const stored = new Map<string, any>()
  const storage = {
    get: async (key: string) => structuredClone(stored.get(key)),
    put: async (key: string, value: unknown) => { stored.set(key, structuredClone(value)) },
    deleteAll: async () => stored.clear(),
    deleteAlarm: async () => {},
    setAlarm: async () => {},
    getAlarm: async () => Date.now() + 86_400_000,
  }
  /** A new instance of the object, as after a crash or a deploy */
  const start = () => {
    const handler = new UploadHandler({ storage } as any, { ATTACHMENT_BUCKET: r2.bucket as any, MANIFEST_SIZE_RECEIPT_SECRET: '' })
    ;(handler as any).ctx = { storage, id: 'object', waitUntil: () => {} }
    // One attempt per part: the retries themselves are RetryBucket's business.
    handler.retryBucket = new RetryBucket(r2.bucket as any, { ...DEFAULT_RETRY_PARAMS, maxRetries: 0 })
    return handler
  }
  const headers = { 'Tus-Resumable': TUS_VERSION }
  const create = async (handler: UploadHandler, length: number, extra = {}) =>
    (await handler.fetch(new Request('http://localhost/files/upload/attachments', { method: 'POST', headers: { ...headers, ...extra, 'Upload-Length': String(length), 'Upload-Metadata': `filename ${btoa(r2Key)}` } }))).status
  const patch = async (handler: UploadHandler, offset: number, body: any, signal?: AbortSignal) =>
    await handler.fetch(new Request(url, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': String(offset) }, body, signal, duplex: 'half' } as RequestInit))
  const head = async (handler: UploadHandler) => Number((await handler.fetch(new Request(url, { method: 'HEAD', headers }))).headers.get('Upload-Offset'))
  const sentParts = (count: number) => vi.waitFor(() => expect(r2.calls.length).toBe(count))
  return { ...r2, stored, start, create, patch, head, sentParts }
}

/** A body that sends its bytes, then stays open like a client that stopped sending */
function openBody(bytes: Uint8Array) {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
      c.enqueue(bytes)
    },
  })
  return { stream, fail: () => controller.error(new Error('Network connection lost.')) }
}

const tick = () => new Promise(resolve => setTimeout(resolve, 20))

describe('large TUS uploads send up to 3 parts to R2 at once', () => {
  afterEach(() => {
    vi.useRealTimers()
    delete (crypto as any).DigestStream
  })

  it('never sends a fourth part, records parts in order only, and stores the same bytes', async () => {
    const t = await setup()
    const data = randomBytes(27 * MB)
    const handler = t.start()
    await t.create(handler, data.length)
    const response = t.patch(handler, 0, data)
    await t.sentParts(3)
    // Part 3 and part 2 are in R2, part 1 is not: nothing may be recorded.
    t.calls[2].answer()
    t.calls[1].answer()
    await tick()
    expect(t.calls).toHaveLength(3)
    expect(t.stored.get(UPLOAD_INFO_KEY).uploadOffset).toBe(0)
    t.control.auto = true
    t.calls[0].answer()
    expect((await response).status).toBe(204)
    expect(t.control.maxOnTheWay).toBe(3)
    expect(t.completed).toEqual([[1, 2, 3, 4, 5, 6]])
    expect(Buffer.compare(t.objects.get(r2Key)!, data)).toBe(0)
    expect(countIsolateParts()).toBe(0)
  })

  it.each([['the request signal', true], ['a failed body', false]])('keeps the parts on their way when the client leaves (%s)', async (_, bySignal) => {
    const t = await setup()
    const data = randomBytes(27 * MB)
    const handler = t.start()
    await t.create(handler, data.length)
    const abort = new AbortController()
    const body = openBody(data.subarray(0, 13 * MB))
    const first = t.patch(handler, 0, body.stream, abort.signal)
    await t.sentParts(2)
    if (bySignal)
      abort.abort()
    body.fail()
    await tick()
    t.calls[1].answer()
    t.calls[0].answer()
    const offset = await t.head(handler)
    expect(offset).toBeGreaterThanOrEqual(2 * BUFFER_SIZE)
    expect((await first).headers.get('Upload-Offset')).toBe(String(offset))
    t.control.auto = true
    expect((await t.patch(handler, offset, data.subarray(offset))).status).toBe(204)
    expect(t.calls.map(call => call.partNumber)).toEqual([1, 2, 3, 4, 5, 6])
    expect(Buffer.compare(t.objects.get(r2Key)!, data)).toBe(0)
    expect(countIsolateParts()).toBe(0)
  })

  it.each([['the request signal', true], ['a failed body', false]])('does not wait for a stuck part when the client leaves (%s), and its late write does not hurt', async (_, bySignal) => {
    const t = await setup()
    const data = randomBytes(27 * MB)
    const handler = t.start()
    await t.create(handler, data.length)
    const abort = new AbortController()
    const body = openBody(data.subarray(0, 13 * MB))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const first = t.patch(handler, 0, body.stream, abort.signal)
    await t.sentParts(2)
    t.calls[0].answer()
    if (bySignal)
      abort.abort()
    body.fail()
    await vi.advanceTimersByTimeAsync(11_000)
    expect((await first).headers.get('Upload-Offset')).toBe(String(BUFFER_SIZE))
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()
    expect(await t.head(handler)).toBe(BUFFER_SIZE)
    expect(t.onTheWay()).toBe(1)

    // The stuck part counts, so only two more may join it.
    const second = t.patch(handler, BUFFER_SIZE, data.subarray(BUFFER_SIZE))
    await t.sentParts(4)
    expect(t.calls.map(call => call.partNumber)).toEqual([1, 2, 2, 3])
    t.control.auto = true
    t.calls[2].answer()
    t.calls[1].answer()
    t.calls[3].answer()
    expect((await second).status).toBe(204)
    expect(t.completed).toEqual([[1, 2, 3, 4, 5, 6]])
    expect(Buffer.compare(t.objects.get(r2Key)!, data)).toBe(0)
    expect(t.control.maxOnTheWay).toBe(3)
    expect(countIsolateParts()).toBe(0)
  })

  it('gives up on a part R2 never answers, frees the lock, and the resume finishes', async () => {
    const t = await setup()
    const data = randomBytes(27 * MB)
    const handler = t.start()
    await t.create(handler, data.length)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const response = t.patch(handler, 0, data)
    await vi.waitFor(() => expect(t.calls.length).toBe(3))
    t.calls[0].answer()
    await vi.waitFor(() => expect(t.calls.length).toBe(4))
    await vi.advanceTimersByTimeAsync(61_000)
    expect((await response).status).toBe(503)
    expect(vi.getTimerCount()).toBe(0)
    vi.useRealTimers()

    expect(await t.head(handler)).toBe(BUFFER_SIZE)
    t.control.auto = true
    expect((await t.patch(handler, BUFFER_SIZE, data.subarray(BUFFER_SIZE))).status).toBe(204)
    expect(t.completed).toEqual([[1, 2, 3, 4, 5, 6]])
    expect(Buffer.compare(t.objects.get(r2Key)!, data)).toBe(0)
    t.calls.filter(call => !call.answered).forEach(call => call.answer())
    await tick()
    expect(countIsolateParts()).toBe(0)
  })

  it.each([
    ['an R2 error', 'uploadPart: We encountered an internal error. Please try again. (10001)', 503, BUFFER_SIZE],
    ['a multipart upload that is gone', 'uploadPart: The specified multipart upload does not exist. (10024)', 409, 0],
  ])('answers %s like before and counts no part afterwards', async (_, message, status, offset) => {
    const t = await setup()
    const data = randomBytes(27 * MB)
    const handler = t.start()
    await t.create(handler, data.length)
    const response = t.patch(handler, 0, data)
    await t.sentParts(3)
    t.calls[2].answer()
    t.calls[1].fail(message)
    await tick()
    t.calls[0].answer()
    expect((await response).status).toBe(status)
    expect(await t.head(handler)).toBe(offset)
    // Every part has settled, except the one sent into the slot part 1 freed, if any.
    t.calls.filter(call => !call.answered).forEach(call => call.answer())
    await tick()
    expect(countIsolateParts()).toBe(0)
  })

  it('refuses a body longer than announced and counts no part afterwards', async () => {
    const t = await setup()
    t.control.auto = true
    const handler = t.start()
    await t.create(handler, 12 * MB)
    expect((await t.patch(handler, 0, randomBytes(18 * MB))).status).toBe(413)
    await tick()
    expect(t.stored.size).toBe(0)
    expect(countIsolateParts()).toBe(0)
  })

  it('keeps the stored state of a deploy or crash readable: consecutive parts, nothing new', async () => {
    const t = await setup()
    const data = randomBytes(27 * MB)
    const dead = t.start()
    await t.create(dead, data.length)
    void t.patch(dead, 0, openBody(data.subarray(0, 17 * MB)).stream)
    await t.sentParts(3)
    t.calls[0].answer()
    await vi.waitFor(() => expect(t.stored.has('1')).toBe(true))
    // The dead object's other parts are on their way: they are neither stored nor counted for ever.
    expect(Object.fromEntries(t.stored)).toEqual({
      [UPLOAD_INFO_KEY]: { r2Key, hasTempObject: false, uploadLength: data.length, multipartUploadId: '0', uploadOffset: BUFFER_SIZE },
      1: { part: { partNumber: 1, etag: md5(data.subarray(0, BUFFER_SIZE)) }, length: BUFFER_SIZE },
    })
    expect(countIsolateParts()).toBe(2)
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 })
    expect(countIsolateParts()).toBe(0)
    vi.useRealTimers()

    t.control.auto = true
    const next = t.start()
    expect(await t.head(next)).toBe(BUFFER_SIZE)
    expect((await t.patch(next, BUFFER_SIZE, data.subarray(BUFFER_SIZE))).status).toBe(204)
    expect(t.completed).toEqual([[1, 2, 3, 4, 5, 6]])
    expect(Buffer.compare(t.objects.get(r2Key)!, data)).toBe(0)
  })

  it('gives a new upload of the same name its own multipart upload', async () => {
    const t = await setup()
    const handler = t.start()
    const old = randomBytes(27 * MB)
    await t.create(handler, old.length)
    const body = openBody(old.subarray(0, 13 * MB))
    const first = t.patch(handler, 0, body.stream)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    await t.sentParts(2)
    body.fail()
    await vi.advanceTimersByTimeAsync(11_000)
    await first
    vi.useRealTimers()

    const data = randomBytes(27 * MB)
    expect(await t.create(handler, data.length)).toBe(201)
    t.control.auto = true
    const second = t.patch(handler, 0, data)
    await vi.waitFor(() => expect(t.uploads[1]?.size).toBeGreaterThan(0))
    t.calls[0].answer()
    t.calls[1].answer()
    expect((await second).status).toBe(204)
    expect(Buffer.compare(t.objects.get(r2Key)!, data)).toBe(0)
  })

  it('sends one part at a time when other uploads of the isolate use the budget', async () => {
    const uploads = await Promise.all(Array.from({ length: 6 }, () => setup()))
    const data = randomBytes(27 * MB)
    const responses = []
    for (const t of uploads) {
      const handler = t.start()
      await t.create(handler, data.length)
      responses.push(t.patch(handler, 0, data))
      await vi.waitFor(() => expect(t.calls.length).toBeGreaterThan(0))
      await tick()
    }
    expect(uploads.map(t => t.calls.length)).toEqual([3, 2, 1, 1, 1, 1])
    for (const t of uploads) {
      t.control.auto = true
      t.calls.forEach(call => call.answer())
    }
    for (const response of responses)
      expect((await response).status).toBe(204)
    for (const t of uploads)
      expect(Buffer.compare(t.objects.get(r2Key)!, data)).toBe(0)
    expect(countIsolateParts()).toBe(0)
  })

  it.each([[true, 204], [false, 415]])('checks a client checksum over the bytes in order (right: %s)', async (right, status) => {
    // Node has no crypto.DigestStream.
    ;(crypto as any).DigestStream = class extends WritableStream {
      digest: Promise<ArrayBuffer>
      constructor() {
        const hash = createHash('sha256')
        let done!: (digest: ArrayBuffer) => void
        super({
          write: (chunk: Uint8Array) => { hash.update(chunk) },
          close: () => done(new Uint8Array(hash.digest()).buffer),
        })
        this.digest = new Promise((resolve) => { done = resolve })
      }
    }
    const t = await setup()
    t.control.auto = true
    const data = randomBytes(27 * MB)
    const checksum = createHash('sha256').update(data).digest('base64')
    if (!right)
      data[12 * MB] ^= 1
    const handler = t.start()
    await t.create(handler, data.length, { [X_CHECKSUM_SHA256]: checksum })
    expect((await t.patch(handler, 0, data)).status).toBe(status)
    expect(t.objects.has(r2Key)).toBe(right)
  })
})
