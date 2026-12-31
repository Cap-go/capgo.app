import { Buffer } from 'node:buffer'
import { createHash, randomBytes } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { filesTestUtils } from '../backend/functions/_backend/files/files.ts'
import { DEFAULT_RETRY_PARAMS, RetryBucket } from '../backend/functions/_backend/files/retry.ts'
import { countIsolateParts, readPartsInFlight, UploadHandler } from '../backend/functions/_backend/files/uploadHandler.ts'
import { BUFFER_SIZE, TUS_VERSION, UPLOAD_HANDLER_RESET_REASON, UPLOAD_INFO_KEY, X_CHECKSUM_SHA256, X_UPLOAD_HANDLER_RESET } from '../backend/functions/_backend/files/util.ts'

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

interface Handler { fetch: (request: Request) => Promise<Response> }

async function setup(env: Record<string, string> = {}) {
  const r2 = fakeR2()
  const stored = new Map<string, any>()
  // What survives a reset: writes reach it only with sync().
  const disk = new Map<string, any>()
  const resets: string[] = []
  const storage = {
    sync: async () => {
      disk.clear()
      stored.forEach((value, key) => disk.set(key, value))
    },
    get: async (key: string) => structuredClone(stored.get(key)),
    put: async (key: string, value: unknown) => { stored.set(key, structuredClone(value)) },
    deleteAll: async () => stored.clear(),
    deleteAlarm: async () => {},
    setAlarm: async () => {},
    getAlarm: async () => Date.now() + 86_400_000,
  }
  /** A new instance of the object, as after a crash or a deploy */
  const start = (maxRetries = 0) => {
    const handler = new UploadHandler({ storage } as any, { ATTACHMENT_BUCKET: r2.bucket as any, MANIFEST_SIZE_RECEIPT_SECRET: '', ...env })
    let dead = false
    ;(handler as any).ctx = {
      storage,
      id: 'object',
      waitUntil: () => {},
      abort: (reason: string) => {
        // A dead object runs no timers any more.
        if (dead)
          return
        dead = true
        resets.push(reason)
        stored.clear()
        disk.forEach((value, key) => stored.set(key, value))
        throw new Error(reason)
      },
    }
    // One attempt per part: the retries themselves are RetryBucket's business.
    handler.retryBucket = new RetryBucket(r2.bucket as any, { ...DEFAULT_RETRY_PARAMS, maxRetries })
    return handler
  }
  /** The object as the files worker reaches it: after a reset, the next call starts a new instance. */
  const object = (maxRetries = 0) => {
    let instance = start(maxRetries)
    return {
      get instance() {
        return instance
      },
      fetch: async (request: Request) => {
        try {
          return await instance.fetch(request)
        }
        catch (error) {
          if ((error as Error).message === UPLOAD_HANDLER_RESET_REASON)
            instance = start(maxRetries)
          throw error
        }
      },
    }
  }
  const headers = { 'Tus-Resumable': TUS_VERSION }
  const create = async (handler: Handler, length: number, extra = {}) =>
    (await handler.fetch(new Request('http://localhost/files/upload/attachments', { method: 'POST', headers: { ...headers, ...extra, 'Upload-Length': String(length), 'Upload-Metadata': `filename ${btoa(r2Key)}` } }))).status
  const patch = async (handler: Handler, offset: number, body: any, signal?: AbortSignal) =>
    await handler.fetch(new Request(url, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': String(offset) }, body, signal, duplex: 'half' } as RequestInit))
  const head = async (handler: Handler) => Number((await handler.fetch(new Request(url, { method: 'HEAD', headers }))).headers.get('Upload-Offset'))
  /** The same requests through the files worker, which resets the object when it asks for it */
  const context = { get: () => undefined } as any
  const workerFetch = async (handler: Handler, request: Request) => await filesTestUtils.fetchUploadHandlerWithRetry(context, handler as any, request)
  const viaWorker = (handler: Handler): Handler => ({ fetch: request => workerFetch(handler, request) })
  const sentParts = (count: number) => vi.waitFor(() => expect(r2.calls.length).toBe(count))
  return { ...r2, stored, resets, object, viaWorker, start, create, patch, head, sentParts }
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

/** Node has no crypto.DigestStream. */
class Sha256Stream extends WritableStream {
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

  it.each([[undefined, 3], ['', 3], ['nope', 3], ['0', 1], ['-4', 1], ['1', 1], ['2', 2], ['3', 3], ['50', 3]])('reads TUS_R2_PARTS_IN_FLIGHT=%s as %i', (value, expected) => {
    expect(readPartsInFlight(value)).toBe(expected)
  })

  it('sends one part at a time with the kill switch TUS_R2_PARTS_IN_FLIGHT=1', async () => {
    const t = await setup({ TUS_R2_PARTS_IN_FLIGHT: '1' })
    const data = randomBytes(27 * MB)
    const handler = t.start()
    await t.create(handler, data.length)
    t.control.auto = true
    expect((await t.patch(handler, 0, data)).status).toBe(204)
    expect(t.control.maxOnTheWay).toBe(1)
    expect(t.completed).toEqual([[1, 2, 3, 4, 5, 6]])
    expect(Buffer.compare(t.objects.get(r2Key)!, data)).toBe(0)
    expect(countIsolateParts()).toBe(0)
  })

  it('keeps a huge bundle on a slow R2 to 3 parts on their way and stores it intact', async () => {
    const t = await setup()
    // 30 parts, sent in small chunks like a slow client network
    const data = randomBytes(150 * MB)
    const chunk = 256 * 1024
    let sentBytes = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sentBytes >= data.length) {
          controller.close()
          return
        }
        controller.enqueue(data.subarray(sentBytes, sentBytes + chunk))
        sentBytes += chunk
      },
    })
    const handler = t.start()
    await t.create(handler, data.length)
    t.control.auto = true
    expect((await t.patch(handler, 0, body)).status).toBe(204)
    expect(t.control.maxOnTheWay).toBeLessThanOrEqual(3)
    expect(t.calls).toHaveLength(Math.ceil(data.length / BUFFER_SIZE))
    expect(t.completed.at(-1)).toEqual(t.completed.at(-1)!.map((_part, index) => index + 1))
    expect(Buffer.compare(t.objects.get(r2Key)!, data)).toBe(0)
    expect(countIsolateParts()).toBe(0)
  }, 60_000)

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

  // Every way out of a request while R2 has not answered some parts
  const mb27 = 27 * MB
  const fakeClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const macrotasks = async () => {
    for (let i = 0; i < 20; i++)
      await new Promise(resolve => setImmediate(resolve))
  }
  /** Moves the fake clock in steps, so that streams can move in between */
  const advance = async (seconds: number) => {
    await macrotasks()
    for (let i = 0; i < seconds; i++) {
      await vi.advanceTimersByTimeAsync(1000)
      await macrotasks()
    }
  }
  const internalError = 'uploadPart: We encountered an internal error. Please try again. (10001)'
  type Setup = Awaited<ReturnType<typeof setup>>
  interface Exit {
    status: number
    /** Upload offset for the resume, null when the upload is dropped */
    offset: number | null
    length?: number
    seconds: number
    checksum?: boolean
    act: (t: Setup, data: Uint8Array, client: Handler, instance: UploadHandler) => Promise<{ response: Promise<Response> }>
  }
  const exits: Record<string, Exit> = {
    'one part fails while two are stuck': {
      status: 503,
      offset: 0,
      seconds: 11,
      act: async (t, data, client) => {
        const response = t.patch(client, 0, data)
        await t.sentParts(3)
        t.calls[0].fail(internalError)
        return { response }
      },
    },
    'one part is stuck while the others finish': {
      status: 503,
      offset: BUFFER_SIZE,
      seconds: 71,
      act: async (t, data, client) => {
        const response = t.patch(client, 0, data)
        await t.sentParts(3)
        t.calls[0].answer()
        await t.sentParts(4)
        t.calls[2].answer()
        t.calls[3].answer()
        return { response }
      },
    },
    'all parts are stuck': {
      status: 503,
      offset: 0,
      seconds: 71,
      act: async (t, data, client) => {
        const response = t.patch(client, 0, data)
        await t.sentParts(3)
        return { response }
      },
    },
    'the last part is stuck': {
      status: 503,
      offset: 2 * BUFFER_SIZE,
      length: 12 * MB,
      seconds: 71,
      act: async (t, data, client) => {
        const response = t.patch(client, 0, data)
        await t.sentParts(3)
        t.calls[0].answer()
        t.calls[1].answer()
        return { response }
      },
    },
    'the client leaves (the request signal)': {
      status: 499,
      offset: BUFFER_SIZE,
      seconds: 11,
      act: async (t, data, client) => {
        const abort = new AbortController()
        const response = t.patch(client, 0, data, abort.signal)
        await t.sentParts(3)
        t.calls[0].answer()
        await t.sentParts(4)
        abort.abort()
        return { response }
      },
    },
    'the client leaves (a failed body)': {
      status: 204,
      offset: BUFFER_SIZE,
      seconds: 11,
      act: async (t, data, client) => {
        const body = openBody(data.subarray(0, 13 * MB))
        const response = t.patch(client, 0, body.stream)
        await t.sentParts(2)
        t.calls[0].answer()
        body.fail()
        return { response }
      },
    },
    'the body is longer than announced': {
      status: 413,
      offset: null,
      length: 12 * MB,
      seconds: 11,
      act: async (t, _data, client) => ({ response: t.patch(client, 0, randomBytes(18 * MB)) }),
    },
    'the multipart upload is gone': {
      status: 409,
      offset: null,
      seconds: 11,
      act: async (t, data, client) => {
        const response = t.patch(client, 0, data)
        await t.sentParts(3)
        t.calls[0].fail('uploadPart: The specified multipart upload does not exist. (10024)')
        return { response }
      },
    },
    'the checksum stream fails': {
      status: 500,
      offset: 0,
      seconds: 11,
      checksum: true,
      act: async (t, data, client) => {
        let writes = 0
        ;(crypto as any).DigestStream = class extends WritableStream {
          constructor() {
            super({
              write: () => {
                if (++writes === 3)
                  throw new Error('digest failed')
              },
            })
          }
        }
        return { response: t.patch(client, 0, data) }
      },
    },
    'a storage write fails': {
      status: 500,
      offset: 0,
      seconds: 11,
      act: async (t, data, client, instance) => {
        const { storage } = (instance as any).ctx
        const response = t.patch(client, 0, data)
        await t.sentParts(3)
        const { put } = storage
        storage.put = async () => { throw new Error('storage failed') }
        t.calls[0].answer()
        await macrotasks()
        storage.put = put
        return { response }
      },
    },
  }

  it.each(Object.entries(exits))('leaves nothing pending when %s', async (_, { status, offset, length = mb27, seconds, checksum, act }) => {
    const t = await setup()
    const data = randomBytes(length)
    const object = t.object()
    const client = t.viaWorker(object)
    expect(await t.create(client, length, checksum ? { [X_CHECKSUM_SHA256]: createHash('sha256').update(data).digest('base64') } : {})).toBe(201)
    fakeClock()
    const first = object.instance
    const pending = (await act(t, data, client, first)).response
    let done = false
    void pending.then(() => { done = true })
    // The time is bounded, and the client gets its answer.
    await advance(seconds)
    expect(done).toBe(true)
    const response = await pending
    expect(response.status).toBe(status)
    expect(response.headers.has(X_UPLOAD_HANDLER_RESET)).toBe(false)
    if (status === 503)
      expect(response.headers.get('Retry-After')).toBe('1')
    // R2 still holds a part, so the object was reset, once, and before the client could resume.
    expect(t.onTheWay()).toBeGreaterThan(0)
    expect(t.resets).toEqual([UPLOAD_HANDLER_RESET_REASON])
    expect(object.instance).not.toBe(first)
    expect(countIsolateParts()).toBe(0)
    vi.useRealTimers()
    ;(crypto as any).DigestStream = Sha256Stream

    if (offset == null) {
      expect(t.stored.size).toBe(0)
      return
    }
    // The state was on disk: the resume starts from it and gives the same file, late writes included.
    expect(await t.head(client)).toBe(offset)
    const late = t.calls.filter(call => !call.answered)
    const second = t.patch(client, offset, data.subarray(offset))
    await vi.waitFor(() => expect(t.onTheWay()).toBeGreaterThan(late.length))
    t.control.auto = true
    t.calls.filter(call => !call.answered && !late.includes(call)).forEach(call => call.answer())
    late.forEach(call => call.answer())
    expect((await second).status).toBe(204)
    expect(createHash('sha256').update(t.objects.get(r2Key)!).digest('hex')).toBe(createHash('sha256').update(data).digest('hex'))
    expect(t.completed.at(-1)).toEqual(t.completed.at(-1)!.map((_part, index) => index + 1))
    await tick()
    expect(countIsolateParts()).toBe(0)
  })

  it('waits for the other parts when one fails, and does not reset the object', async () => {
    const t = await setup()
    const data = randomBytes(mb27)
    const object = t.object()
    const client = t.viaWorker(object)
    await t.create(client, data.length)
    let done = false
    const response = t.patch(client, 0, data).then((answer) => {
      done = true
      return answer
    })
    await t.sentParts(3)
    t.calls[0].fail(internalError)
    await tick()
    t.calls[2].answer()
    await tick()
    expect(done).toBe(false)
    t.calls[1].answer()
    expect((await response).status).toBe(503)
    expect(t.onTheWay()).toBe(0)
    expect(t.resets).toEqual([])
    expect(countIsolateParts()).toBe(0)
  })

  it('leaves no retry of a part behind', async () => {
    const t = await setup()
    const data = randomBytes(mb27)
    const client = t.viaWorker(t.object(5))
    await t.create(client, data.length)
    fakeClock()
    let done = false
    const response = t.patch(client, 0, data).then((answer) => {
      done = true
      expect(vi.getTimerCount()).toBe(0)
      return answer
    })
    await t.sentParts(3)
    // R2 refuses every attempt of every part.
    for (let i = 0; i < 40 && !done; i++) {
      t.calls.filter(call => !call.answered).forEach(call => call.fail(internalError))
      await vi.advanceTimersByTimeAsync(200)
    }
    expect((await response).status).toBe(503)
    const attempts = t.calls.length
    expect(attempts).toBe(18)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.calls).toHaveLength(attempts)
    expect(t.resets).toEqual([])
  })

  it('resets itself when its caller is gone, and until then sends other requests to the new instance', async () => {
    const t = await setup()
    const data = randomBytes(mb27)
    const object = t.object()
    await t.create(object, data.length)
    fakeClock()
    // Not through the worker: nobody asks for the reset.
    const first = object.instance
    const response = t.patch(object, 0, data)
    await t.sentParts(3)
    t.calls[0].answer()
    await t.sentParts(4)
    // A HEAD that waits for the lock meanwhile must still get the right offset.
    const waiting = t.head(t.viaWorker(object))
    await advance(75)
    expect((await response).headers.get(X_UPLOAD_HANDLER_RESET)).toBe('1')
    expect(await waiting).toBe(BUFFER_SIZE)
    expect(object.instance).not.toBe(first)

    // Alone, the fallback timer does it.
    const u = await setup()
    const alone = u.start()
    await u.create(alone, data.length)
    const abort = vi.spyOn((alone as any).ctx, 'abort').mockImplementation(() => {})
    const last = u.patch(alone, 0, data)
    await u.sentParts(3)
    await macrotasks()
    await vi.advanceTimersByTimeAsync(70_500)
    await last
    expect(abort).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(abort).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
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
    // A part may have been sent into the slot part 1 freed: the answer waits for it.
    await tick()
    t.calls.filter(call => !call.answered).forEach(call => call.answer())
    expect((await response).status).toBe(status)
    expect(countIsolateParts()).toBe(0)
    expect(await t.head(handler)).toBe(offset)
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
    await t.sentParts(2)
    t.calls.forEach(call => call.fail(internalError))
    body.fail()
    await first
    // R2 may still write what it refused to confirm.
    const late = t.calls.map(({ partNumber, bytes }) => ({ partNumber, bytes: bytes.slice() }))

    const data = randomBytes(27 * MB)
    expect(await t.create(handler, data.length)).toBe(201)
    t.control.auto = true
    const second = t.patch(handler, 0, data)
    await vi.waitFor(() => expect(t.uploads[1]?.size).toBeGreaterThan(0))
    late.forEach(part => t.uploads[0].set(part.partNumber, part.bytes))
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
    ;(crypto as any).DigestStream = Sha256Stream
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
