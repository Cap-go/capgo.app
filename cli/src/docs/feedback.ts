import { log } from '@clack/prompts'
import pack from '../../package.json'

const DOC_FEEDBACK_KINDS = ['question', 'frustration', 'bug', 'suggestion'] as const
type DocFeedbackKind = typeof DOC_FEEDBACK_KINDS[number]
import { buildCliRequestHeaders } from '../analytics/cli-headers'
import { findSavedKeySilent, formatError, getRemoteConfig } from '../utils'

export interface DocFeedbackCliOptions {
  page: string
  message: string
  kind?: DocFeedbackKind
  context?: string
  orgId?: string
  sdkVersion?: string
  cliVersion?: string
  apikey?: string
  apiHost?: string
  json?: boolean
}

export interface DocFeedbackAckPayload {
  id: string
  deduplicated?: boolean
  repeatCount?: number
  error?: string
  message?: string
}

export async function postDocFeedbackApi(options: DocFeedbackCliOptions): Promise<{ ok: boolean, data: DocFeedbackAckPayload | null, status: number }> {
  const kind = options.kind ?? 'question'
  if (!DOC_FEEDBACK_KINDS.includes(kind))
    return { ok: false, data: { id: '', error: 'invalid_kind', message: `kind must be one of: ${DOC_FEEDBACK_KINDS.join(', ')}` }, status: 400 }
  const config = await getRemoteConfig(true, undefined, options.apikey)
  const host = options.apiHost ?? config.hostApi
  const apikey = options.apikey || findSavedKeySilent()
  const body = {
    page: options.page,
    kind,
    message: options.message,
    ...(options.context ? { context: options.context } : {}),
    ...(options.orgId ? { orgId: options.orgId } : {}),
    ...(options.sdkVersion ? { sdkVersion: options.sdkVersion } : {}),
    cliVersion: options.cliVersion ?? pack.version,
  }
  const response = await fetch(`${host.replace(/\/+$/, '')}/private/docs/feedback`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      ...buildCliRequestHeaders(apikey ? { capgkey: apikey } : undefined),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const payload = await response.json().catch(() => ({})) as DocFeedbackAckPayload
  return { ok: response.ok, data: payload, status: response.status }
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