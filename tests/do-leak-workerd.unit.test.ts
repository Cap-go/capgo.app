/**
 * Strict runaway / resource-leak tests for the queue and upload Durable Objects,
 * in real workerd (Miniflare). See docs/durable-objects.md.
 *
 * A Durable Object stays billed while anything in it is still pending. These
 * tests run the real QueueMessage, QueueConsumer and QueueDispatcher classes
 * (tests/fixtures/do-leak/worker.ts) and then ask each object what it still
 * holds once its call has returned: open sockets, live timers,
 * AbortSignal.timeout timers, subrequests waiting for an answer, and alarms.
 *
 * QueueMessage is checked right after /run, without the ctx.abort() reset its
 * caller does in production: the reset is a fallback, and a leak it hides is
 * still a leak (Cap-go/capgo.app#4541 left a Postgres socket open in every
 * queue object; only QueueConsumer, which is never reset, showed it on the bill).
 * The upload object is different: an R2 call that never answers can only be
 * ended by a reset, so its tests check the reset itself.
 *
 * The database is a fake Postgres server in this process (no Docker).
 */
import type { LeakReport } from './fixtures/do-leak/worker.ts'
import { createHash, randomBytes } from 'node:crypto'
import { Miniflare, Response as MiniflareResponse } from 'miniflare'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { COMPATIBILITY_DATE } from '../cloudflare_workers/shared/cloudflare-config.ts'
import { buildLeakWorker, SOCKETS_MODULE } from './fixtures/do-leak/build.ts'
import { FakePostgres, PG_TYPES } from './fixtures/do-leak/fake-postgres.ts'

const WORKER = 'do-leak'
const API_SECRET = 'do-leak-test-secret'
const SUPABASE_URL = 'https://db.do-leak.test'
const S3_HOST = 's3.do-leak.test'
const DISCORD_HOST = 'discord.do-leak.test'
const BODY_HOST = 'body.do-leak.test'
// A leaked handle stays for seconds to minutes; a released one is gone within a few event-loop turns.
const RELEASE_GRACE_MS = 500

interface DispatchCall {
  url: string
  release: () => void
}

let mf: Miniflare
let pg: FakePostgres
let claimRows: unknown[] = []
const claims: string[] = []
const dispatched: DispatchCall[] = []
const storageCalls: string[] = []
const alertCalls: string[] = []
let holdDispatches = false
let answerStorage = () => {}
const storageAnswers = new Promise<void>((resolve) => {
  answerStorage = resolve
})

async function call(path: string, init?: RequestInit): Promise<Response> {
  return await mf.dispatchFetch(`http://do-leak.test${path}`, init as never) as unknown as Response
}

async function report(object: string): Promise<LeakReport> {
  const response = await call(`/${object}/__leaks`)
  expect(response.status).toBe(200)
  return await response.json() as LeakReport
}

function formatLeaks(found: LeakReport): string {
  if (found.leaks.length === 0)
    return `${found.owner}: nothing left`
  return [
    `${found.owner} still holds ${found.leaks.length} thing(s) after its call returned:`,
    ...found.leaks.map(leak => `- ${leak.kind}: ${leak.detail}\n    ${leak.stack.split('\n').join('\n    ')}`),
  ].join('\n')
}

/** What `object` still holds once anything already being released is gone. */
async function settledReport(object: string): Promise<LeakReport> {
  const deadline = Date.now() + RELEASE_GRACE_MS
  let found = await report(object)
  while (found.leaks.length > 0 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 25))
    found = await report(object)
  }
  return found
}

interface NothingLeftOptions {
  /**
   * Postgres connections the object made. Checks every one went through the
   * socket ledger: a socket opened around it would otherwise pass while leaking.
   */
  databaseConnections?: number
  /** The dispatcher's own loop: exactly one alarm, at most 1 s ahead. Otherwise no alarm at all. */
  alarmArmed?: boolean
}

/** Nothing left in `object`: no handle, and no alarm unless `alarmArmed`. */
async function expectNothingLeft(object: string, options: NothingLeftOptions = {}) {
  const found = await settledReport(object)
  const { databaseConnections, alarmArmed = false } = options
  if (databaseConnections !== undefined) {
    expect(databaseConnections, 'the object never reached the database').toBeGreaterThan(0)
    expect(found.socketsOpened, 'a Postgres connection bypassed the socket ledger').toBe(databaseConnections)
  }
  expect(found.leaks, formatLeaks(found)).toEqual([])
  if (alarmArmed) {
    expect(found.alarm, `${found.owner}: its alarm loop is not armed`).not.toBeNull()
    expect(found.alarm! - found.now).toBeLessThanOrEqual(1_000)
  }
  else {
    expect(found.alarm, `${found.owner} still has an alarm set`).toBeNull()
  }
  return found
}

function runMessage(object: string, functionName: string): Promise<Response> {
  return call(`/queue-message/${object}/run`, {
    method: 'POST',
    body: JSON.stringify({ functionName, body: {}, headers: { apisecret: API_SECRET } }),
  })
}

function runConsumer(object: string, queueName: string): Promise<Response> {
  return call(`/queue-consumer/${object}/run`, { method: 'POST', body: JSON.stringify({ queueName }) })
}

let objectCounter = 0
function freshName(prefix: string): string {
  objectCounter++
  return `${prefix}-${objectCounter}-${Date.now()}`
}

beforeAll(async () => {
  pg = new FakePostgres()
  const databaseUrl = await pg.listen()
  const bundle = await buildLeakWorker()

  const durableObject = (exportName: string) => ({ type: 'durable-object' as const, worker: WORKER, exportName })
  mf = new Miniflare({
    workers: [{
      config: {
        name: WORKER,
        compatibilityDate: COMPATIBILITY_DATE,
        compatibilityFlags: ['nodejs_compat', 'nodejs_compat_populate_process_env', 'enable_request_signal'],
        manifest: {
          mainModule: 'worker.mjs',
          modules: {
            'worker.mjs': { type: 'esm', contents: bundle.main },
            [SOCKETS_MODULE]: { type: 'esm', contents: bundle.sockets },
          },
        },
        exports: {
          QueueMessage: { type: 'durable-object', storage: 'sqlite' },
          QueueConsumer: { type: 'durable-object', storage: 'sqlite' },
          QueueDispatcher: { type: 'durable-object', storage: 'sqlite' },
          QueueDispatcherUnbound: { type: 'durable-object', storage: 'sqlite' },
          AttachmentUploadHandler: { type: 'durable-object', storage: 'legacy-kv' },
          ConstructorLeakControl: { type: 'durable-object', storage: 'sqlite' },
        },
        env: {
          QUEUE_MESSAGE: durableObject('QueueMessage'),
          QUEUE_CONSUMER: durableObject('QueueConsumer'),
          QUEUE_DISPATCHER: durableObject('QueueDispatcher'),
          QUEUE_DISPATCHER_UNBOUND_DO: durableObject('QueueDispatcherUnbound'),
          ATTACHMENT_UPLOAD_HANDLER: durableObject('AttachmentUploadHandler'),
          // Not ATTACHMENT_BUCKET: the queue handlers must keep sizing files over S3.
          UPLOAD_BUCKET: { type: 'r2', name: 'do-leak' },
          CONSTRUCTOR_LEAK_CONTROL: durableObject('ConstructorLeakControl'),
          // pg.ts only reads connectionString; the Client then dials it with cloudflare:sockets.
          HYPERDRIVE_CAPGO_DIRECT_EU: { type: 'json', value: { connectionString: databaseUrl } },
          FAKE_PG_URL: { type: 'text', value: databaseUrl },
          API_SECRET: { type: 'text', value: API_SECRET },
          SUPABASE_URL: { type: 'text', value: SUPABASE_URL },
          QUEUE_DO_ROUTING: { type: 'text', value: 'on' },
          // on_manifest_create sizes delta files with S3 HEAD requests from inside QueueConsumer.
          S3_ENDPOINT: { type: 'text', value: S3_HOST },
          S3_SSL: { type: 'text', value: 'true' },
          S3_BUCKET: { type: 'text', value: 'capgo' },
          S3_REGION: { type: 'text', value: 'auto' },
          S3_ACCESS_KEY_ID: { type: 'text', value: 'do-leak-key' },
          S3_SECRET_ACCESS_KEY: { type: 'text', value: 'do-leak-secret' },
          // A queue failure past its retry budget alerts Discord from inside QueueConsumer.
          DISCORD_ALERT: { type: 'text', value: `https://${DISCORD_HOST}/webhook` },
          // The API worker's self binding: claims and self-routed wakeups.
          API_SELF: {
            type: 'fetcher',
            async handler(request) {
              const url = new URL(request.url)
              if (url.pathname === '/triggers/http_dispatch/claim') {
                claims.push(request.headers.get('apisecret') ?? '')
                const rows = claimRows
                claimRows = []
                return new MiniflareResponse(JSON.stringify({ rows }), { headers: { 'content-type': 'application/json' } })
              }
              return await answerDispatch(request.url)
            },
          },
        },
      },
      dev: {
        // Every plain fetch() leaving workerd (outbox HTTP wakeups) lands here.
        outboundService: {
          type: 'fetcher',
          async handler(request) {
            const url = new URL(request.url)
            if (url.hostname === S3_HOST || url.hostname.endsWith(`.${S3_HOST}`)) {
              storageCalls.push(`${request.method} ${url.pathname}`)
              if (url.pathname.includes('slow-headers'))
                await storageAnswers
              if (url.pathname.includes('slow-body'))
                return new MiniflareResponse(new ReadableStream({ start: controller => controller.enqueue(new TextEncoder().encode('<CopyObjectResult>')) }), { status: 200 })
              return new MiniflareResponse(request.method === 'HEAD' ? null : 'x', { status: 200, headers: { 'content-length': '123', 'last-modified': new Date(0).toUTCString() } })
            }
            if (url.hostname === BODY_HOST)
              return new MiniflareResponse('a body nobody reads', { status: 200 })
            if (url.hostname === DISCORD_HOST) {
              alertCalls.push(url.pathname)
              return new MiniflareResponse(null, { status: 204 })
            }
            return await answerDispatch(request.url)
          },
        },
      },
    }],
  })
  await mf.ready
}, 120_000)

async function answerDispatch(url: string) {
  let release = () => {}
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  dispatched.push({ url, release })
  if (!holdDispatches)
    release()
  await released
  return new MiniflareResponse(JSON.stringify({ status: 'ok' }), { status: 200, headers: { 'content-type': 'application/json' } })
}

afterAll(async () => {
  answerStorage()
  for (const call of dispatched)
    call.release()
  await mf?.dispose()
  await pg?.close()
})

beforeEach(() => {
  pg.reset()
  claimRows = []
  claims.length = 0
  storageCalls.length = 0
  alertCalls.length = 0
  holdDispatches = false
  for (const call of dispatched.splice(0))
    call.release()
})

describe('leak ledger controls (prove each leak kind is detected)', () => {
  it('reports a setTimeout left pending by a trigger', async () => {
    const object = freshName('control-timeout')
    expect((await runMessage(object, 'leak_control_timeout')).status).toBe(200)
    const found = await settledReport(`queue-message/${object}`)
    expect(found.leaks.map(leak => `${leak.kind} ${leak.detail}`)).toEqual(['timeout setTimeout(60000 ms)'])
  })

  it('reports an AbortSignal.timeout left pending by a trigger', async () => {
    const object = freshName('control-abort-signal')
    expect((await runMessage(object, 'leak_control_abort_signal')).status).toBe(200)
    const found = await settledReport(`queue-message/${object}`)
    expect(found.leaks.map(leak => `${leak.kind} ${leak.detail}`)).toEqual(['abort-signal-timeout AbortSignal.timeout(60000 ms)'])
  })

  it('reports a subrequest whose response body was never read', async () => {
    const object = freshName('control-unread-body')
    expect((await runMessage(object, 'leak_control_unread_body')).status).toBe(200)
    const found = await settledReport(`queue-message/${object}`)
    expect(found.leaks.map(leak => `${leak.kind} ${leak.detail}`)).toEqual(['subrequest fetch https://body.do-leak.test/unread'])
  })

  it('reports a timer left by an object\'s constructor', async () => {
    const object = freshName('control-constructor')
    expect((await call(`/constructor-leak/${object}/`)).status).toBe(200)
    const found = await settledReport(`constructor-leak/${object}`)
    expect(found.leaks.map(leak => `${leak.kind} ${leak.detail}`)).toEqual(['timeout setTimeout(60000 ms)'])
  })

  it('reports the socket drizzle\'s own workerd transport leaves open after end() (Cap-go/capgo.app#4541)', async () => {
    const object = freshName('control-drizzle-socket')
    expect((await runMessage(object, 'leak_control_drizzle_socket')).status).toBe(200)
    const found = await settledReport(`queue-message/${object}`)
    expect(found.leaks.map(leak => leak.kind)).toEqual(['socket'])
  })
})

describe('QueueMessage leaves nothing behind without its reset', () => {
  it('closes the Hyperdrive Postgres socket a trigger opened through pg.ts', async () => {
    const object = freshName('message-db')
    const connectionsBefore = pg.connections
    const response = await runMessage(object, 'leak_db_query')
    expect(response.status, await response.clone().text()).toBe(200)
    await expectNothingLeft(`queue-message/${object}`, { databaseConnections: pg.connections - connectionsBefore })
  })

  it('waits for background work and clears its own timeout timer', async () => {
    const object = freshName('message-background')
    expect((await runMessage(object, 'leak_background')).status).toBe(200)
    await expectNothingLeft(`queue-message/${object}`)
  })

  it('cancels trash copies that storage does not finish', async () => {
    const object = freshName('message-slow-copies')
    const response = await runMessage(object, 'leak_slow_copies')
    expect(response.status).toBe(200)
    // Not one is 'stuck': workerd ends an aborted request at once.
    expect(await response.json()).toEqual({ outcomes: Array.from({ length: 12 }).fill('timeout') })
    expect(storageCalls).toHaveLength(12)
    await expectNothingLeft(`queue-message/${object}`)
  })
})

describe('QueueConsumer (never reset) leaves nothing behind', () => {
  it('after an empty batch', async () => {
    const object = freshName('consumer-empty')
    const connectionsBefore = pg.connections
    const response = await runConsumer(object, 'leak_queue_empty')
    expect(response.status, await response.clone().text()).toBe(200)
    expect(await response.json()).toMatchObject({ readSucceeded: true, processedCount: 0 })
    await expectNothingLeft(`queue-consumer/${object}`, { databaseConnections: pg.connections - connectionsBefore })
  })

  it('after a batch that runs a message on its own QueueMessage', async () => {
    const object = freshName('consumer-one')
    const connectionsBefore = pg.connections
    pg.queuePgmqRows([{ msg_id: 1, read_ct: 1, message: { function_name: 'leak_background', function_type: 'cloudflare', payload: {} } }])
    const response = await runConsumer(object, 'leak_queue_one')
    expect(response.status, await response.clone().text()).toBe(200)
    expect(await response.json()).toMatchObject({ readSucceeded: true, processedCount: 1, successCount: 1 })
    await expectNothingLeft(`queue-consumer/${object}`, { databaseConnections: pg.connections - connectionsBefore })
  })
})

describe('QueueConsumer handlers that run inside it (no QueueMessage, never reset)', () => {
  it('on_manifest_create: sizes a delta file with S3 and leaves nothing behind', async () => {
    const object = freshName('consumer-manifest')
    const connectionsBefore = pg.connections
    pg.respond(/FROM public\.delta_files AS delta_file/, [
      { name: 'id', oid: PG_TYPES.int8 },
      { name: 'file_size', oid: PG_TYPES.int8 },
      { name: 's3_path', oid: PG_TYPES.text },
    ], [['1', '0', 'orgs/leak/apps/com.leak.app/delta/abc_file.br']])
    pg.queuePgmqRows([{
      msg_id: 1,
      read_ct: 1,
      message: { function_name: 'on_manifest_create', function_type: 'cloudflare', payload: { type: 'INSERT', table: 'delta_files', record: { id: 1 } } },
    }])
    const response = await runConsumer(object, 'on_manifest_create')
    expect(response.status, await response.clone().text()).toBe(200)
    expect(await response.json()).toMatchObject({ readSucceeded: true, processedCount: 1, successCount: 1 })
    expect(storageCalls.length, 'the size lookup must reach storage').toBeGreaterThan(0)
    await expectNothingLeft(`queue-consumer/${object}`, { databaseConnections: pg.connections - connectionsBefore })
  })

  it('a message that fails past its retry budget: archives it, alerts, and leaves nothing behind', async () => {
    const object = freshName('consumer-alert')
    const connectionsBefore = pg.connections
    pg.queuePgmqRows([{ msg_id: 1, read_ct: 5, message: { function_name: 'leak_fail', function_type: 'cloudflare', payload: {} } }])
    const response = await runConsumer(object, 'leak_queue_fail')
    expect(response.status, await response.clone().text()).toBe(200)
    expect(await response.json()).toMatchObject({ readSucceeded: true, processedCount: 1, failedCount: 1, actionableFailureCount: 1 })
    expect(alertCalls).toEqual(['/webhook'])
    await expectNothingLeft(`queue-consumer/${object}`, { databaseConnections: pg.connections - connectionsBefore })
  })
})

describe('QueueDispatcher: one alarm, nothing else left between ticks', () => {
  it('arms exactly one alarm when woken', async () => {
    const object = freshName('dispatcher-wake')
    expect((await call(`/queue-dispatcher/${object}/`)).status).toBe(200)
    expect((await call(`/queue-dispatcher/${object}/`)).status).toBe(200)
    await expectNothingLeft(`queue-dispatcher/${object}`, { alarmArmed: true })
  })

  it('leaves no timer, socket or request behind after a tick and its sends finish', async () => {
    const object = freshName('dispatcher-tick')
    claimRows = [
      { id: '1', target: 'some_http_target', url: `${SUPABASE_URL}/functions/v1/triggers/some_http_target`, body: {}, timeout_ms: 8_000, calls: 1 },
      { id: '2', target: 'plugin_state_sync', url: `${SUPABASE_URL}/functions/v1/triggers/plugin_state_sync`, body: {}, timeout_ms: 8_000, calls: 1 },
      { id: '3', target: 'leak_queue_dispatch', url: `${SUPABASE_URL}/functions/v1/triggers/queue_consumer/sync`, body: { queue_name: 'leak_queue_dispatch' }, timeout_ms: 8_000, calls: 1 },
    ]
    expect((await call(`/queue-dispatcher/${object}/__alarm`, { method: 'POST' })).status).toBe(200)
    expect(claims).toEqual([API_SECRET])
    // Sends are fire-and-forget: wait until the two HTTP wakeups arrived.
    await expect.poll(() => dispatched.length, { timeout: 5_000 }).toBe(2)
    await expectNothingLeft(`queue-dispatcher/${object}`, { alarmArmed: true })
  })

  it('never has more than six requests in flight, however many ticks claim work', async () => {
    const object = freshName('dispatcher-bounded')
    holdDispatches = true
    for (let tick = 0; tick < 5; tick++) {
      claimRows = [{ id: String(tick), target: `slow_target_${tick % 2}`, url: `${SUPABASE_URL}/functions/v1/triggers/slow_target_${tick % 2}`, body: {}, timeout_ms: 8_000, calls: 10 }]
      expect((await call(`/queue-dispatcher/${object}/__alarm`, { method: 'POST' })).status).toBe(200)
    }
    await expect.poll(() => dispatched.length, { timeout: 5_000 }).toBe(6)
    const found = await report(`queue-dispatcher/${object}`)
    expect(found.leaks.filter(leak => leak.kind === 'subrequest')).toHaveLength(6)
    holdDispatches = false
    // Releasing them lets the queued sends through; the queue drains to nothing.
    await expect.poll(async () => {
      for (const pending of dispatched)
        pending.release()
      return (await report(`queue-dispatcher/${object}`)).leaks.filter(leak => leak.kind === 'subrequest').length
    }, { timeout: 10_000 }).toBe(0)
  })

  it('stops for good once its binding is removed (the emergency stop)', async () => {
    const object = freshName('dispatcher-unbound')
    expect((await call(`/queue-dispatcher-unbound/${object}/__arm`, { method: 'POST' })).status).toBe(200)
    expect((await report(`queue-dispatcher-unbound/${object}`)).alarm).not.toBeNull()
    expect((await call(`/queue-dispatcher-unbound/${object}/__alarm`, { method: 'POST' })).status).toBe(200)
    expect(claims).toEqual([])
    await expectNothingLeft(`queue-dispatcher-unbound/${object}`)
  })
})

describe('AttachmentUploadHandler: a part R2 does not answer keeps nothing alive', () => {
  const PART = 5 * 1024 * 1024
  const data = randomBytes(6 * PART - 1024)
  const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
  const headers = { 'Tus-Resumable': '1.0.0' }
  const key = (object: string) => `orgs/leak/apps/com.leak.test/${object}.zip`
  const uploadPath = (object: string, route: string) => `/${route}/${object}/files/upload/attachments/${key(object)}`
  const planR2 = (object: string, parts: string) => call(`/upload/${object}/__r2${parts && `?parts=${parts}`}`, { method: 'POST' })
  const patch = (object: string, route: string, offset: number) => call(uploadPath(object, route), {
    method: 'PATCH',
    headers: { ...headers, 'Content-Type': 'application/offset+octet-stream', 'Upload-Offset': String(offset) },
    body: data.subarray(offset),
  })

  async function start(parts: string): Promise<{ object: string, instance: string }> {
    const object = freshName('upload')
    const created = await call(`/upload/${object}/files/upload/attachments`, {
      method: 'POST',
      headers: { ...headers, 'Upload-Length': String(data.length), 'Upload-Metadata': `filename ${btoa(key(object))}` },
    })
    expect(created.status, await created.text()).toBe(201)
    await planR2(object, parts)
    return { object, instance: (await report(`upload/${object}`)).instance }
  }

  /** Resumes like tus-js-client, and compares the stored file. */
  async function resume(object: string, offset: number) {
    await planR2(object, '')
    const head = await call(uploadPath(object, 'upload'), { method: 'HEAD', headers })
    expect(head.headers.get('Upload-Offset')).toBe(String(offset))
    expect((await patch(object, 'upload', offset)).status).toBe(204)
    const stored = await (await mf.getR2Bucket('UPLOAD_BUCKET')).get(key(object))
    expect(sha256(new Uint8Array(await stored!.arrayBuffer()))).toBe(sha256(data))
    const found = await settledReport(`upload/${object}`)
    expect(found.leaks, formatLeaks(found)).toEqual([])
  }

  it.each([
    ['one part fails while two are stuck', '1:fail,2:stuck,3:stuck', 0],
    ['one part is stuck while the others finish', '2:stuck', PART],
    ['all parts are stuck', '1:stuck,2:stuck,3:stuck', 0],
    ['the last part is stuck', '6:stuck', 5 * PART],
  ])('%s: the files worker resets the object before the client gets its answer', async (_, parts, offset) => {
    const { object, instance } = await start(parts)
    const response = await patch(object, 'upload', 0)
    expect(response.status, await response.text()).toBe(503)
    expect(response.headers.get('Retry-After')).toBe('1')
    expect(response.headers.get('X-Capgo-DO-Reset')).toBeNull()
    const found = await report(`upload/${object}`)
    expect(found.instance).not.toBe(instance)
    expect(found.leaks, formatLeaks(found)).toEqual([])
    await resume(object, offset)
  })

  it('resets itself when the files worker is gone', async () => {
    const { object, instance } = await start('2:stuck')
    expect((await patch(object, 'upload-direct', 0)).status).toBe(503)
    // The ledger sees the stuck call until then.
    const before = await report(`upload/${object}`)
    expect(before.instance).toBe(instance)
    expect(before.leaks.map(leak => leak.detail)).toContain('R2 uploadPart 2')
    // Asking the object keeps it no longer alive than its own timer allows.
    const after = await settledReport(`upload/${object}`)
    expect(after.instance).not.toBe(instance)
    expect(after.leaks, formatLeaks(after)).toEqual([])
    await resume(object, PART)
  })

  it('waits for the retries of a part, and keeps the object when nothing is left', async () => {
    const { object, instance } = await start('1:fail,2:fail,3:fail')
    expect((await patch(object, 'upload', 0)).status).toBe(503)
    const found = await report(`upload/${object}`)
    expect(found.instance).toBe(instance)
    expect(found.leaks, formatLeaks(found)).toEqual([])
    await resume(object, 0)
  })
})
