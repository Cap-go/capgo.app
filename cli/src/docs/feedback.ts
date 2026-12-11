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

/** Covers the config lookup, the POST and reading the response body. */
const DOC_FEEDBACK_TIMEOUT_MS = 15_000

export async function postDocFeedbackApi(options: DocFeedbackCliOptions, cancelSignal?: AbortSignal): Promise<{ ok: boolean, data: DocFeedbackAckPayload | null, status: number }> {
  const parsed = docFeedbackOptionsSchema.safeParse(options)
  if (!parsed.success) {
    const message = parsed.error.issues.map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ')
    return { ok: false, data: { id: '', error: 'invalid_input', message }, status: 400 }
  }
  const { apikey: explicitKey, apiHost, json: _json, ...payload } = parsed.data
  const timeoutSignal = AbortSignal.timeout(DOC_FEEDBACK_TIMEOUT_MS)
  const signal = cancelSignal ? AbortSignal.any([cancelSignal, timeoutSignal]) : timeoutSignal
  try {
    const config = await getRemoteConfig(true, signal, explicitKey, apiHost ? { apiHost } : undefined)
    const host = apiHost ? normalizeCapgoApiHost(apiHost) : config.hostApi
    const trustedForKeys = Boolean(apiHost) || isCapgoCloudApiHost(host)
    // Project config (`localApi`) is untrusted: keys only go to Capgo cloud or to --api-host.
    const apikey = (explicitKey && trustedForKeys ? explicitKey : undefined)
      || (trustedForKeys ? findSavedKeySilent() : undefined)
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
    let ack: DocFeedbackAckPayload = { id: '' }
    try {
      ack = JSON.parse(text) as DocFeedbackAckPayload
    }
    catch {}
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
        message: cancelled ? 'Doc feedback request was cancelled.' : `Doc feedback request timed out after ${DOC_FEEDBACK_TIMEOUT_MS / 1000}s.`,
      },
      status: 0,
    }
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
    log.error(formatError(error))
    return 1
  }
}