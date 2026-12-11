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

export async function postDocFeedbackApi(options: DocFeedbackCliOptions): Promise<{ ok: boolean, data: DocFeedbackAckPayload | null, status: number }> {
  const parsed = docFeedbackOptionsSchema.safeParse(options)
  if (!parsed.success) {
    const message = parsed.error.issues.map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`).join('; ')
    return { ok: false, data: { id: '', error: 'invalid_input', message }, status: 400 }
  }
  const { apikey: explicitKey, apiHost, json: _json, ...payload } = parsed.data
  const config = await getRemoteConfig(true, undefined, explicitKey)
  const host = apiHost ? normalizeCapgoApiHost(apiHost) : config.hostApi
  // Project config (`localApi`) is untrusted: the saved key only goes to Capgo cloud or to a
  // host the user passed with --api-host. An explicit --apikey is sent to the resolved host.
  const apikey = explicitKey || (apiHost || isCapgoCloudApiHost(host) ? findSavedKeySilent() : undefined)
  const body = { ...payload, cliVersion: payload.cliVersion ?? pack.version }
  const response = await fetch(`${host.replace(/\/+$/, '')}/private/docs/feedback`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      ...buildCliRequestHeaders(apikey ? { capgkey: apikey } : undefined),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const ack = await response.json().catch(() => ({})) as DocFeedbackAckPayload
  return { ok: response.ok, data: ack, status: response.status }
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