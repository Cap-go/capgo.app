import type { Context } from 'hono'
import type { DocFeedbackInput, DocFeedbackSubmitIdentity } from '../utils/doc_agent_feedback.ts'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import {
  DOC_FEEDBACK_RATE_LIMITED,
  docFeedbackInputSchema,
  isDocFeedbackKeyLookupRateLimited,
  isDocFeedbackRateLimited,
  submitAgentDocFeedback,
} from '../utils/doc_agent_feedback.ts'
import { readBodyWithinBytes } from '../utils/body_limit.ts'
import { BRES, quickError, simpleError, simpleRateLimit, useCors } from '../utils/hono.ts'
import { setApiKeyAuthContext } from '../utils/hono_middleware.ts'
import { checkPermission } from '../utils/rbac.ts'
import { checkKey } from '../utils/supabase.ts'

export const app = new Hono<MiddlewareKeyVariables>()

app.use('/', useCors)

const DOC_PAGE_ERRORS = new Set(['invalid_doc_page', 'invalid_doc_page_host', 'invalid_doc_page_path'])

/**
 * The largest valid payload is about 8200 characters (page, message, context, versions, orgId).
 * Even if every character were JSON escaped as \uXXXX (6 bytes) that stays under 64 KiB, so
 * anything larger is refused before it is read in full or parsed.
 */
const DOC_FEEDBACK_MAX_BODY_BYTES = 64 * 1024

async function readDocFeedbackBody(c: Context<MiddlewareKeyVariables>): Promise<unknown> {
  // Read the original stream: a tee'd clone could not be cancelled early, and error reporters never
  // copy this route's body anyway (isSecretBodyRoute).
  const raw = await readBodyWithinBytes(c.req.raw, DOC_FEEDBACK_MAX_BODY_BYTES)
  if (raw === null)
    throw quickError(413, 'payload_too_large', `Doc feedback body must be at most ${DOC_FEEDBACK_MAX_BODY_BYTES} bytes.`, {}, undefined, { alert: false })
  try {
    return JSON.parse(raw)
  }
  catch {
    // The parser error can quote part of the body, and this route's body must never reach logs.
    throw simpleError('invalid_json_parse_body', 'Invalid JSON body')
  }
}

async function resolveIdentity(c: Context<MiddlewareKeyVariables>, input: DocFeedbackInput): Promise<DocFeedbackSubmitIdentity> {
  const capgkey = c.req.header('capgkey') ?? c.req.header('x-api-key') ?? undefined
  if (capgkey && await isDocFeedbackKeyLookupRateLimited(c))
    throw simpleRateLimit({ reason: 'doc_feedback_key_lookup_rate_limit' })
  const apikey = capgkey ? await checkKey(c, capgkey) : null
  // Anonymous feedback cannot prove org membership, so an unverified orgId is dropped.
  if (!capgkey || !apikey)
    return { userId: null, orgId: null, apikeyId: null }

  setApiKeyAuthContext(c, apikey, capgkey)
  let orgId: string | null = null
  if (input.orgId) {
    if (!(await checkPermission(c, 'org.read', { orgId: input.orgId })))
      throw quickError(403, 'no_permission', 'You cannot send doc feedback for this organization')
    orgId = input.orgId.toLowerCase()
  }
  return { userId: apikey.user_id, orgId, apikeyId: Number(apikey.id) }
}

app.post('/', async (c) => {
  const parsed = docFeedbackInputSchema.safeParse(await readDocFeedbackBody(c))
  if (!parsed.success)
    throw simpleError('invalid_body', 'Invalid doc feedback payload.', { issues: parsed.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })) })

  const identity = await resolveIdentity(c, parsed.data)
  if (await isDocFeedbackRateLimited(c, identity))
    throw simpleRateLimit({ reason: 'doc_feedback_rate_limit' })

  const source = c.req.header('x-cli-command') === 'mcp' ? 'mcp' : 'cli'
  let ack
  try {
    ack = await submitAgentDocFeedback(c, parsed.data, identity, source)
  }
  catch (error) {
    const code = error instanceof Error ? error.message : ''
    if (DOC_PAGE_ERRORS.has(code))
      throw simpleError(code, 'page must be a capgo.app/docs URL or path.')
    if (code === 'empty_message')
      throw simpleError(code, 'message is empty after scrubbing.')
    if (code === DOC_FEEDBACK_RATE_LIMITED)
      throw simpleRateLimit({ reason: 'doc_feedback_rate_limit' })
    throw quickError(500, 'submit_failed', 'Could not store doc feedback.', {}, error)
  }
  return c.json({ id: ack.id, deduplicated: ack.deduplicated, repeatCount: ack.repeatCount })
})

app.get('/', c => c.json(BRES))
