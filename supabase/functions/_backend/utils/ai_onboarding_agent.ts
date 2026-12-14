import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from './hono.ts'
import { getAppOnboardingLoginSource } from './app_onboarding_login.ts'
import {
  markAiOnboardingAgentConnected as markAiOnboardingAgentConnectedQuery,
  markHostedMcpConnected as markHostedMcpConnectedQuery,
} from './billing_queries.generated.ts'
import { cloudlogErr, serializeError } from './logging.ts'
import { closeClient, getPgExecutor, getPgClient } from './pg.ts'
import { trackPosthogEvent } from './posthog.ts'
import { backgroundTask } from './utils.ts'

/**
 * AI onboarding: the console shows live agent progress. The first CLI login or command
 * with an API key marks the agent as connected; the first Capgo MCP tool call marks MCP
 * as installed.
 *
 * Published CLIs already send these events, so no CLI release is needed. The update only
 * matches users in AI setup mode who are not marked yet, so it is a no-op for everyone else.
 */
/** Name of the API key the console creates for the AI onboarding prompt. */
export const AI_ONBOARDING_API_KEY_NAME = 'ai-onboarding'

interface OnboardingConnectionRow {
  agent_first: boolean
  mcp_first: boolean
  intent: string | null
  org_id: string | null
}

async function emitOnboardingConnectionEvents(
  c: Context<MiddlewareKeyVariables>,
  userId: string,
  source: string,
  row: OnboardingConnectionRow | undefined,
): Promise<void> {
  // Sent after the client is released, so a slow PostHog never holds a database connection.
  // The console page only sees these markers while it is open, so the funnel events are
  // sent from here, once, when the marker is first written.
  const events = row
    ? [row.agent_first && 'onboarding_ai_agent_connected', row.mcp_first && 'onboarding_ai_mcp_connected'].filter(name => typeof name === 'string')
    : []
  if (!row || !events.length)
    return
  const { intent, org_id: orgId } = row
  await backgroundTask(c, Promise.all(events.map(name => trackPosthogEvent(c, {
    channel: 'onboarding',
    event: name,
    user_id: userId,
    groups: orgId ? { organization: orgId } : undefined,
    timeoutMs: 3000,
    nonPersonTags: { source, ...(intent ? { intent } : {}), ...(orgId ? { org_id: orgId } : {}) },
  }))).catch((error) => {
    cloudlogErr({ requestId: c.get('requestId'), message: 'ai onboarding agent tracking failed', error: serializeError(error) })
  }))
}

interface HostedMcpConnectionRow {
  ai_agent_first: boolean
  ai_mcp_first: boolean
  mobile_mcp_first: boolean
  intent: string | null
  ai_org_id: string | null
  mobile_org_id: string | null
}

/**
 * Records hosted MCP connector activity (OAuth token exchange or first tool call) so both
 * desktop AI setup and mobile onboarding can show live MCP connection status without
 * cross-contaminating separate organization setups.
 */
export async function markHostedMcpConnected(
  c: Context<MiddlewareKeyVariables>,
  userId: string | null | undefined,
  rbacId?: string | null,
): Promise<void> {
  if (!userId)
    return
  const keyRbacId = rbacId ?? null
  let pool: Awaited<ReturnType<typeof getPgClient>> | undefined
  let row: HostedMcpConnectionRow | undefined
  try {
    pool = await getPgClient(c)
    if (typeof pool?.query !== 'function')
      return
    const raw = await markHostedMcpConnectedQuery.run(pool, { userId, keyRbacId })
    if (raw) {
      row = {
        ...raw,
        ai_agent_first: Boolean(raw.ai_agent_first),
        ai_mcp_first: Boolean(raw.ai_mcp_first),
        mobile_mcp_first: Boolean(raw.mobile_mcp_first),
      }
    }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'hosted mcp onboarding marker failed', error: serializeError(error) })
  }
  finally {
    if (pool)
      await closeClient(c, pool)
  }
  if (!row)
    return
  const tasks: Array<Promise<unknown>> = []
  if (row.ai_agent_first || row.ai_mcp_first) {
    tasks.push(emitOnboardingConnectionEvents(c, userId, 'hosted_mcp', {
      agent_first: row.ai_agent_first,
      mcp_first: row.ai_mcp_first,
      intent: row.intent,
      org_id: row.ai_org_id,
    }))
  }
  if (row.mobile_mcp_first && (!row.ai_mcp_first || row.mobile_org_id !== row.ai_org_id)) {
    tasks.push(emitOnboardingConnectionEvents(c, userId, 'hosted_mcp', {
      agent_first: false,
      mcp_first: true,
      intent: row.intent,
      org_id: row.mobile_org_id,
    }))
  }
  if (tasks.length)
    await Promise.all(tasks)
}

export async function markAiOnboardingAgentConnected(
  c: Context<MiddlewareKeyVariables>,
  channel: string,
  event: string,
): Promise<void> {
  const auth = c.get('auth')
  // Any MCP event (including "MCP Server Started" when the agent loads it) proves MCP is installed.
  const source = channel === 'mcp' ? 'mcp' : getAppOnboardingLoginSource(channel, event)
  if (!source || auth?.authType !== 'apikey')
    return
  // Only the key the AI onboarding prompt hands out can be the agent we are waiting for. This
  // in-memory check keeps every other CLI/MCP event free of an extra database query.
  const apikey = auth.apikey ?? c.get('apikey')
  if (apikey?.name !== AI_ONBOARDING_API_KEY_NAME)
    return
  // The prompt key of an earlier organization's setup must not tick off a newer one.
  const rbacId = apikey.rbac_id ?? null

  let pool: Awaited<ReturnType<typeof getPgClient>> | undefined
  let row: OnboardingConnectionRow | undefined
  try {
    pool = await getPgClient(c)
    // First contact sets ai_agent_connected_at; the first MCP tool call also sets
    // ai_mcp_connected_at. Later events match no row and write nothing. When the console
    // recorded which organization is being set up, only that organization's key counts;
    // setups started before that field existed keep accepting any prompt key.
    // A marker equal to this transaction's now() was written by this UPDATE, so RETURNING
    // tells which markers are new without a second query.
    row = (await markAiOnboardingAgentConnectedQuery.run(getPgExecutor(pool, { logger: false }), {
      source,
      userId: auth.userId,
      rbacId,
    })) ?? undefined
  }
  catch (error) {
    // Best effort: the event itself must never fail because of this hint.
    cloudlogErr({ requestId: c.get('requestId'), message: 'ai onboarding agent marker failed', error: serializeError(error) })
  }
  finally {
    if (pool)
      await closeClient(c, pool)
  }
  await emitOnboardingConnectionEvents(c, auth.userId, source, row)
}
