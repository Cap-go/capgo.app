import type { ExecutionContext } from '@cloudflare/workers-types'

/**
 * Near worker: unplaced, so it runs in the data center the device reached, in
 * front of the EU plugin worker (docs/plugin-near-worker.md).
 *
 * Every request goes to the EU worker, unchanged. A POST /updates from outside
 * Europe may also be answered from this data center (nearAnswer.ts), and the
 * device gets whichever answer is ready first.
 *
 * This file is the path every request depends on. Keep it free of imports, so
 * that nothing in the answering code can stop a request from reaching the EU
 * worker: while the switch is off that code is not even loaded, and when it fails
 * the device gets the EU answer.
 *
 * Switch: worker secret `PLUGIN_NEAR_ANSWER` (off | shadow | shadow:N% | N% | on,
 * a share of devices, unset = off). `shadow` compares both answers and always
 * serves the EU one. Off, every request is a plain pass-through.
 */
export interface NearEnv {
  PLUGIN_EU: { fetch: (request: Request) => Promise<Response> }
  PLUGIN_STATE?: unknown
  PLUGIN_STATE_POINTERS?: unknown
  PLUGIN_NEAR_ANSWER?: string
  /** Outcome counts of this worker only: its logs are sampled at 0.1%. */
  PLUGIN_NEAR_RESULTS?: { writeDataPoint: (point: { blobs: string[], doubles: number[], indexes: string[] }) => void }
  /** Same values as on the EU worker, when set there. */
  LIMITED_APPS?: string
  SNIPPET_EDGE_OFFER_ANSWER?: string
  ENV_NAME?: string
  FILES_BANDWIDTH_ZONE_TAGS?: string
  PLUGIN_FILE_DOWNLOAD_BASE_URL?: string
}

type NearAnswer = typeof import('./nearAnswer.ts')

/** null: it did not load, and this isolate only passes through. */
let nearAnswer: NearAnswer | null | undefined

/** Also counted as `failed` in PLUGIN_NEAR_RESULTS, like the other failures. */
function report(env: NearEnv, message: string, error: unknown) {
  try {
    console.error(JSON.stringify({ message, error: String(error) }))
    env.PLUGIN_NEAR_RESULTS?.writeDataPoint({ blobs: ['failed', '', ''], doubles: [1, 0, 0], indexes: ['failed'] })
  }
  catch {
    // Reporting must never matter to a device.
  }
}

async function loadNearAnswer(env: NearEnv) {
  if (nearAnswer !== undefined)
    return nearAnswer
  try {
    nearAnswer = await import('./nearAnswer.ts')
  }
  catch (error) {
    nearAnswer = null
    report(env, 'plugin near: the answering code did not load', error)
  }
  return nearAnswer
}

/** Cheap checks only; planNearAnswer has the others. */
function mayAnswer(request: Request, env: NearEnv) {
  const value = (env.PLUGIN_NEAR_ANSWER ?? '').trim().toLowerCase()
  return value !== '' && value !== 'off' && request.method === 'POST'
}

/** The race to run against the EU answer, or null to only pass through. Never throws. */
async function planRace(request: Request, env: NearEnv, ctx: ExecutionContext) {
  const code = await loadNearAnswer(env)
  try {
    const mode = code?.planNearAnswer(request, env)
    if (!code || !mode)
      return null
    const own = request.clone() as Request
    return (eu: Promise<Response>) => code.race(own, eu, env, ctx, mode)
  }
  catch (error) {
    report(env, 'plugin near: could not prepare an answer', error)
    return null
  }
}

export default {
  async fetch(request: Request, env: NearEnv, ctx: ExecutionContext): Promise<Response> {
    const race = mayAnswer(request, env) ? await planRace(request, env, ctx) : null
    const eu = env.PLUGIN_EU.fetch(request)
    if (!race)
      return eu
    try {
      return await race(eu)
    }
    catch (error) {
      report(env, 'plugin near: the race failed', error)
      return eu
    }
  },
}
