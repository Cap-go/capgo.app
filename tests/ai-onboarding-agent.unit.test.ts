import type { Context } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient, mockPgExecutor } from './support/reylo-mock-client.ts'

const USER_ID = '00000000-0000-4000-8000-000000000001'
const ORG_ID = '00000000-0000-4000-8000-000000000002'

const { execute, query, getPgClient, getPgExecutor, closeClient, trackPosthogEvent } = vi.hoisted(() => ({
  execute: vi.fn(),
  query: vi.fn(),
  getPgClient: vi.fn(),
  getPgExecutor: vi.fn(),
  closeClient: vi.fn(),
  trackPosthogEvent: vi.fn(),
}))
vi.mock('../supabase/functions/_backend/utils/posthog.ts', () => ({ trackPosthogEvent }))
vi.mock('../supabase/functions/_backend/utils/utils.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/utils.ts')>(),
  backgroundTask: (_c: unknown, p: Promise<unknown>) => p,
}))
vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient,
  closeClient,
  getPgExecutor,
}))
vi.mock('../supabase/functions/_backend/utils/logging.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/logging.ts')>(),
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
}))

const { AI_ONBOARDING_API_KEY_NAME, markAiOnboardingAgentConnected, markHostedMcpConnected } = await import('../supabase/functions/_backend/utils/ai_onboarding_agent.ts')
const { cloudlogErr } = await import('../supabase/functions/_backend/utils/logging.ts')

function context(auth: Record<string, unknown> | undefined) {
  const values: Record<string, unknown> = { auth, requestId: 'req' }
  return { get: (key: string) => values[key] } as unknown as Context<any>
}

describe('markAiOnboardingAgentConnected', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getPgClient.mockResolvedValue({})
    getPgExecutor.mockImplementation(() => mockPgExecutor(async (sql, params) => await execute({ sql, params })))
    execute.mockResolvedValue({ rows: [] })
    trackPosthogEvent.mockResolvedValue(true)
  })

  it('updates the user for the AI onboarding key on CLI login and MCP events', async () => {
    const auth = { authType: 'apikey', userId: '00000000-0000-4000-8000-000000000001', apikey: { name: AI_ONBOARDING_API_KEY_NAME } }
    await markAiOnboardingAgentConnected(context(auth), 'user-login', 'User CLI login')
    await markAiOnboardingAgentConnected(context(auth), 'mcp', 'MCP Server Started')
    expect(execute).toHaveBeenCalledTimes(2)
    expect(closeClient).toHaveBeenCalledTimes(2)
  })

  it('never queries the database for other keys, JWTs or unrelated events', async () => {
    await markAiOnboardingAgentConnected(context({ authType: 'apikey', userId: 'u', apikey: { name: 'ci-deploy' } }), 'user-login', 'User CLI login')
    await markAiOnboardingAgentConnected(context({ authType: 'jwt', userId: 'u', apikey: null }), 'user-login', 'User CLI login')
    await markAiOnboardingAgentConnected(context({ authType: 'apikey', userId: 'u', apikey: { name: AI_ONBOARDING_API_KEY_NAME } }), 'bundle', 'Bundle Uploaded')
    expect(getPgClient).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
    expect(trackPosthogEvent).not.toHaveBeenCalled()
  })

  it('tracks the agent connection server side on the first write only', async () => {
    const auth = { authType: 'apikey', userId: USER_ID, apikey: { name: AI_ONBOARDING_API_KEY_NAME } }
    execute.mockResolvedValueOnce({ rows: [{ agent_first: true, mcp_first: false, intent: 'builder', org_id: ORG_ID }] })
    await markAiOnboardingAgentConnected(context(auth), 'user-login', 'User CLI login')
    expect(trackPosthogEvent).toHaveBeenCalledTimes(1)
    expect(trackPosthogEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      channel: 'onboarding',
      event: 'onboarding_ai_agent_connected',
      user_id: USER_ID,
      groups: { organization: ORG_ID },
      nonPersonTags: { source: 'cli', intent: 'builder', org_id: ORG_ID },
      timeoutMs: 3000,
    }))

    // Later events write nothing, so nothing is tracked again.
    trackPosthogEvent.mockClear()
    await markAiOnboardingAgentConnected(context(auth), 'user-login', 'User CLI login')
    expect(trackPosthogEvent).not.toHaveBeenCalled()
  })

  it('tracks both events when the first contact is an MCP call', async () => {
    const auth = { authType: 'apikey', userId: USER_ID, apikey: { name: AI_ONBOARDING_API_KEY_NAME } }
    execute.mockResolvedValueOnce({ rows: [{ agent_first: true, mcp_first: true, intent: null, org_id: null }] })
    await markAiOnboardingAgentConnected(context(auth), 'mcp', 'MCP Tool Invoked')
    expect(trackPosthogEvent.mock.calls.map(([, payload]) => payload.event)).toEqual(['onboarding_ai_agent_connected', 'onboarding_ai_mcp_connected'])
    const payload = trackPosthogEvent.mock.calls[1]![1]
    expect(payload.nonPersonTags).toEqual({ source: 'mcp' })
    expect(payload.groups).toBeUndefined()
  })

  it('keeps the CLI event successful when PostHog fails', async () => {
    const auth = { authType: 'apikey', userId: USER_ID, apikey: { name: AI_ONBOARDING_API_KEY_NAME } }
    execute.mockResolvedValueOnce({ rows: [{ agent_first: true, mcp_first: false, intent: 'ota', org_id: ORG_ID }] })
    trackPosthogEvent.mockRejectedValueOnce(new Error('posthog down'))
    await expect(markAiOnboardingAgentConnected(context(auth), 'user-login', 'User CLI login')).resolves.toBeUndefined()
    expect(cloudlogErr).toHaveBeenCalledWith(expect.objectContaining({ message: 'ai onboarding agent tracking failed' }))
  })

  it('releases the database client before waiting for PostHog', async () => {
    const auth = { authType: 'apikey', userId: USER_ID, apikey: { name: AI_ONBOARDING_API_KEY_NAME } }
    execute.mockResolvedValueOnce({ rows: [{ agent_first: true, mcp_first: false, intent: null, org_id: null }] })
    let deliver!: (value: boolean) => void
    trackPosthogEvent.mockReturnValueOnce(new Promise((resolve) => {
      deliver = resolve
    }))
    const done = markAiOnboardingAgentConnected(context(auth), 'user-login', 'User CLI login')
    await vi.waitFor(() => expect(trackPosthogEvent).toHaveBeenCalled())
    expect(closeClient).toHaveBeenCalledTimes(1)
    deliver(true)
    await done
  })

  it('only counts the prompt key of the organization being set up', async () => {
    const auth = { authType: 'apikey', userId: USER_ID, apikey: { name: AI_ONBOARDING_API_KEY_NAME, rbac_id: '00000000-0000-4000-8000-0000000000aa' } }
    await markAiOnboardingAgentConnected(context(auth), 'mcp', 'MCP Tool Invoked')
    const query = JSON.stringify(execute.mock.calls[0]![0])
    expect(query).toContain('ai_setup_org_id')
    expect(query).toContain('role_bindings')
    expect(query).toContain('00000000-0000-4000-8000-0000000000aa')
  })

  it('stays best effort when the database is unavailable', async () => {
    getPgClient.mockRejectedValueOnce(new Error('connection refused'))
    const auth = { authType: 'apikey', userId: USER_ID, apikey: { name: AI_ONBOARDING_API_KEY_NAME } }
    await expect(markAiOnboardingAgentConnected(context(auth), 'user-login', 'User CLI login')).resolves.toBeUndefined()
  })
})

describe('markHostedMcpConnected', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getPgClient.mockResolvedValue(mockPgClient(query))
    query.mockResolvedValue({ rows: [] })
    trackPosthogEvent.mockResolvedValue(true)
  })

  it('marks hosted MCP connected for mobile vibe_coded and AI setup users separately scoped by rbac_id', async () => {
    query.mockResolvedValueOnce({
      rows: [{
        ai_agent_first: false,
        ai_mcp_first: false,
        mobile_mcp_first: true,
        intent: null,
        ai_org_id: 'org-desktop-2',
        mobile_org_id: 'org-mobile-1',
      }],
    })
    await markHostedMcpConnected(context(undefined), '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-0000000000bb')
    const [sqlText, params] = query.mock.calls[0]!
    expect(sqlText).toContain('mobile_mcp_connected_at')
    expect(sqlText).toContain('mobile_mcp_connected_org_id')
    expect(sqlText).toContain('nullif(onboarding ->> \'mobile_path_completed_at\'')
    expect(sqlText).not.toContain('onboarding -> \'mobile_path_completed_at\' IS NULL')
    expect(sqlText).toContain('role_bindings')
    expect(sqlText).toContain('FOR NO KEY UPDATE')
    expect(sqlText).not.toMatch(/\bFOR UPDATE\b/)
    expect(sqlText).toContain("onboarding ->> 'setup_mode' = 'ai'")
    expect(sqlText).toContain("onboarding ->> 'mobile_path' = 'vibe_coded'")
    expect(sqlText).not.toMatch(/WHERE id = (?:input\.user_id|\$1::uuid)\s+FOR NO KEY UPDATE/)
    expect(params).toEqual(['00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-0000000000bb'])
    expect(closeClient).toHaveBeenCalledTimes(1)
    expect(trackPosthogEvent.mock.calls.map(([, payload]) => payload.event)).toEqual([
      'onboarding_ai_mcp_connected',
    ])
    expect(trackPosthogEvent.mock.calls[0]![1]).toMatchObject({
      channel: 'onboarding',
      user_id: '00000000-0000-4000-8000-000000000002',
      groups: { organization: 'org-mobile-1' },
      nonPersonTags: { source: 'hosted_mcp', org_id: 'org-mobile-1' },
    })
  })

  it('skips querying when userId is missing and stays best effort on DB errors', async () => {
    await markHostedMcpConnected(context(undefined), null)
    expect(getPgClient).not.toHaveBeenCalled()

    getPgClient.mockRejectedValueOnce(new Error('db down'))
    await expect(markHostedMcpConnected(context(undefined), '00000000-0000-4000-8000-000000000002')).resolves.toBeUndefined()
    expect(cloudlogErr).toHaveBeenCalledWith(expect.objectContaining({ message: 'hosted mcp onboarding marker failed' }))
  })
})
