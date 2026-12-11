import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import {
  docFeedbackInputSchema,
  isDocFeedbackRateLimited,
  submitAgentDocFeedback,
  type DocFeedbackSubmitIdentity,
} from '../utils/doc_agent_feedback.ts'
import { BRES, parseBody, simpleRateLimit, useCors } from '../utils/hono.ts'
import { checkKey } from '../utils/supabase.ts'

export const app = new Hono<MiddlewareKeyVariables>()

app.use('/', useCors)

async function resolveIdentity(c: Parameters<typeof checkKey>[0]): Promise<DocFeedbackSubmitIdentity> {
  const capgkey = c.req.header('capgkey') ?? c.req.header('x-api-key') ?? undefined
  if (!capgkey)
    return { userId: null, orgId: null, apikeyId: null }
  const apikey = await checkKey(c, capgkey)
  if (!apikey)
    return { userId: null, orgId: null, apikeyId: null }
  return {
    userId: apikey.user_id,
    orgId: null,
    apikeyId: Number(apikey.id),
  }
}

app.post('/', async (c) => {
  const parsed = docFeedbackInputSchema.safeParse(await parseBody(c))
  if (!parsed.success)
    return c.json({ error: 'invalid_body', message: 'Invalid doc feedback payload.' }, 400)

  const identity = await resolveIdentity(c)
  if (await isDocFeedbackRateLimited(c, identity))
    return simpleRateLimit({ reason: 'doc_feedback_rate_limit' })

  try {
    const source = c.req.header('x-cli-command') === 'mcp' ? 'mcp' : 'cli'
    const ack = await submitAgentDocFeedback(c, parsed.data, identity, source)
    return c.json({ id: ack.id, deduplicated: ack.deduplicated, repeatCount: ack.repeatCount })
  }
  catch (error) {
    const code = error instanceof Error ? error.message : 'submit_failed'
    if (code === 'invalid_doc_page' || code === 'invalid_doc_page_host' || code === 'invalid_doc_page_path')
      return c.json({ error: code, message: 'page must be a capgo.app/docs URL or path.' }, 400)
    if (code === 'empty_message')
      return c.json({ error: code, message: 'message is empty after scrubbing.' }, 400)
    return c.json({ error: 'submit_failed', message: 'Could not store doc feedback.' }, 500)
  }
})

app.get('/', c => c.json(BRES))