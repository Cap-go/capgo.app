import type { Context, ExecutionContext } from 'hono'
import { cloudlogErr, serializeError } from './logging.ts'

type Cleanup = () => unknown

/**
 * Execution context for running request code inside a Durable Object, e.g.
 * `const res = await app.fetch(req, env, scope); ...; await scope.settle()`.
 *
 * A Worker request ends on its own: Cloudflare waits for `waitUntil` work and
 * then closes the request's sockets, including Hyperdrive clients. A Durable
 * Object has no such end, and anything left pending keeps it in memory and
 * billed. This scope stands in for that end: `backgroundTask()` hands work to
 * `waitUntil` as usual, `pg.ts` registers each Hyperdrive client with `onEnd`,
 * and `settle()` waits for the work, then closes what was opened.
 *
 * WARNING: `settle()` does not clear timers (`setTimeout`, `AbortSignal.timeout`).
 * Only a reset (`ctx.abort()`) does, which is why QueueMessage is reset after
 * every run. Read docs/durable-objects.md before changing this or its callers.
 */
export class DoRequestScope implements ExecutionContext {
  readonly props: Record<string, unknown> = {}
  #tasks: Promise<unknown>[] = []
  #cleanups: Cleanup[] = []

  waitUntil(promise: Promise<unknown>): void {
    // Handle the rejection now: a task can fail before settle() awaits it.
    this.#tasks.push(Promise.resolve(promise).catch(error => logFailure('DoRequestScope background task failed', error)))
  }

  passThroughOnException(): void {}

  /** Run `cleanup` in `settle()`, after every background task has finished. */
  onEnd(cleanup: Cleanup): void {
    this.#cleanups.push(cleanup)
  }

  /**
   * Wait for every background task, including tasks started while waiting,
   * then run the cleanups. Failures are logged, never thrown.
   */
  async settle(): Promise<void> {
    while (this.#tasks.length > 0) {
      const tasks = this.#tasks
      this.#tasks = []
      await Promise.all(tasks)
    }
    const cleanups = this.#cleanups
    this.#cleanups = []
    await Promise.all(cleanups.map(cleanup => Promise.resolve().then(cleanup).catch(error => logFailure('DoRequestScope cleanup failed', error))))
  }
}

function logFailure(message: string, error: unknown) {
  cloudlogErr({ message, error: serializeError(error) })
}

/** The scope when this request runs in a `DoRequestScope`, else `undefined` (normal Worker requests, Node). */
export function getDoRequestScope(c: Context): DoRequestScope | undefined {
  try {
    const executionCtx = c.executionCtx
    return executionCtx instanceof DoRequestScope ? executionCtx : undefined
  }
  catch {
    // Hono's getter throws when the request has no execution context.
    return undefined
  }
}
