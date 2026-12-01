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
 */
export class DoRequestScope implements ExecutionContext {
  readonly props: Record<string, unknown> = {}
  #tasks: Promise<unknown>[] = []
  #cleanups: Cleanup[] = []

  waitUntil(promise: Promise<unknown>): void {
    this.#tasks.push(promise)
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
      const results = await Promise.allSettled(tasks)
      logFailures(results, 'DoRequestScope background task failed')
    }
    const cleanups = this.#cleanups
    this.#cleanups = []
    const results = await Promise.allSettled(cleanups.map(cleanup => Promise.resolve().then(cleanup)))
    logFailures(results, 'DoRequestScope cleanup failed')
  }
}

function logFailures(results: PromiseSettledResult<unknown>[], message: string) {
  for (const result of results) {
    if (result.status === 'rejected')
      cloudlogErr({ message, error: serializeError(result.reason) })
  }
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
