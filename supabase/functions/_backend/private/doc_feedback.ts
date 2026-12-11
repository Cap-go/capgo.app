import type { Context } from 'hono'
import type { DocFeedbackInput, DocFeedbackSubmitIdentity } from '../utils/doc_agent_feedback.ts'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import {
  DOC_FEEDBACK_RATE_LIMITED,
  docFeedbackInputSchema,
  isDocFeedbackRateLimited,
  submitAgentDocFeedback,
} from '../utils/doc_agent_feedback.ts'
import { BRES, parseBody, quickError, simpleError, simpleRateLimit, useCors } from '../utils/hono.ts'
import { setApiKeyAuthContext } from '../utils/hono_middleware.ts'
import { checkPermission } from '../utils/rbac.ts'
import { checkKey } from '../utils/supabase.ts'

export const app = new Hono<MiddlewareKeyVariables>()

app.use('/', useCors)

const DOC_PAGE_ERRORS = new Set(['invalid_doc_page', 'invalid_doc_page_host', 'invalid_doc_page_path'])

async function resolveIdentity(c: Context<MiddlewareKeyVariables>, input: DocFeedbackInput): Promise<DocFeedbackSubmitIdentity> {
  const capgkey = c.req.header('capgkey') ?? c.req.header('x-api-key') ?? undefined
  const apikey = capgkey ? await checkKey(c, capgkey) : null
  // Anonymous feedback cannot prove org membership, so an unverified orgId is dropped.
  if (!capgkey || !apikey)
    return { userId: null, orgId: null, apikeyId: null }

  setApiKeyAuthContext(c, apikey, capgkey)
  let orgId: string | null = null
  if (input.orgId) {
    if (!(await checkPermission(c, 'org.read', { orgId: input.orgId })))
      throw quickError(403, 'no_permission', 'You cannot send doc feedback for this organization')
    orgId = input.orgId
  }
  return { userId: apikey.user_id, orgId, apikeyId: Number(apikey.id) }
}

app.post('/', async (c) => {
  const parsed = docFeedbackInputSchema.safeParse(await parseBody(c))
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
