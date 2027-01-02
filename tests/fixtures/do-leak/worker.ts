// Test worker for tests/do-leak-workerd.unit.test.ts, bundled with esbuild and
// run in real workerd (Miniflare).
//
// It exports the real QueueMessage, QueueConsumer, QueueDispatcher and
// AttachmentUploadHandler classes, each wrapped only to (1) attribute what its calls open to the object and
// (2) answer GET /__leaks with what the object still holds. The queue code runs
// unchanged, against a fake Postgres server for the database. The upload code
// runs unchanged against Miniflare's R2, where a test can make parts fail or hang.
import type { DurableObjectNamespace, DurableObjectState, R2Bucket, R2MultipartUpload } from '@cloudflare/workers-types'
import type { Context } from 'hono'
import type { LeakEntry } from './ledger.ts'
// First import: wraps timers, AbortSignal.timeout and fetch before any other module runs.
import { forget, leaksOf, openedCount, runAs, speedUpTimers, trackSubrequest } from './ledger.ts'
import { connect as drizzleConnect } from 'drizzle-orm/postgres/client'
import { createQueueMessage, QueueConsumer as RealQueueConsumer } from '../../../cloudflare_workers/api/queue_do.ts'
import { QueueDispatcher as RealQueueDispatcher } from '../../../cloudflare_workers/api/queue_dispatcher.ts'
import { filesTestUtils } from '../../../backend/functions/_backend/files/files.ts'
import { AttachmentUploadHandler as RealUploadHandler } from '../../../backend/functions/_backend/files/uploadHandler.ts'
import { createAllCatch, createHono } from '../../../backend/functions/_backend/utils/hono.ts'
import { closeClient, getPgClient } from '../../../backend/functions/_backend/utils/pg.ts'
import { s3 } from '../../../backend/functions/_backend/utils/s3.ts'
import { backgroundTask } from '../../../backend/functions/_backend/utils/utils.ts'

type Env = Record<string, unknown> & { FAKE_PG_URL: string }

export interface LeakReport {
  owner: string
  /** Changes when the object was reset. */
  instance: string
  leaks: LeakEntry[]
  /** Sockets this object ever opened through the tracking shim. */
  socketsOpened: number
  alarm: number | null
  now: number
}

function hasFetch(value: unknown): value is { fetch: (...args: unknown[]) => Promise<unknown> } {
  return typeof value === 'object' && value !== null && typeof (value as { fetch?: unknown }).fetch === 'function'
}

function isNamespace(value: unknown): value is DurableObjectNamespace {
  return typeof value === 'object' && value !== null
    && typeof (value as { idFromName?: unknown }).idFromName === 'function'
    && typeof (value as { get?: unknown }).get === 'function'
}

/** Count every call through a service binding or a Durable Object stub as a subrequest until it answers. */
function trackFetcher<T extends object>(target: T, label: string): T {
  return new Proxy(target, {
    get(object, property) {
      const value = Reflect.get(object, property) as unknown
      if (property === 'fetch' && typeof value === 'function')
        return (...args: unknown[]) => trackSubrequest(`${label} ${String(args[0])}`, () => (value as (...a: unknown[]) => Promise<unknown>).apply(object, args))
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(object) : value
    },
  })
}

function trackNamespace(namespace: DurableObjectNamespace, binding: string): DurableObjectNamespace {
  return new Proxy(namespace, {
    get(object, property) {
      const value = Reflect.get(object, property) as unknown
      if (property === 'get' && typeof value === 'function')
        return (...args: unknown[]) => trackFetcher((value as (...a: unknown[]) => object).apply(object, args), `${binding} stub.fetch`)
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(object) : value
    },
  })
}

function trackEnv(env: Env, omit: readonly string[] = []): Env {
  const tracked: Env = { FAKE_PG_URL: env.FAKE_PG_URL }
  for (const [name, value] of Object.entries(env)) {
    if (omit.includes(name))
      continue
    if (isNamespace(value))
      tracked[name] = trackNamespace(value, name)
    else if (hasFetch(value))
      tracked[name] = trackFetcher(value, `${name}.fetch`)
    else
      tracked[name] = value
  }
  return tracked
}

/** What R2 does with a part number: '1:stuck,2:fail'. By object, set with POST /__r2?parts=. */
const r2Plans = new Map<string, Map<number, string>>()

function controlledBucket(bucket: R2Bucket, owner: string): R2Bucket {
  const controlled = (upload: R2MultipartUpload) => ({
    uploadId: upload.uploadId,
    abort: () => upload.abort(),
    complete: (...args: Parameters<R2MultipartUpload['complete']>) => upload.complete(...args),
    uploadPart: (partNumber: number, value: ArrayBuffer) => trackSubrequest(`R2 uploadPart ${partNumber}`, async () => {
      const plan = r2Plans.get(owner)?.get(partNumber)
      if (plan === 'stuck')
        return await new Promise<never>(() => {})
      if (plan === 'fail')
        throw new Error('uploadPart: We encountered an internal error. Please try again. (10001)')
      return await upload.uploadPart(partNumber, value)
    }),
  }) as unknown as R2MultipartUpload
  return {
    head: bucket.head.bind(bucket),
    get: bucket.get.bind(bucket),
    put: bucket.put.bind(bucket),
    delete: bucket.delete.bind(bucket),
    createMultipartUpload: async (...args: Parameters<R2Bucket['createMultipartUpload']>) => controlled(await bucket.createMultipartUpload(...args)),
    resumeMultipartUpload: (...args: Parameters<R2Bucket['resumeMultipartUpload']>) => controlled(bucket.resumeMultipartUpload(...args)),
  } as unknown as R2Bucket
}

interface DurableObjectLike {
  fetch(request: Request): Promise<Response>
  alarm?(): Promise<void>
}

type DurableObjectClass = new (ctx: DurableObjectState, env: Env) => DurableObjectLike

/**
 * Wraps an instance of the real class (built, like every call, as its object's
 * owner, so whatever its constructor opens counts too), plus GET /__leaks.
 * Alarms the runtime fires are ignored, so a test drives each dispatcher tick
 * with POST /__alarm instead of racing a 1 s loop; the real alarm() still
 * runs, and still arms the next one.
 */
function instrumented(Base: DurableObjectClass, className: string, options: { omitEnv?: readonly string[], timerSpeed?: number, bucket?: string } = {}) {
  return class implements DurableObjectLike {
    readonly owner: string
    readonly instance = crypto.randomUUID()
    readonly state: DurableObjectState
    readonly inner: DurableObjectLike

    constructor(ctx: DurableObjectState, env: Env) {
      this.state = ctx
      this.owner = `${className}:${ctx.id.toString()}`
      forget(this.owner)
      speedUpTimers(this.owner, options.timerSpeed ?? 1)
      const tracked = trackEnv(env, options.omitEnv)
      if (options.bucket)
        tracked.ATTACHMENT_BUCKET = controlledBucket(env[options.bucket] as R2Bucket, this.owner)
      this.inner = runAs(this.owner, () => new Base(ctx, tracked))
    }

    async fetch(request: Request): Promise<Response> {
      const { pathname, searchParams } = new URL(request.url)
      if (pathname === '/__leaks') {
        const report: LeakReport = { owner: this.owner, instance: this.instance, leaks: leaksOf(this.owner), socketsOpened: openedCount(this.owner, 'socket'), alarm: await this.state.storage.getAlarm(), now: Date.now() }
        return Response.json(report)
      }
      if (pathname === '/__alarm') {
        await runAs(this.owner, () => this.inner.alarm?.())
        return Response.json({ status: 'ok' })
      }
      if (pathname === '/__r2') {
        const parts = searchParams.get('parts')?.split(',').map(part => part.split(':')) ?? []
        r2Plans.set(this.owner, new Map(parts.map(([part, plan]) => [Number(part), plan ?? ''])))
        return Response.json({ status: 'ok' })
      }
      if (pathname === '/__arm') {
        await this.state.storage.setAlarm(Date.now() + 60_000)
        return Response.json({ status: 'ok' })
      }
      return runAs(this.owner, () => this.inner.fetch(request))
    }

    async alarm(): Promise<void> {}
  }
}

// Control: an object whose constructor leaves a timer behind.
class LeakyConstructor implements DurableObjectLike {
  constructor(_ctx: DurableObjectState, _env: Env) {
    setTimeout(() => {}, 60_000)
  }

  async fetch(): Promise<Response> {
    return Response.json({ status: 'ok' })
  }
}

// Stands in for the API worker's /triggers routes that a QueueMessage runs.
const triggers = createHono('do_leak_triggers', 'test')

// Real DB path: pg.ts opens a Hyperdrive Client and registers it with the
// object's DoRequestScope, exactly like a queue trigger does.
triggers.post('/triggers/leak_db_query', async (c) => {
  const pg = await getPgClient(c as unknown as Context)
  try {
    await pg.query('SELECT 1')
  }
  finally {
    await closeClient(c as unknown as Context, pg)
  }
  return c.json({ status: 'ok' })
})

triggers.post('/triggers/leak_background', async (c) => {
  await backgroundTask(c as unknown as Context, new Promise<void>(resolve => setTimeout(resolve, 10)))
  return c.json({ status: 'ok' })
})

// Storage never answers these copies, or never finishes its answer.
triggers.post('/triggers/leak_slow_copies', async (c) => {
  const names = Array.from({ length: 12 }, (_, index) => index % 2 === 0 ? 'slow-headers' : 'slow-body')
  return c.json({ outcomes: await Promise.all(names.map((name, index) => s3.copyObjectToTrash(c as unknown as Context, `orgs/leak/apps/com.leak.app/delta/${name}-${index}.js`, 200, crypto.randomUUID()))) })
})

triggers.post('/triggers/leak_fail', c => c.json({ error: 'leak_fail', message: 'expected failure' }, 500))

// Controls: each leaves one thing behind on purpose, so the test can prove the
// ledger sees that kind of leak at all.
triggers.post('/triggers/leak_control_timeout', (c) => {
  setTimeout(() => {}, 60_000)
  return c.json({ status: 'ok' })
})

triggers.post('/triggers/leak_control_abort_signal', (c) => {
  AbortSignal.timeout(60_000)
  return c.json({ status: 'ok' })
})

// A response whose body is never read keeps its connection, and the object, waiting.
triggers.post('/triggers/leak_control_unread_body', async (c) => {
  await fetch('https://body.do-leak.test/unread')
  return c.json({ status: 'ok' })
})

// drizzle's own workerd transport, as prod ran it before Cap-go/capgo.app#4676:
// end() never calls Socket.close().
triggers.post('/triggers/leak_control_drizzle_socket', async (c) => {
  const url = new URL((c.env as unknown as Env).FAKE_PG_URL)
  const connection = await drizzleConnect({ host: url.hostname, port: Number(url.port), user: 'leak', database: 'leak', reconnect: false })
  await connection.end()
  return c.json({ status: 'ok' })
})

createAllCatch(triggers, 'do_leak_triggers')

export const QueueMessage = instrumented(createQueueMessage(triggers as never) as unknown as DurableObjectClass, 'QueueMessage')
export const QueueConsumer = instrumented(RealQueueConsumer as unknown as DurableObjectClass, 'QueueConsumer')
export const QueueDispatcher = instrumented(RealQueueDispatcher as unknown as DurableObjectClass, 'QueueDispatcher')
// The same dispatcher in an environment whose QUEUE_DISPATCHER binding was removed (the emergency stop).
export const QueueDispatcherUnbound = instrumented(RealQueueDispatcher as unknown as DurableObjectClass, 'QueueDispatcherUnbound', { omitEnv: ['QUEUE_DISPATCHER'] })
// Its waits are 60 s, 10 s and 2 s in production.
export const AttachmentUploadHandler = instrumented(RealUploadHandler as unknown as DurableObjectClass, 'AttachmentUploadHandler', { timerSpeed: 40, bucket: 'UPLOAD_BUCKET' })
export const ConstructorLeakControl = instrumented(LeakyConstructor, 'ConstructorLeakControl')

const NAMESPACES: Record<string, string> = {
  'queue-message': 'QUEUE_MESSAGE',
  'queue-consumer': 'QUEUE_CONSUMER',
  'queue-dispatcher': 'QUEUE_DISPATCHER',
  'queue-dispatcher-unbound': 'QUEUE_DISPATCHER_UNBOUND_DO',
  'upload': 'ATTACHMENT_UPLOAD_HANDLER',
  // Straight to the object, like a files worker that is gone once it has its answer.
  'upload-direct': 'ATTACHMENT_UPLOAD_HANDLER',
  'constructor-leak': 'CONSTRUCTOR_LEAK_CONTROL',
}

export default {
  // /<namespace>/<object name>/<path> goes to that object as https://do.internal/<path>.
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const [, kind, name, ...rest] = url.pathname.split('/')
    const binding = NAMESPACES[kind ?? '']
    const namespace = binding ? env[binding] : undefined
    if (!name || !isNamespace(namespace))
      return Response.json({ error: 'not_found' }, { status: 404 })
    const id = namespace.idFromName(decodeURIComponent(name))
    const stub = namespace.get(id)
    const body = request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.arrayBuffer()
    const init = { method: request.method, headers: request.headers, body }
    const target = `https://do.internal/${rest.join('/')}${url.search}`
    if (kind === 'upload' && !rest[0]?.startsWith('__')) {
      const context = { get: () => undefined } as unknown as Parameters<typeof filesTestUtils.fetchUploadHandlerWithRetry>[0]
      const handler = { fetch: (input: Request) => namespace.get(id).fetch(input as never) }
      return await filesTestUtils.fetchUploadHandlerWithRetry(context, handler as never, new Request(target, init))
    }
    return stub.fetch(target, init) as unknown as Promise<Response>
  },
}
