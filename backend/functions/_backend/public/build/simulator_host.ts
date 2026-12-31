import type { Context } from 'hono'
import type { PgQueryClient } from '../../utils/pg.ts'
import { quickError } from '../../utils/hono.ts'
import { cloudlogErr } from '../../utils/logging.ts'
import { beginWriteTransaction, checkoutPgClient, closeClient, getPgClient, releasePgClient } from '../../utils/pg.ts'
import { getEnv, trimTrailingSlashes } from '../../utils/utils.ts'
import { listActiveOrgSimulatorSessions, recordSimulatorDeviceStop } from '../queries.generated.ts'

// A simulator stops on its own after SIMULATOR_IDLE_MINUTES without input (taps, typing,
// installs, agent commands), and after SIMULATOR_MAX_MINUTES in any case.
export const SIMULATOR_MAX_MINUTES = 40
// The free session of a trial build is shorter.
export const SIMULATOR_TRIAL_MAX_MINUTES = 15
export const SIMULATOR_IDLE_MINUTES = 5

export interface EmulatorSessionData {
  id: string
  url: string
  status?: string
  remoteConfig?: unknown
  finishedAt?: string | null
}

const DEFAULT_SIMULATOR_ORIGIN = 'https://ios-emulator.capgo.app'
export const SIMULATOR_HOST_TIMEOUT_MS = 30_000
// Checking for stopped devices runs before a build or simulator takes a slot: keep it short.
const DEVICE_CHECK_TIMEOUT_MS = 5_000

export class SimulatorHostError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'SimulatorHostError'
  }
}

export function simulatorConfig(c: Context) {
  const accessKey = getEnv(c, 'SIMULATOR_ACCESS_KEY')
  if (!accessKey)
    throw quickError(503, 'simulator_not_configured', 'Simulator is not configured.', {}, undefined, { alert: false })
  const origin = trimTrailingSlashes(getEnv(c, 'SIMULATOR_ORIGIN') || DEFAULT_SIMULATOR_ORIGIN)
  return { accessKey, origin }
}

export async function postEmulator(origin: string, accessKey: string, path: string, method: string, body?: unknown, timeoutMs = SIMULATOR_HOST_TIMEOUT_MS): Promise<{ status: number, data?: EmulatorSessionData }> {
  const response = await fetch(`${origin}${path}`, {
    method,
    headers: {
      'Authorization': `Bearer ${accessKey}`,
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const payload = await response.json().catch(() => undefined) as { data?: EmulatorSessionData, error?: string } | undefined
  if (!response.ok)
    throw new SimulatorHostError(payload?.error || `Simulator request failed (${response.status})`, response.status)
  return { status: response.status, data: payload?.data }
}

// When the device host already ended the session (no input for a while, or its maximum
// duration), the moment it stopped. Undefined while the device still runs.
export function deviceStopTime(device: EmulatorSessionData | undefined, now = Date.now()): string | undefined {
  if (device?.status !== 'stopped' && device?.status !== 'errored')
    return undefined
  const finished = Date.parse(device.finishedAt ?? '')
  return new Date(Number.isFinite(finished) ? Math.min(finished, now) : now).toISOString()
}

export function simulatorMaxSessionStopIso(
  openedAt: string | Date | null,
  maxDurationMinutes = SIMULATOR_MAX_MINUTES,
  now = Date.now(),
): string | undefined {
  if (!openedAt)
    return undefined
  const opened = openedAt instanceof Date ? openedAt.getTime() : Date.parse(openedAt)
  if (!Number.isFinite(opened))
    return undefined
  const capAt = opened + Math.max(1, maxDurationMinutes) * 60_000
  if (now < capAt)
    return undefined
  return new Date(capAt).toISOString()
}

export async function withSimulatorWrite<T>(c: Context, run: (client: PgQueryClient) => Promise<T>): Promise<T> {
  let pgPool: Awaited<ReturnType<typeof getPgClient>> | null = null
  let client: PgQueryClient | null = null
  try {
    pgPool = await getPgClient(c)
    client = await checkoutPgClient(pgPool)
    await beginWriteTransaction(client)
    const result = await run(client)
    await client.query('COMMIT')
    return result
  }
  catch (error) {
    if (client) {
      try {
        await client.query('ROLLBACK')
      }
      catch {
        // Preserve the original error.
      }
    }
    throw error
  }
  finally {
    releasePgClient(pgPool, client)
    if (pgPool)
      await closeClient(c, pgPool)
  }
}

export async function withSimulatorRead<T>(c: Context, run: (client: PgQueryClient) => Promise<T>): Promise<T> {
  let pgPool: Awaited<ReturnType<typeof getPgClient>> | null = null
  let client: PgQueryClient | null = null
  try {
    pgPool = await getPgClient(c, true)
    client = await checkoutPgClient(pgPool)
    return await run(client)
  }
  finally {
    releasePgClient(pgPool, client)
    if (pgPool)
      await closeClient(c, pgPool)
  }
}

export async function rememberDeviceStop(c: Context, id: string, stoppedAt: string) {
  const row = await withSimulatorWrite(c, client => recordSimulatorDeviceStop.run(client, { id, stoppedAt }))
  return row?.device_stopped_at ?? stoppedAt
}

// The device host stops an unused session by itself. Copy its stop time here, so
// expire_simulator_sessions frees the builder slot now and bills only up to that stop,
// not up to the maximum duration. Never throws: a slow or unreachable host must not block
// a build, and the maximum-duration sweep still settles the session later.
export async function recordStoppedSimulatorDevices(c: Context, orgId: string): Promise<void> {
  const accessKey = getEnv(c, 'SIMULATOR_ACCESS_KEY')
  if (!accessKey)
    return
  const origin = trimTrailingSlashes(getEnv(c, 'SIMULATOR_ORIGIN') || DEFAULT_SIMULATOR_ORIGIN)
  try {
    // Bounded by simulator_sessions_owner_active_idx: at most the org's builder slots. A cached
    // read: a stale row only costs one host lookup, and rememberDeviceStop keeps the first stop.
    const running = await withSimulatorRead(c, client => listActiveOrgSimulatorSessions.run(client, { orgId }))
    await Promise.all(running.map(async (row) => {
      if (!row.emulator_id)
        return
      let stopAt: string | undefined
      try {
        const maxMinutes = Number(row.max_duration_minutes) || SIMULATOR_MAX_MINUTES
        const openedAt = row.started_at ?? row.created_at
        // Ask the host first so an idle stop is never replaced by the cap.
        const found = await postEmulator(origin, accessKey, `/v2/device-run-sessions/${encodeURIComponent(row.emulator_id)}`, 'GET', undefined, DEVICE_CHECK_TIMEOUT_MS)
        const responseNow = Date.now()
        const maxStop = simulatorMaxSessionStopIso(openedAt, maxMinutes, responseNow)
        const hostStop = deviceStopTime(found.data, responseNow)
        if (hostStop) {
          const maxMs = maxStop ? Date.parse(maxStop) : Number.NaN
          const hostMs = Date.parse(hostStop)
          stopAt = Number.isFinite(maxMs) && Number.isFinite(hostMs) && hostMs > maxMs ? maxStop! : hostStop
        }
        else if (maxStop) {
          stopAt = maxStop
        }
        if (stopAt)
          await rememberDeviceStop(c, row.id, stopAt)
      }
      catch (error) {
        if (stopAt) {
          try {
            await rememberDeviceStop(c, row.id, stopAt)
          }
          catch (writeError) {
            cloudlogErr({ requestId: c.get('requestId'), message: 'Simulator stop write failed', sessionId: row.id, error: writeError })
          }
        }
        else {
          const maxMinutes = Number(row.max_duration_minutes) || SIMULATOR_MAX_MINUTES
          const maxStop = simulatorMaxSessionStopIso(row.started_at ?? row.created_at, maxMinutes, Date.now())
          if (maxStop) {
            try {
              await rememberDeviceStop(c, row.id, maxStop)
            }
            catch (writeError) {
              cloudlogErr({ requestId: c.get('requestId'), message: 'Simulator max stop write failed', sessionId: row.id, error: writeError })
            }
          }
          else {
            cloudlogErr({ requestId: c.get('requestId'), message: 'Simulator device check failed', sessionId: row.id, error })
          }
        }
      }
    }))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Simulator device checks failed', orgId, error })
  }
}
