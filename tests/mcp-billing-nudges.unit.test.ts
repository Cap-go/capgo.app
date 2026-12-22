import type { McpToolContext, McpToolResult } from '../supabase/functions/_backend/mcp/tools.ts'
import { Context } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  extractBillingTargets,
  formatMcpBillingNotice,
  MAX_BILLING_ORGS,
  withBillingNudge,
} from '../supabase/functions/_backend/mcp/billing_nudges.ts'
import { handleJsonRpcMessage } from '../supabase/functions/_backend/mcp/protocol.ts'
import { MAX_RESULT_CHARS, MCP_TOOLS_BY_NAME } from '../supabase/functions/_backend/mcp/tools.ts'
import * as privateQueries from '../supabase/functions/_backend/private/queries.generated.ts'
import * as directOffer from '../supabase/functions/_backend/utils/direct_offer.ts'
import * as pgRls from '../supabase/functions/_backend/utils/pg_rls.ts'
import * as rbac from '../supabase/functions/_backend/utils/rbac.ts'
import * as lookups from '../supabase/functions/_backend/utils/shared_queries/lookups.ts'

const ORG_A = '00000000-0000-4000-8000-000000000001'
const ORG_B = '00000000-0000-4000-8000-000000000002'
const ORG_C = '00000000-0000-4000-8000-000000000003'
const ORG_D = '00000000-0000-4000-8000-000000000004'
const APP_ID = 'com.example.app'
const NOW_MS = Date.parse('2026-12-22T12:00:00.000Z')

function baseContext(overrides: Partial<McpToolContext> = {}): McpToolContext {
  return {
    call: async () => ({ ok: true, status: 200, data: { status: 'ok' } }),
    caller: {
      userId: '00000000-0000-4000-8000-000000000099',
      apikeyId: 1,
      apikeyName: 'MCP · Synthetic',
      apikeyExpiresAt: null,
    },
    ...overrides,
  }
}

async function callMcpTool(name: string, args: Record<string, unknown>, ctx: McpToolContext) {
  const response = await handleJsonRpcMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  }, ctx)
  return response?.result as McpToolResult
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('MCP 402 payment-required error guidance', () => {
  it('guides canceled/unpaid orgs to the org-scoped plans URL without referencing capgo_get_organization_statistics', async () => {
    const ctx = baseContext({
      call: async () => ({
        ok: false,
        status: 402,
        data: {
          error: 'payment_required',
          message: 'Organization subscription is inactive',
          org_id: ORG_A,
        },
        requestId: 'req-402-unpaid',
      }),
    })

    const result = await callMcpTool('capgo_get_app', { appId: APP_ID }, ctx)
    expect(result.isError).toBe(true)
    const body = JSON.parse(result.content[0].text)
    const stepsText = body.how_to_fix.next_steps.join(' ')

    expect(body.how_to_fix.kind).toBe('plan_limit')
    expect(stepsText).toContain(`https://console.capgo.app/settings/organization/plans?oid=${ORG_A}`)
    expect(stepsText).not.toContain('capgo_get_organization_statistics')
    expect(stepsText).toContain('capgo_delete_app')
    expect(stepsText).toContain('capgo_delete_organization')
    expect(stepsText).toContain('capgo_list_api_keys')
    expect(stepsText).toContain('capgo_delete_api_key')
    expect(stepsText).toContain('support@capgo.app')
  })

  it('prefers explicit plans_url from the 402 response when valid', async () => {
    const customUrl = `https://console.capgo.app/settings/organization/plans?oid=${ORG_A}&source=mcp`
    const ctx = baseContext({
      call: async () => ({
        ok: false,
        status: 402,
        data: {
          error: 'subscription_required',
          message: 'Subscription required',
          org_id: ORG_A,
          plans_url: customUrl,
        },
      }),
    })

    const result = await callMcpTool('capgo_get_app', { appId: APP_ID }, ctx)
    const stepsText = JSON.parse(result.content[0].text).how_to_fix.next_steps.join(' ')
    expect(stepsText).toContain(customUrl)
    expect(stepsText).not.toContain('capgo_get_organization_statistics')
  })

  it('guides direct-offer card-required orgs to the trial_card=1 billing URL with 14-day trial copy', async () => {
    for (const extra of [
      { requires_card_for_trial: true },
      { billing_state: 'trial_card_required' },
    ]) {
      const ctx = baseContext({
        call: async () => ({
          ok: false,
          status: 402,
          data: {
            error: 'payment_required',
            message: 'Card required for 14-day free trial',
            org_id: ORG_A,
            ...extra,
          },
        }),
      })

      const result = await callMcpTool('capgo_get_app', { appId: APP_ID }, ctx)
      expect(result.isError).toBe(true)
      const body = JSON.parse(result.content[0].text)
      const stepsText = body.how_to_fix.next_steps.join(' ')

      expect(body.how_to_fix.kind).toBe('plan_limit')
      expect(stepsText).toContain(`https://console.capgo.app/settings/organization/billing?oid=${ORG_A}&trial_card=1`)
      expect(stepsText).toContain('14-day free trial')
      expect(stepsText).toContain('not charged today')
      expect(stepsText).not.toContain('capgo_get_organization_statistics')
      expect(stepsText).toContain('support@capgo.app')
    }
  })

  it('falls back cleanly to the generic plans URL and mentions capgo_list_organizations when org_id is absent', async () => {
    const ctx = baseContext({
      call: async () => ({
        ok: false,
        status: 402,
        data: {
          error: 'need_plan_upgrade',
          message: 'Plan upgrade required',
        },
      }),
    })

    const result = await callMcpTool('capgo_get_app', { appId: APP_ID }, ctx)
    const body = JSON.parse(result.content[0].text)
    const stepsText = body.how_to_fix.next_steps.join(' ')

    expect(body.how_to_fix.kind).toBe('plan_limit')
    expect(stepsText).toContain('https://console.capgo.app/settings/organization/plans')
    expect(stepsText).not.toContain('?oid=')
    expect(stepsText).toContain('capgo_list_organizations')
    expect(stepsText).not.toContain('capgo_get_organization_statistics')
    expect(stepsText).toContain('support@capgo.app')
  })
})

describe('formatMcpBillingNotice', () => {
  it('returns null for paying orgs and usage-credits orgs', () => {
    expect(formatMcpBillingNotice({
      orgId: ORG_A,
      orgCreatedAt: '2026-12-01T00:00:00.000Z',
      trialEndsAt: '2026-12-16T00:00:00.000Z',
      hasPaid: true,
      requiresCardForTrial: false,
      isPaying: true,
      hasCredits: false,
    }, { toolName: 'capgo_get_app', now: NOW_MS })).toBeNull()

    expect(formatMcpBillingNotice({
      orgId: ORG_A,
      orgCreatedAt: '2026-12-01T00:00:00.000Z',
      trialEndsAt: '2026-12-10T00:00:00.000Z',
      hasPaid: false,
      requiresCardForTrial: false,
      isPaying: false,
      hasCredits: true,
    }, { toolName: 'capgo_prepare_bundle_upload', now: NOW_MS })).toBeNull()
  })

  it('formats active free trial notices with exact days left, UTC date, and stronger deploy/build wording', () => {
    const summary = {
      orgId: ORG_A,
      orgCreatedAt: '2026-12-12T12:00:00.000Z',
      trialEndsAt: '2026-12-27T12:00:00.000Z',
      hasPaid: false,
      requiresCardForTrial: false,
      isPaying: false,
      hasCredits: false,
    }

    const deployNotice = formatMcpBillingNotice(summary, {
      toolName: 'capgo_prepare_bundle_upload',
      now: NOW_MS,
    })
    expect(deployNotice).toBe(
      `Billing notice (Free trial — 5 days left, ends 2026-12-27): Tell the user their organization is on a free trial and live updates/builds will pause when it ends unless they pick a plan at https://console.capgo.app/settings/organization/plans?oid=${ORG_A}.`,
    )

    const regularNotice = formatMcpBillingNotice({
      ...summary,
      trialEndsAt: '2026-12-23T06:00:00.000Z',
    }, {
      toolName: 'capgo_get_app',
      now: NOW_MS,
    })
    expect(regularNotice).toContain('Free trial — 1 day left, ends 2026-12-23')
    expect(regularNotice).toContain(`https://console.capgo.app/settings/organization/plans?oid=${ORG_A}`)
    expect(regularNotice).toContain('Remind the user')
  })

  it('formats direct-offer 14-day trial card activation notices (including zero-length trial skew)', () => {
    const notice = formatMcpBillingNotice({
      orgId: ORG_A,
      orgCreatedAt: '2026-12-22T12:00:00.000Z',
      trialEndsAt: '2026-12-22T12:00:05.000Z',
      hasPaid: false,
      requiresCardForTrial: true,
      isPaying: false,
      hasCredits: false,
    }, { toolName: 'capgo_list_organizations', now: NOW_MS })

    expect(notice).toBe(
      `Billing notice (14-day free trial not started): This organization requires a payment card to unlock its 14-day free trial (not charged today). Tell the user to activate it at https://console.capgo.app/settings/organization/billing?oid=${ORG_A}&trial_card=1.`,
    )
  })

  it('formats expired trial / canceled org payment-required notices', () => {
    const notice = formatMcpBillingNotice({
      orgId: ORG_A,
      orgCreatedAt: '2026-11-01T00:00:00.000Z',
      trialEndsAt: '2026-11-16T00:00:00.000Z',
      hasPaid: true,
      requiresCardForTrial: false,
      isPaying: false,
      hasCredits: false,
    }, { toolName: 'capgo_get_organization', now: NOW_MS })

    expect(notice).toBe(
      `Billing notice (Payment required): This organization has no active subscription or trial, so operational actions are blocked. Tell the user to choose a plan or update billing at https://console.capgo.app/settings/organization/plans?oid=${ORG_A}. Cleanup actions (app/org deletion, API key revocation) remain available.`,
    )
  })
})

describe('withBillingNudge integration with MCP protocol & output schemas', () => {
  it('appends content[1] for active free trial while preserving content[0] JSON and structuredContent Zod schema', async () => {
    const appPayload = { app_id: APP_ID, owner_org: ORG_A, name: 'Example App' }
    const trialNotice = formatMcpBillingNotice({
      orgId: ORG_A,
      orgCreatedAt: '2026-12-12T12:00:00.000Z',
      trialEndsAt: '2026-12-27T12:00:00.000Z',
      hasPaid: false,
      requiresCardForTrial: false,
      isPaying: false,
      hasCredits: false,
    }, { toolName: 'capgo_get_app', now: NOW_MS })!

    const ctx = baseContext({
      call: async () => ({ ok: true, status: 200, data: appPayload }),
      getBillingNotice: () => trialNotice,
    })

    const result = await callMcpTool('capgo_get_app', { appId: APP_ID }, ctx)
    expect(result.isError).toBeUndefined()
    expect(result.content).toHaveLength(2)
    expect(JSON.parse(result.content[0].text)).toEqual(appPayload)
    expect(result.content[1]).toEqual({ type: 'text', text: trialNotice })
    expect(MCP_TOOLS_BY_NAME.get('capgo_get_app')!.outputSchema.safeParse(result.structuredContent).success).toBe(true)
  })

  it('appends deploy/build trial notice on capgo_prepare_bundle_upload and preserves output schema', async () => {
    const preparePayload = {
      status: 'ok',
      skipped: true,
      reason: 'VERSION_EXISTS',
      app_id: APP_ID,
      version: '1.0.0',
    }
    const ctx = baseContext({
      call: async () => ({ ok: true, status: 200, data: preparePayload }),
      getBillingNotice: ({ toolName }) => formatMcpBillingNotice({
        orgId: ORG_A,
        orgCreatedAt: '2026-12-12T12:00:00.000Z',
        trialEndsAt: '2026-12-25T12:00:00.000Z',
        hasPaid: false,
        requiresCardForTrial: false,
        isPaying: false,
        hasCredits: false,
      }, { toolName, now: NOW_MS }),
    })

    const result = await callMcpTool('capgo_prepare_bundle_upload', { appId: APP_ID, version: '1.0.0' }, ctx)
    expect(result.isError).toBeUndefined()
    expect(result.content).toHaveLength(2)
    expect(JSON.parse(result.content[0].text)).toEqual(preparePayload)
    expect(result.content[1]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('live updates/builds will pause when it ends'),
    })
    expect(MCP_TOOLS_BY_NAME.get('capgo_prepare_bundle_upload')!.outputSchema.safeParse(result.structuredContent).success).toBe(true)
  })

  it('appends activation and renewal notices on discovery tools (capgo_list_organizations, capgo_get_organization)', async () => {
    const listCtx = baseContext({
      call: async () => ({ ok: true, status: 200, data: [{ id: ORG_A, name: 'Direct Offer Org' }] }),
      getBillingNotice: ({ toolName }) => formatMcpBillingNotice({
        orgId: ORG_A,
        orgCreatedAt: '2026-12-22T11:59:00.000Z',
        trialEndsAt: '2026-12-22T11:59:00.000Z',
        hasPaid: false,
        requiresCardForTrial: true,
        isPaying: false,
        hasCredits: false,
      }, { toolName, now: NOW_MS }),
    })

    const listRes = await callMcpTool('capgo_list_organizations', {}, listCtx)
    expect(listRes.content).toHaveLength(2)
    expect((listRes.content[1] as { text: string }).text).toContain('14-day free trial not started')
    expect((listRes.content[1] as { text: string }).text).toContain(`oid=${ORG_A}&trial_card=1`)

    const getCtx = baseContext({
      call: async () => ({ ok: true, status: 200, data: { id: ORG_B, name: 'Expired Org' } }),
      getBillingNotice: ({ toolName }) => formatMcpBillingNotice({
        orgId: ORG_B,
        orgCreatedAt: '2026-11-01T00:00:00.000Z',
        trialEndsAt: '2026-11-16T00:00:00.000Z',
        hasPaid: false,
        requiresCardForTrial: false,
        isPaying: false,
        hasCredits: false,
      }, { toolName, now: NOW_MS }),
    })

    const getRes = await callMcpTool('capgo_get_organization', { orgId: ORG_B }, getCtx)
    expect(getRes.content).toHaveLength(2)
    expect((getRes.content[1] as { text: string }).text).toContain('Payment required')
    expect((getRes.content[1] as { text: string }).text).toContain(`oid=${ORG_B}`)
  })

  it('appends no second content block for paying or usage-credits orgs', async () => {
    const ctx = baseContext({
      call: async () => ({ ok: true, status: 200, data: { id: ORG_A, name: 'Paid Org' } }),
      getBillingNotice: ({ toolName }) => formatMcpBillingNotice({
        orgId: ORG_A,
        orgCreatedAt: '2026-11-01T00:00:00.000Z',
        trialEndsAt: '2026-11-16T00:00:00.000Z',
        hasPaid: true,
        requiresCardForTrial: false,
        isPaying: true,
        hasCredits: false,
      }, { toolName, now: NOW_MS }),
    })

    const result = await callMcpTool('capgo_get_organization', { orgId: ORG_A }, ctx)
    expect(result.isError).toBeUndefined()
    expect(result.content).toHaveLength(1)
  })

  it('skips appending when existing text plus notice exceeds MAX_RESULT_CHARS', async () => {
    const hugeResult: McpToolResult = {
      content: [{ type: 'text', text: 'a'.repeat(MAX_RESULT_CHARS - 20) }],
      structuredContent: { data: { id: ORG_A } },
    }
    const ctx = baseContext({
      getBillingNotice: () => 'Billing notice that is definitely longer than twenty characters.',
    })

    const updated = await withBillingNudge(hugeResult, 'capgo_get_organization', { orgId: ORG_A }, ctx)
    expect(updated.content).toHaveLength(1)
    expect(updated).toBe(hugeResult)
  })

  it('swallows lookup failures and returns the original tool result unchanged', async () => {
    const ctx = baseContext({
      call: async () => ({ ok: true, status: 200, data: { app_id: APP_ID, owner_org: ORG_A, name: 'Example App' } }),
      getBillingNotice: async () => {
        throw new Error('synthetic billing lookup failure')
      },
    })

    const result = await callMcpTool('capgo_get_app', { appId: APP_ID }, ctx)
    expect(result.isError).toBeUndefined()
    expect(result.content).toHaveLength(1)
    expect(JSON.parse(result.content[0].text)).toMatchObject({ app_id: APP_ID })
  })

  it('skips nudges when ctx.hono is missing or Stripe is not configured', async () => {
    vi.stubEnv('STRIPE_SECRET_KEY', '')
    const noHonoCtx = baseContext({
      call: async () => ({ ok: true, status: 200, data: { id: ORG_A, name: 'Self-hosted Org' } }),
    })
    const noHonoRes = await callMcpTool('capgo_get_organization', { orgId: ORG_A }, noHonoCtx)
    expect(noHonoRes.content).toHaveLength(1)

    vi.stubEnv('STRIPE_SECRET_KEY', 'test')
    const placeholderStripeCtx = baseContext({
      hono: new Context(new Request('https://example.com/mcp')),
      call: async () => ({ ok: true, status: 200, data: { id: ORG_A, name: 'Local Org' } }),
    })
    const placeholderRes = await callMcpTool('capgo_get_organization', { orgId: ORG_A }, placeholderStripeCtx)
    expect(placeholderRes.content).toHaveLength(1)
  })

  it('skips nudges on static public tools even when a notice hook is present', async () => {
    const hook = vi.fn(() => 'Should never be called')
    const ctx = baseContext({ getBillingNotice: hook })

    const whoamiRes = await callMcpTool('capgo_whoami', {}, ctx)
    expect(whoamiRes.content).toHaveLength(1)
    const skillsRes = await callMcpTool('capgo_list_skills', {}, ctx)
    expect(skillsRes.content).toHaveLength(1)
    expect(hook).not.toHaveBeenCalled()
  })
})

describe('extractBillingTargets and RLS/RBAC lookup path', () => {
  it('caps extracted orgs to MAX_BILLING_ORGS and ignores non-org UUID ids', () => {
    const listTargets = extractBillingTargets('capgo_list_organizations', {}, {
      data: [{ id: ORG_A }, { id: ORG_B }, { id: ORG_C }, { id: ORG_D }],
    })
    expect(listTargets.orgIds).toEqual([ORG_A, ORG_B, ORG_C])
    expect(listTargets.orgIds).toHaveLength(MAX_BILLING_ORGS)

    const webhookTargets = extractBillingTargets('capgo_list_webhooks', {}, {
      data: [{ id: ORG_A, name: 'Hook' }],
    })
    expect(webhookTargets.orgIds).toEqual([])

    const completeTargets = extractBillingTargets('capgo_complete_bundle_upload', { upload_token: 'tok' }, {
      data: { app_id: APP_ID, version: '1.0.0' },
    })
    expect(completeTargets).toEqual({ orgIds: [], appIds: [APP_ID] })
  })

  it('enforces org.read_billing permission and resolves appId via appByAppId when Stripe is configured', async () => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_synthetic')
    const hono = new Context(new Request('https://example.com/mcp'))
    hono.set('auth', { userId: '00000000-0000-4000-8000-000000000099', authType: 'apikey', apikey: { key: 'synthetic-key' }, jwt: null } as any)
    vi.spyOn(pgRls, 'authPrincipal').mockReturnValue({ kind: 'apikey', apikey: 'synthetic-key' })
    vi.spyOn(pgRls, 'withRlsContext').mockImplementation(async (_c, _principal, run) => run({} as any, {} as any))
    vi.spyOn(lookups, 'appByAppId').mockReturnValue({
      run: vi.fn(async () => [{ owner_org: ORG_A }]),
    } as any)
    const permSpy = vi.spyOn(rbac, 'checkPermission').mockResolvedValue(false)
    const billingSpy = vi.spyOn(privateQueries.getOnboardingBillingSummary, 'run').mockResolvedValue({
      created_at: '2026-12-12T12:00:00.000Z',
      has_usage_credits: false,
      created_by: '00000000-0000-4000-8000-000000000099',
      stripe_info: {
        provisioned_at: '2026-12-12T12:00:00.000Z',
        status: 'created',
        trial_at: '2099-01-01T00:00:00.000Z',
        paid_at: null,
        canceled_at: null,
        subscription_id: null,
      },
    })
    vi.spyOn(directOffer, 'resolveCardTrialEligibility').mockResolvedValue(false)

    const ctx = baseContext({
      hono,
      call: async () => ({
        ok: true,
        status: 200,
        data: { status: 'ok', skipped: true, reason: 'VERSION_EXISTS', app_id: APP_ID, version: '1.0.0' },
      }),
    })

    // Without org.read_billing, billing state must not be queried or leaked.
    const deniedRes = await callMcpTool('capgo_prepare_bundle_upload', { appId: APP_ID, version: '1.0.0' }, ctx)
    expect(deniedRes.content).toHaveLength(1)
    expect(permSpy).toHaveBeenCalledWith(hono, 'org.read_billing', { orgId: ORG_A })
    expect(billingSpy).not.toHaveBeenCalled()

    // With org.read_billing granted, the trial notice is appended.
    permSpy.mockResolvedValue(true)
    const allowedRes = await callMcpTool('capgo_prepare_bundle_upload', { appId: APP_ID, version: '1.0.0' }, ctx)
    expect(allowedRes.content).toHaveLength(2)
    expect((allowedRes.content[1] as { text: string }).text).toContain('Billing notice (Free trial')
    expect((allowedRes.content[1] as { text: string }).text).toContain(`oid=${ORG_A}`)
  })
})
