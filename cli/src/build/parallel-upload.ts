import type { Buffer } from 'node:buffer'
import type { ClientRequest } from 'node:http'
import type { Readable } from 'node:stream'
import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import * as http from 'node:http'
import * as https from 'node:https'

/** Below this a single part would gain nothing over TUS. */
export const PARALLEL_UPLOAD_MIN_BYTES = 5 * 1024 * 1024
const MAX_CONCURRENCY = 16
const RETRY_DELAYS_MS = [500, 1500, 4000]
/** A slow uplink gains nothing from more connections, and resends every open part after a drop. */
const SLOW_CONNECTIONS = 2
/** One part this fast means 10 Mbit/s or more per connection, whatever the probes said. */
const FAST_PART_MS = 4000
/** About 1 MB of throwaway uploads. A round ends at the 12th answer, so one lost packet does not decide. */
const PROBES = { count: 16, bytes: 64 * 1024, enough: 12 }
/**
 * On an uplink they do not fill, the probes take about 1.75 times as long as an empty one (the
 * connections are still speeding up). 1 MB more than 0.32 s late is less than about 15 Mbit/s.
 */
const PROBE_ROUND_TRIPS = 1.75
const PROBE_SLOW_MS = 320

export interface ParallelUploadOptions {
  /** Capgo API origin. */
  host: string
  jobId: string
  appId: string
  /** Headers for the Capgo API only: the parts carry no API key. */
  headers: Record<string, string>
  path: string
  size: number
  onProgress?: (uploaded: number, total: number) => void
  /** For tests. */
  timeouts?: { api?: number, connect?: number, probe?: number, idle?: number, retryDelays?: number[] }
}

/** `uploaded: false` means the archive was given back and the caller must use TUS. */
export type ParallelUploadResult = { uploaded: true } | { uploaded: false, reason: string }

interface PartsSession {
  parts_url: string
  part_size: number
  part_count: number
  concurrency: number
}

class PartError extends Error {
  constructor(readonly reason: string, readonly retryable: boolean) {
    super(reason)
  }
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

function parseSession(value: unknown, size: number): PartsSession | null {
  const session = value as PartsSession | null
  if (!session || typeof session.parts_url !== 'string' || !/^https?:\/\//.test(session.parts_url))
    return null
  if (!Number.isSafeInteger(session.part_size) || session.part_size <= 0 || session.part_count !== Math.ceil(size / session.part_size))
    return null
  const concurrency = Number.isSafeInteger(session.concurrency) ? session.concurrency : 1
  return { ...session, concurrency: Math.min(MAX_CONCURRENCY, Math.max(1, concurrency)) }
}

/**
 * Sends the archive as parts on several connections, read from disk part by part. One connection
 * waits for an answer after each chunk and backs off after each lost packet; several do not add
 * those waits up. How many depends on what the uplink carries, measured first. Never throws: whatever goes wrong, the caller falls back to TUS.
 */
export async function uploadInParallelParts(options: ParallelUploadOptions): Promise<ParallelUploadResult> {
  const { host, jobId, appId, headers, path, size, onProgress } = options
  const apiTimeout = options.timeouts?.api ?? 30_000
  const connectTimeout = options.timeouts?.connect ?? 10_000
  const probeTimeout = options.timeouts?.probe ?? 30_000
  const idleTimeout = options.timeouts?.idle ?? 120_000
  const retryDelays = options.timeouts?.retryDelays ?? RETRY_DELAYS_MS
  if (size <= PARALLEL_UPLOAD_MIN_BYTES)
    return { uploaded: false, reason: 'small_file' }

  const api = (suffix: string, body: Record<string, unknown>) => fetch(`${host}/build/upload_parts/${encodeURIComponent(jobId)}${suffix}`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: appId, ...body }),
    signal: AbortSignal.timeout(apiTimeout),
  })
  /** TUS is refused while the parts hold the archive. True when they had in fact completed. */
  const giveBack = async (): Promise<boolean> => {
    for (const delay of [0, ...retryDelays]) {
      await sleep(delay)
      try {
        const response = await api('/abort', {})
        if (response.ok)
          return (await response.json() as { completed?: boolean }).completed === true
      }
      catch {}
    }
    return false
  }

  let session: PartsSession | null
  try {
    const response = await api('', { size })
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status >= 500 && response.status !== 501)
        await giveBack()
      return { uploaded: false, reason: response.status === 404 || response.status === 501 ? 'not_offered' : `create_${response.status}` }
    }
    session = parseSession(await response.json(), size)
  }
  catch {
    await giveBack()
    return { uploaded: false, reason: 'create_failed' }
  }
  if (!session) {
    await giveBack()
    return { uploaded: false, reason: 'create_invalid' }
  }

  const { parts_url, part_size, part_count, concurrency } = session
  const transport = parts_url.startsWith('https:') ? https : http
  const agent = new transport.Agent({ keepAlive: true })
  const requests = new Set<ClientRequest>()
  const parts: { partNumber: number, etag: string }[] = []
  const sent: number[] = Array.from({ length: part_count }, () => 0)
  let partStored = false
  let failure: PartError | null = null
  const report = () => onProgress?.(sent.reduce((total, bytes) => total + bytes, 0), size)

  /** One request to the upload host; the JSON it answers. */
  const send = (method: string, suffix: string, length: number, body: Readable | Buffer) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const request = transport.request(`${parts_url}/${suffix}`, {
      method,
      agent,
      headers: { 'Content-Length': length, 'Content-Type': 'application/octet-stream' },
    })
    requests.add(request)
    let connectTimer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const finish = (error: PartError | null, answer: Record<string, unknown> = {}) => {
      if (settled)
        return
      settled = true
      clearTimeout(connectTimer)
      requests.delete(request)
      if (!error)
        return resolve(answer)
      request.destroy()
      reject(error)
    }
    request.on('socket', (socket) => {
      if (!socket.connecting)
        return
      connectTimer = setTimeout(() => finish(new PartError('connect_timeout', true)), connectTimeout)
      socket.once(transport === https ? 'secureConnect' : 'connect', () => clearTimeout(connectTimer))
    })
    // The probes were answered: a network that stops at the first part swallows large uploads, TUS will not wait for more.
    request.setTimeout(idleTimeout, () => finish(new PartError('timeout', partStored)))
    request.on('error', (error: NodeJS.ErrnoException) => finish(new PartError(error.code ?? 'network_error', true)))
    request.on('response', (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('error', () => finish(new PartError('network_error', true)))
      response.on('end', () => {
        const status = response.statusCode ?? 0
        if (status !== 200)
          return finish(new PartError(`part_${status}`, status >= 500 || status === 408 || status === 429))
        try {
          finish(null, JSON.parse(chunks.map(String).join('')) as Record<string, unknown>)
        }
        catch {
          // A 200 that is not ours: a captive portal or a filtering proxy.
          finish(new PartError('part_invalid', false))
        }
      })
    })
    if ('pipe' in body) {
      body.on('error', () => finish(new PartError('read_failed', false)))
      body.pipe(request)
    }
    else {
      request.end(body)
    }
  })

  const sendPart = async (index: number): Promise<string> => {
    const start = index * part_size
    const length = Math.min(part_size, size - start)
    const file = createReadStream(path, { start, end: start + length - 1 })
    let open = true
    file.on('data', (chunk) => {
      if (!open)
        return
      sent[index] += chunk.length
      report()
    })
    try {
      const { etag } = await send('PUT', String(index + 1), length, file)
      if (typeof etag !== 'string' || !etag)
        throw new PartError('part_invalid', false)
      partStored = true
      return etag
    }
    catch (error) {
      sent[index] = 0
      throw error
    }
    finally {
      open = false
      file.destroy()
    }
  }

  /** Milliseconds until `enough` of the probes were answered; Infinity when that takes too long. Throws when none was. */
  const probe = ({ count, bytes, enough }: typeof PROBES) => new Promise<number>((resolve, reject) => {
    const body = randomBytes(bytes)
    const startedAt = performance.now()
    let answered = 0
    let failed = 0
    const settle = (error: PartError) => answered ? resolve(Infinity) : reject(error)
    // Small enough to be answered in time on any uplink that can carry a project.
    const timer = setTimeout(settle, probeTimeout, new PartError('timeout', false))
    for (let i = 0; i < count; i++) {
      send('POST', 'probe', bytes, body).then(() => {
        answered++
      }, (error: PartError) => {
        failed++
        if (failed === count)
          reject(error)
      }).finally(() => {
        if (answered >= enough)
          resolve(performance.now() - startedAt)
        else if (answered + failed === count)
          resolve(Infinity)
        else
          return
        clearTimeout(timer)
      })
    }
  })

  let next = 0
  const workers: Promise<void>[] = []
  const useConnections = (count: number) => {
    while (!failure && workers.length < Math.min(count, part_count))
      workers.push(worker())
  }
  const fail = (error: PartError) => {
    failure ??= error
    requests.forEach(request => request.destroy())
  }
  const worker = async () => {
    while (!failure && next < part_count) {
      const index = next++
      for (let attempt = 0; ; attempt++) {
        try {
          const startedAt = performance.now()
          parts[index] = { partNumber: index + 1, etag: await sendPart(index) }
          if (performance.now() - startedAt < FAST_PART_MS && index < part_count - 1)
            useConnections(concurrency)
          break
        }
        catch (error) {
          const partError = error as PartError
          if (failure)
            return
          if (!partError.retryable || attempt >= retryDelays.length) {
            fail(partError)
            return
          }
          await sleep(retryDelays[attempt])
          if (failure)
            return
        }
      }
    }
  }

  /** Only the server's answers tell the uplink's speed: the kernel accepts megabytes before it sends them. */
  const startWorkers = async () => {
    const empty = await probe({ count: 1, bytes: 0, enough: 1 })
    const full = probe(PROBES)
    const fast = await Promise.race([full.then(Number.isFinite), sleep(empty * PROBE_ROUND_TRIPS + PROBE_SLOW_MS)])
    if (fast)
      return useConnections(concurrency)
    // Slow: do not leave the uplink idle while lost probes are sent again.
    useConnections(1)
    // Below about 0.7 Mbit/s two parts at once could stay unanswered longer than the idle timeout.
    full.then(ms => ms <= 12_000 && useConnections(Math.min(concurrency, SLOW_CONNECTIONS)), (error: PartError) => error.reason === 'timeout' && !partStored && fail(error))
  }

  try {
    await startWorkers().catch(fail)
    // A fast part adds workers while this waits.
    for (let i = 0; i < workers.length; i++)
      await workers[i]
    let reason = (failure as PartError | null)?.reason
    if (!reason) {
      // Completing twice is harmless, so a lost answer is simply asked for again.
      for (const delay of [0, ...retryDelays]) {
        await sleep(delay)
        try {
          const response = await fetch(`${parts_url}/complete`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ parts }),
            signal: AbortSignal.timeout(apiTimeout),
          })
          await response.body?.cancel()
          if (response.ok)
            return { uploaded: true }
          reason = `complete_${response.status}`
          if (response.status < 500)
            break
        }
        catch {
          reason = 'complete_failed'
        }
      }
    }
    if (await giveBack())
      return { uploaded: true }
    return { uploaded: false, reason: reason ?? 'unknown' }
  }
  finally {
    requests.forEach(request => request.destroy())
    agent.destroy()
  }
}
