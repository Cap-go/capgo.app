// @vitest-environment happy-dom
import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'

const mocks = vi.hoisted(() => ({
  invokeCapgoApi: vi.fn(),
  getCapgoApiErrorCode: vi.fn(),
  resolveCliKeyEligibility: vi.fn(),
  awaitInitialLoad: vi.fn(),
}))

const route = reactive<{ query: Record<string, string | undefined> }>({
  query: {},
})

vi.mock('vue-router', () => ({
  useRoute: () => route,
}))

vi.mock('~/services/capgoApi', () => ({
  invokeCapgoApi: mocks.invokeCapgoApi,
  getCapgoApiErrorCode: mocks.getCapgoApiErrorCode,
}))

vi.mock('~/services/cliLogin', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/cliLogin.ts')>()
  return {
    ...actual,
    createCliLoginKeyDependencies: vi.fn(() => ({})),
    resolveCliKeyEligibility: mocks.resolveCliKeyEligibility,
  }
})

vi.mock('~/services/console', () => ({
  useConsole: () => ({}),
}))

vi.mock('~/stores/main', () => ({
  useMainStore: () => ({ user: { id: 'user-1' }, auth: { id: 'user-1' } }),
}))

vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => ({
    organizations: [],
    awaitInitialLoad: mocks.awaitInitialLoad,
  }),
}))

const { default: OAuthAuthorizePage } = await import('../src/pages/oauth/authorize.vue')
const { default: AgentClaimPage } = await import('../src/pages/agent/claim.vue')

let app: App | undefined

async function settle() {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

const eligibleOrg = {
  'gid': 'org-1',
  'name': 'Demo Org',
  'role': 'owner',
  'is_invite': false,
  'enforcing_2fa': false,
  '2fa_has_access': true,
  'password_policy_config': null,
  'password_has_access': true,
  'enforce_hashed_api_keys': false,
  'require_apikey_expiration': false,
  'max_apikey_expiration_days': null,
}

function mountComponent(component: any) {
  document.body.innerHTML = '<div id="app"></div>'
  app = createApp(component)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.mount('#app')
}

describe('oauth authorize and agent claim safeguards', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    route.query = {}
    mocks.awaitInitialLoad.mockResolvedValue(true)
    mocks.getCapgoApiErrorCode.mockResolvedValue(null)
    mocks.resolveCliKeyEligibility.mockResolvedValue({
      eligible: [eligibleOrg],
      skippedOrganizations: [],
    })
  })

  afterEach(() => {
    app?.unmount()
    app = undefined
    document.body.innerHTML = ''
  })

  it('deletes the newly created API key when private/mcp_oauth/approve returns an error or throws', async () => {
    const reqUuid = '11111111-2222-3333-4444-555555555555'
    route.query = { request: reqUuid }

    mocks.invokeCapgoApi
      .mockResolvedValueOnce({
        data: {
          request: reqUuid,
          client_id: 'client-1',
          client_name: 'Example MCP',
          redirect_host: 'example.com',
          expires_at: '2026-12-31T00:00:00Z',
        },
        error: null,
      })
      .mockResolvedValueOnce({ data: { id: 777, key: 'capgo_secret_1' }, error: null }) // POST apikey
      .mockResolvedValueOnce({ data: null, error: new Error('approve failed') }) // POST approve
      .mockResolvedValueOnce({ data: null, error: null }) // DELETE apikey/777

    mountComponent(OAuthAuthorizePage)
    await settle()

    document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle()

    expect(mocks.invokeCapgoApi).toHaveBeenCalledWith('apikey/777', expect.objectContaining({ method: 'DELETE' }))
    expect(document.body.textContent).toContain(messages['mcp-oauth-error'])

    // Also verify cleanup when approve throws an exception.
    app?.unmount()
    app = undefined
    vi.clearAllMocks()
    mocks.awaitInitialLoad.mockResolvedValue(true)
    mocks.resolveCliKeyEligibility.mockResolvedValue({ eligible: [eligibleOrg], skippedOrganizations: [] })
    mocks.invokeCapgoApi
      .mockResolvedValueOnce({
        data: {
          request: reqUuid,
          client_id: 'client-1',
          client_name: 'Example MCP',
          redirect_host: 'example.com',
          expires_at: '2026-12-31T00:00:00Z',
        },
        error: null,
      })
      .mockResolvedValueOnce({ data: { id: 888, key: 'capgo_secret_2' }, error: null })
      .mockRejectedValueOnce(new Error('network drop'))
      .mockResolvedValueOnce({ data: null, error: null })

    mountComponent(OAuthAuthorizePage)
    await settle()

    document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await settle()

    expect(mocks.invokeCapgoApi).toHaveBeenCalledWith('apikey/888', expect.objectContaining({ method: 'DELETE' }))
    expect(document.body.textContent).toContain(messages['mcp-oauth-error'])
  })

  it('guards deny in oauth/authorize empty state without flashing form and recovers from thrown errors', async () => {
    const reqUuid = '11111111-2222-3333-4444-555555555555'
    route.query = { request: reqUuid }
    mocks.resolveCliKeyEligibility.mockResolvedValue({ eligible: [], skippedOrganizations: [] })

    let rejectDeny!: (err: unknown) => void
    mocks.invokeCapgoApi
      .mockResolvedValueOnce({
        data: {
          request: reqUuid,
          client_id: 'client-1',
          client_name: 'Example MCP',
          redirect_host: 'example.com',
          expires_at: '2026-12-31T00:00:00Z',
        },
        error: null,
      })
      .mockImplementationOnce(() => new Promise((_resolve, reject) => {
        rejectDeny = reject
      }))

    mountComponent(OAuthAuthorizePage)
    await settle()

    const denyBtn = document.querySelector<HTMLButtonElement>('button')!
    denyBtn.click()
    denyBtn.click()
    await nextTick()

    // Still in empty state (no form flashed) and deny button is disabled while in flight.
    expect(document.querySelector('form')).toBeNull()
    expect(denyBtn.disabled).toBe(true)
    expect(mocks.invokeCapgoApi.mock.calls.filter(([path]) => path === 'private/mcp_oauth/deny')).toHaveLength(1)

    rejectDeny(new Error('deny network failure'))
    await settle()
    expect(document.body.textContent).toContain(messages['mcp-oauth-error'])
  })

  it('guards deny in agent/claim empty and ready states and handles thrown errors cleanly', async () => {
    const token = 'abcdefghijklmnopqrstuvwx'
    route.query = { claim_attempt_token: token }
    mocks.resolveCliKeyEligibility.mockResolvedValue({ eligible: [], skippedOrganizations: [] })

    let rejectDeny!: (err: unknown) => void
    mocks.invokeCapgoApi
      .mockResolvedValueOnce({
        data: {
          registration_id: 'reg-1',
          login_hint: 'user@example.com',
          email_matches: true,
          expires_at: '2026-12-31T00:00:00Z',
        },
        error: null,
      })
      .mockImplementationOnce(() => new Promise((_resolve, reject) => {
        rejectDeny = reject
      }))

    mountComponent(AgentClaimPage)
    await settle()

    const denyBtn = document.querySelector<HTMLButtonElement>('button')!
    denyBtn.click()
    denyBtn.click()
    await nextTick()

    expect(document.querySelector('form')).toBeNull()
    expect(denyBtn.disabled).toBe(true)
    expect(mocks.invokeCapgoApi.mock.calls.filter(([path]) => path === 'private/agent_identity/deny')).toHaveLength(1)

    rejectDeny(new Error('network error'))
    await settle()
    expect(document.body.textContent).toContain(messages['agent-claim-error'])

    // In ready state, clicking Deny disables both Deny and Allow while in flight.
    app?.unmount()
    app = undefined
    vi.clearAllMocks()
    mocks.awaitInitialLoad.mockResolvedValue(true)
    mocks.resolveCliKeyEligibility.mockResolvedValue({ eligible: [eligibleOrg], skippedOrganizations: [] })
    let resolveDeny!: (value: unknown) => void
    mocks.invokeCapgoApi
      .mockResolvedValueOnce({
        data: {
          registration_id: 'reg-1',
          login_hint: 'user@example.com',
          email_matches: true,
          expires_at: '2026-12-31T00:00:00Z',
        },
        error: null,
      })
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveDeny = resolve
      }))

    mountComponent(AgentClaimPage)
    await settle()

    const formDenyBtn = document.querySelector<HTMLButtonElement>('form button[type="button"]')!
    const formAllowBtn = document.querySelector<HTMLButtonElement>('form button[type="submit"]')!
    formDenyBtn.click()
    await nextTick()
    expect(formDenyBtn.disabled).toBe(true)
    expect(formAllowBtn.disabled).toBe(true)

    resolveDeny({ error: null })
    await settle()
    expect(document.body.textContent).toContain(messages['agent-claim-denied'])
  })
})
