import type { Context } from 'hono'
import type { PoolClient } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { getPostgresClient } from './test-utils.ts'

const { trackPosthogEvent, db } = vi.hoisted(() => ({
  trackPosthogEvent: vi.fn(),
  db: { client: undefined as PoolClient | undefined },
}))
vi.mock('../supabase/functions/_backend/utils/posthog.ts', () => ({ trackPosthogEvent }))
vi.mock('../supabase/functions/_backend/utils/utils.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/utils.ts')>(),
  backgroundTask: (_c: unknown, p: Promise<unknown>) => p,
}))
// The real UPDATE runs on the test transaction, which is rolled back at the end.
vi.mock('../supabase/functions/_backend/utils/pg.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/pg.ts')>(),
  getPgClient: async () => db.client,
  closeClient: () => {},
}))

const { AI_ONBOARDING_API_KEY_NAME, markAiOnboardingAgentConnected, markHostedMcpConnected } = await import('../supabase/functions/_backend/utils/ai_onboarding_agent.ts')

afterAll(async () => (await getPostgresClient()).end())

describe('markAiOnboardingAgentConnected first-write detection', () => {
  it('sends each connected event only when its marker is first written', async () => {
    const client = await (await getPostgresClient()).connect()
    db.client = client
    const userId = randomUUID()
    const values: Record<string, unknown> = { auth: { authType: 'apikey', userId, apikey: { name: AI_ONBOARDING_API_KEY_NAME } }, requestId: 'req' }
    const c = { get: (key: string) => values[key] } as unknown as Context<any>
    const sentEvents = () => trackPosthogEvent.mock.calls.map(([, payload]) => payload.event)
    try {
      await client.query('BEGIN')
      await client.query('INSERT INTO auth.users(id, email) VALUES ($1, $2)', [userId, `${userId}@ai-onboarding.test`])
      await client.query('INSERT INTO public.users(id, email, onboarding) VALUES ($1, $2, $3)', [userId, `${userId}@ai-onboarding.test`, { setup_mode: 'ai', intent: 'builder' }])

      await markAiOnboardingAgentConnected(c, 'user-login', 'User CLI login')
      expect(sentEvents()).toEqual(['onboarding_ai_agent_connected'])
      expect(trackPosthogEvent.mock.calls[0]![1].nonPersonTags).toEqual({ source: 'cli', intent: 'builder' })

      trackPosthogEvent.mockClear()
      await markAiOnboardingAgentConnected(c, 'user-login', 'User CLI login')
      expect(sentEvents()).toEqual([])

      // An agent marker from an earlier request: MCP only adds its own marker.
      await client.query(`UPDATE public.users SET onboarding = onboarding || '{"ai_agent_connected_at": "2026-01-01T00:00:00+00:00"}' WHERE id = $1`, [userId])
      await markAiOnboardingAgentConnected(c, 'mcp', 'MCP Tool Invoked')
      expect(sentEvents()).toEqual(['onboarding_ai_mcp_connected'])
      const onboarding = (await client.query('SELECT onboarding FROM public.users WHERE id = $1', [userId])).rows[0].onboarding
      expect(onboarding.ai_agent_connected_at).toBe('2026-01-01T00:00:00+00:00')
      expect(onboarding.ai_mcp_connected_at).toEqual(expect.any(String))
    }
    finally {
      await client.query('ROLLBACK')
      client.release()
      db.client = undefined
    }
  })

  it('marks hosted MCP connected when mobile_path_completed_at is JSON null and skips completed mobile flows', async () => {
    const client = await (await getPostgresClient()).connect()
    db.client = client
    const activeUserId = randomUUID()
    const completedUserId = randomUUID()
    const c = { get: (key: string) => (key === 'requestId' ? 'req' : undefined) } as unknown as Context<any>
    try {
      await client.query('BEGIN')
      await client.query('INSERT INTO auth.users(id, email) VALUES ($1, $2), ($3, $4)', [
        activeUserId,
        `${activeUserId}@ai-onboarding.test`,
        completedUserId,
        `${completedUserId}@ai-onboarding.test`,
      ])
      await client.query('INSERT INTO public.users(id, email, onboarding) VALUES ($1, $2, $3), ($4, $5, $6)', [
        activeUserId,
        `${activeUserId}@ai-onboarding.test`,
        { mobile_path: 'vibe_coded', mobile_path_completed_at: null },
        completedUserId,
        `${completedUserId}@ai-onboarding.test`,
        { mobile_path: 'vibe_coded', mobile_path_completed_at: '2026-12-14T18:00:00.000Z' },
      ])

      trackPosthogEvent.mockClear()
      await markHostedMcpConnected(c, activeUserId, null)
      const activeOnboarding = (await client.query('SELECT onboarding FROM public.users WHERE id = $1', [activeUserId])).rows[0].onboarding
      expect(activeOnboarding.mobile_mcp_connected_at).toEqual(expect.any(String))
      expect(activeOnboarding.ai_mcp_connected_at).toBeUndefined()
      expect(trackPosthogEvent.mock.calls.map(([, payload]) => payload.event)).toEqual([
        'onboarding_ai_mcp_connected',
      ])

      trackPosthogEvent.mockClear()
      await markHostedMcpConnected(c, completedUserId, null)
      const completedOnboarding = (await client.query('SELECT onboarding FROM public.users WHERE id = $1', [completedUserId])).rows[0].onboarding
      expect(completedOnboarding.mobile_mcp_connected_at).toBeUndefined()
      expect(trackPosthogEvent).not.toHaveBeenCalled()
    }
    finally {
      await client.query('ROLLBACK')
      client.release()
      db.client = undefined
    }
  })
})
