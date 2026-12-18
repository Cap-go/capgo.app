import type { DocFeedbackOptions } from '../schemas/docs'
import { log } from '@clack/prompts'
import pack from '../../package.json'
import { buildCliRequestHeaders } from '../analytics/cli-headers'
import { docFeedbackOptionsSchema } from '../schemas/docs'
import { findSavedKeySilent, formatError, getRemoteConfig, isCapgoCloudApiHost, normalizeCapgoApiHost } from '../utils'

export type DocFeedbackCliOptions = DocFeedbackOptions

export interface DocFeedbackAckPayload {
  id: string
  deduplicated?: boolean
  repeatCount?: number
  error?: string
  message?: string
}

/** Covers the local and remote config lookup, the POST and reading the response body. */
const DOC_FEEDBACK_TIMEOUT_MS = 15_000
const DOC_FEEDBACK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * `AbortSignal.any` needs Node 20.3 while the CLI supports Node 20.0, so combine signals by hand.
 */
function anySignal(signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController()
  const alreadyAborted = signals.find(signal => signal.aborted)
  if (alreadyAborted) {
    controller.abort(alreadyAborted.reason)
    return controller.signal
  }
  const cleanup = () => {
    for (const signal of signals)
      signal.removeEventListener('abort', onAbort)
  }
  function onAbort(this: AbortSignal) {
    cleanup()
    controller.abort(this.reason)
  }
  for (const signal of signals)
    signal.addEventListener('abort', onAbort, { once: true })
  return controller.signal
}

/**
 * Settles as soon as the signal aborts, even when the work never does (for example a
 * `capacitor.config.js` that exports a promise that never resolves).
 */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  // The work keeps running after an abort; a late rejection must not become unhandled.
  work.catch(() => {})
  if (signal.aborted)
    return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

function isDocFeedbackAck(value: unknown): value is DocFeedbackAckPayload {
  return Boolean(value) && typeof value === 'object' && typeof (value as DocFeedbackAckPayload).id === 'string' && DOC_FEEDBACK_ID.test((value as DocFeedbackAckPayload).id)
}

export async function postDocFeedbackApi(options: DocFeedbackCliOptions, cancelSignal?: AbortSignal, timeoutMs = DOC_FEEDBACK_TIMEOUT_MS): Promise<{ ok: boolean, data: DocFeedbackAckPayload | null, status: number }> {
  const parsed = docFeedbackOptionsSchema.safeParse(options)
  if (!parsed.success) {
    const message = parsed.error.issues.map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ')
    return { ok: false, data: { id: '', error: 'invalid_input', message }, status: 400 }
  }
  const { apikey: explicitKey, apiHost, json: _json, ...payload } = parsed.data
  // A referenced timer (not AbortSignal.timeout, which is unreferenced) keeps the CLI process
  // alive until the deadline fires, even when nothing else is pending, such as a never settling
  // capacitor.config.js export.
  const timeoutController = new AbortController()
  const deadline = setTimeout(() => timeoutController.abort(new DOMException('Doc feedback request timed out', 'TimeoutError')), timeoutMs)
  const signal = cancelSignal ? anySignal([cancelSignal, timeoutController.signal]) : timeoutController.signal
  try {
    // Do not start the config lookup at all for a caller that already cancelled.
    signal.throwIfAborted()
    // strict: a failed config probe stops the submission, so a CLI below the backend's minimum
    // version floor is never let through by an empty fallback config.
    const configOptions = { ...(apiHost ? { apiHost } : {}), strict: true as const }
    const configWithoutKey = await untilAborted(getRemoteConfig(true, signal, undefined, configOptions), signal)
    signal.throwIfAborted()
    const host = apiHost ? normalizeCapgoApiHost(apiHost) : configWithoutKey.hostApi
    const trustedExplicitRecipient = Boolean(apiHost) || isCapgoCloudApiHost(host)
    if (trustedExplicitRecipient && explicitKey)
      await untilAborted(getRemoteConfig(true, signal, explicitKey, { ...configOptions, fresh: true }), signal)
    else if (!trustedExplicitRecipient && explicitKey)
      throw new Error('Pass --api-host with --apikey when the project is not pointed at Capgo cloud.')
    signal.throwIfAborted()
    // An explicit --apikey pairs with an explicit or Capgo cloud recipient only. The saved key
    // only goes to Capgo cloud or a host passed with --api-host, never to a project or env
    // configured host (`localApi`, CAPGO_API_HOST) it was not issued for.
    const apikey = (explicitKey && trustedExplicitRecipient)
      ? explicitKey
      : (apiHost || isCapgoCloudApiHost(host) ? findSavedKeySilent() : undefined)
    const body = { ...payload, cliVersion: payload.cliVersion ?? pack.version }
    const response = await fetch(`${host.replace(/\/+$/, '')}/private/docs/feedback`, {
      method: 'POST',
      redirect: 'manual',
      signal,
      headers: {
        ...buildCliRequestHeaders(apikey ? { capgkey: apikey } : undefined),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    // Reading the body is bounded by the same signal, so a stalled stream cannot hang the caller.
    const text = await response.text()
    let parsedBody: unknown = null
    try {
      parsedBody = JSON.parse(text)
    }
    catch {}
    if (response.ok && !isDocFeedbackAck(parsedBody)) {
      // A 200 from a proxy or HTML page is not a stored submission.
      return {
        ok: false,
        data: { id: '', error: 'invalid_response', message: `Doc feedback host answered HTTP ${response.status} without a feedback id.` },
        status: response.status,
      }
    }
    const ack = parsedBody && typeof parsedBody === 'object' ? parsedBody as DocFeedbackAckPayload : { id: '' }
    return { ok: response.ok, data: ack, status: response.status }
  }
  catch (error) {
    if (!signal.aborted)
      throw error
    const cancelled = Boolean(cancelSignal?.aborted)
    return {
      ok: false,
      data: {
        id: '',
        error: cancelled ? 'cancelled' : 'timeout',
        message: cancelled ? 'Doc feedback request was cancelled.' : `Doc feedback request timed out after ${timeoutMs / 1000}s.`,
      },
      status: 0,
    }
  }
  finally {
    clearTimeout(deadline)
  }
}

export async function submitDocFeedbackCommand(options: DocFeedbackCliOptions): Promise<number> {
  try {
    const result = await postDocFeedbackApi(options)
    if (!result.ok) {
      if (options.json)
        console.log(JSON.stringify(result.data, null, 2))
      else
        log.error(result.data?.message ?? result.data?.error ?? `HTTP ${result.status}`)
      return 1
    }
    if (options.json) {
      console.log(JSON.stringify(result.data, null, 2))
    }
    else {
      const note = result.data?.deduplicated ? ` (duplicate #${result.data.repeatCount ?? 1})` : ''
      log.success(`Doc feedback recorded: ${result.data?.id}${note}`)
    }
    return 0
  }
  catch (error) {
    // Thrown errors (for example a failed strict /private/config probe) must stay machine readable in JSON mode.
    if (options.json)
      console.log(JSON.stringify({ error: 'doc_feedback_failed', message: formatError(error) }, null, 2))
    else
      log.error(formatError(error))
    return 1
  }
}
