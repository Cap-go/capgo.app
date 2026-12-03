const PENDING_FINISH_STORAGE = 'terminal_pending_finish'
export const PENDING_FINISH_RETRY_MS = 30_000
/** Quick attempts (the teardown plus its 30 s alarm retries) before retries slow down. */
export const PENDING_FINISH_FAST_ATTEMPTS = 5
/** After the quick attempts, a finish is retried hourly so an outage cannot leave the row unbilled. */
export const PENDING_FINISH_SLOW_RETRY_MS = 60 * 60_000
/** Total attempts before retries stop: the quick ones plus 7 days of hourly retries. */
export const PENDING_FINISH_MAX_ATTEMPTS = PENDING_FINISH_FAST_ATTEMPTS + 7 * 24

/** A DB finish that failed and must be retried with the original teardown time. */
export interface PendingFinish {
  reason: string
  endedAtMs: number
}

/** Stored retry state: failed attempts so far and whether retries stopped at the cap. */
export interface PendingFinishState extends PendingFinish {
  attempts: number
  exhausted: boolean
}

export interface TeardownStorage {
  get: <T>(key: string) => Promise<T | undefined>
  put: <T>(key: string, value: T) => Promise<void>
  delete: (key: string) => Promise<boolean>
  setAlarm: (scheduledTimeMs: number) => Promise<void>
}

export type FinalizeSession = (
  sessionKey: string,
  reason: string,
  endedAtMs: number,
) => Promise<{ finalized: boolean }>

function parsePendingFinish(raw: unknown): PendingFinishState | null {
  if (typeof raw !== 'string' || raw.length === 0)
    return null
  try {
    const parsed = JSON.parse(raw) as Partial<PendingFinishState>
    if (typeof parsed.reason === 'string' && typeof parsed.endedAtMs === 'number' && Number.isFinite(parsed.endedAtMs)) {
      // A record without a count comes from at least one failed attempt.
      const attempts = typeof parsed.attempts === 'number' && Number.isInteger(parsed.attempts) && parsed.attempts > 0 ? parsed.attempts : 1
      return { reason: parsed.reason, endedAtMs: parsed.endedAtMs, attempts, exhausted: parsed.exhausted === true }
    }
  }
  catch {
    // not JSON
  }
  return null
}

const PENDING_DESTROY_STORAGE = 'terminal_pending_destroy'

/** True when a container destroy failed at teardown and the retry alarm must try again. */
export async function readPendingDestroy(storage: Pick<TeardownStorage, 'get'>): Promise<boolean> {
  return (await storage.get<string>(PENDING_DESTROY_STORAGE)) === '1'
}

/** Drops the pending destroy marker once the container is gone. */
export async function clearPendingDestroy(storage: Pick<TeardownStorage, 'delete'>): Promise<void> {
  await storage.delete(PENDING_DESTROY_STORAGE)
}

/**
 * Destroys the container. On failure it stores a pending destroy marker and schedules a
 * retry alarm, so the session state is kept until the sandbox is really gone instead of
 * leaving a running container outside active-session accounting. Returns true when no
 * container is left running.
 */
export async function destroyContainerOrScheduleRetry(input: {
  storage: TeardownStorage
  container: { running: boolean, destroy: () => Promise<void> } | undefined
  nowMs: () => number
  onError?: (error: unknown) => void
}): Promise<boolean> {
  const { storage, container, nowMs } = input
  try {
    if (container?.running)
      await container.destroy()
    return true
  }
  catch (error) {
    input.onError?.(error)
    await storage.put(PENDING_DESTROY_STORAGE, '1')
    await storage.setAlarm(nowMs() + PENDING_FINISH_RETRY_MS)
    return false
  }
}

/** Full stored retry state, including a finish whose retries stopped at the cap. */
export async function readPendingFinishState(storage: Pick<TeardownStorage, 'get'>): Promise<PendingFinishState | null> {
  return parsePendingFinish(await storage.get<string>(PENDING_FINISH_STORAGE))
}

/** A finish that still has retries left; null when none is pending or retries are exhausted. */
export async function readPendingFinish(storage: Pick<TeardownStorage, 'get'>): Promise<PendingFinish | null> {
  const state = await readPendingFinishState(storage)
  if (!state || state.exhausted)
    return null
  return { reason: state.reason, endedAtMs: state.endedAtMs }
}

/**
 * Finishes the DB session with the original teardown time. On failure it stores
 * `{ reason, endedAtMs, attempts }` and schedules a retry alarm, so every retry bills up to
 * the original teardown instead of the retry time. Retries run every 30 s for the first
 * `PENDING_FINISH_FAST_ATTEMPTS` attempts, then hourly, so a longer database outage still ends
 * with the row billed at its original teardown time. After `PENDING_FINISH_MAX_ATTEMPTS`
 * (7 days) it stops, keeps the record with `exhausted: true` and calls `onExhausted`.
 * Returns true when the DB row is final.
 */
export async function finalizeOrScheduleRetry(input: {
  storage: TeardownStorage
  sessionKey: string
  reason: string
  endedAtMs: number
  finalize: FinalizeSession
  nowMs: () => number
  onError?: (error: unknown) => void
  onExhausted?: (state: PendingFinishState) => void
}): Promise<boolean> {
  const { storage, sessionKey, reason, endedAtMs, finalize, nowMs } = input
  let finalized = false
  try {
    finalized = (await finalize(sessionKey, reason, endedAtMs)).finalized
  }
  catch (error) {
    input.onError?.(error)
    finalized = false
  }
  if (finalized) {
    // Drop a stale record so a later alarm only retries what is still pending (the destroy).
    await storage.delete(PENDING_FINISH_STORAGE)
  }
  else {
    const previous = await readPendingFinishState(storage)
    const attempts = (previous?.attempts ?? 0) + 1
    const exhausted = attempts >= PENDING_FINISH_MAX_ATTEMPTS
    const state: PendingFinishState = { reason, endedAtMs, attempts, exhausted }
    await storage.put(PENDING_FINISH_STORAGE, JSON.stringify(state))
    if (exhausted)
      input.onExhausted?.(state)
    else
      await storage.setAlarm(nowMs() + (attempts < PENDING_FINISH_FAST_ATTEMPTS ? PENDING_FINISH_RETRY_MS : PENDING_FINISH_SLOW_RETRY_MS))
  }
  return finalized
}

/**
 * DB `started_at` from the reservation is the source of truth for the session
 * clock (the DB frees the slot at started_at + max_duration). Falls back to the
 * DO's stored start, then to now.
 */
export function resolveSessionStartedAtMs(
  reservationStartedAtMs: unknown,
  storedStartedAtMs: number | undefined,
  nowMs: number,
): number {
  if (typeof reservationStartedAtMs === 'number' && Number.isFinite(reservationStartedAtMs) && reservationStartedAtMs > 0)
    return reservationStartedAtMs
  if (storedStartedAtMs && storedStartedAtMs > 0)
    return storedStartedAtMs
  return nowMs
}
