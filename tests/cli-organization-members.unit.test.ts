import { beforeEach, describe, expect, it, vi } from 'vitest'
import { listMembersInternal } from '../cli/src/organization/members'

const api = vi.hoisted(() => ({
  invokeCapgoCliApi: vi.fn(),
  fetchCliOrganization: vi.fn(),
  fetchCliMembers2faStatus: vi.fn(),
  fetchCliMembersPasswordPolicyStatus: vi.fn(),
}))

vi.mock('../cli/src/api/update', () => ({ checkAlerts: vi.fn() }))
vi.mock('../cli/src/api/preflight', () => ({ runCliPreflight: vi.fn() }))
vi.mock('../cli/src/analytics/track', () => ({ trackEvent: vi.fn() }))
vi.mock('../cli/src/utils', () => ({
  ...api,
  createCapgoClient: vi.fn(),
  formatError: (error: Error) => error.message,
}))

const active = { uid: 'b', email: 'active@example.com', role: 'org_admin', is_tmp: false }
const invited = { uid: 'a', email: 'invited@example.com', role: 'org_member', is_tmp: true }
const missing = { uid: 'c', email: 'missing@example.com', role: 'org_member', is_tmp: false }
const list = () => listMembersInternal('org', { apikey: 'test-key' }, true)

beforeEach(() => {
  vi.clearAllMocks()
  api.invokeCapgoCliApi.mockResolvedValue({ data: [active, invited, missing], error: null })
  api.fetchCliOrganization.mockResolvedValue({ password_policy_config: { enabled: true } })
  api.fetchCliMembers2faStatus.mockResolvedValue([
    { 'user_id': 'a', '2fa_enabled': true },
    { 'user_id': 'b', '2fa_enabled': false },
    { 'user_id': 'b', '2fa_enabled': true },
    { 'user_id': 'a', '2fa_enabled': false },
  ])
  api.fetchCliMembersPasswordPolicyStatus.mockResolvedValue([
    { user_id: 'b', password_policy_compliant: true },
    { user_id: 'a', password_policy_compliant: false },
    { user_id: 'a', password_policy_compliant: true },
    { user_id: 'b', password_policy_compliant: false },
  ])
})

describe('listMembersInternal', () => {
  it('keeps member order and the first status for each user, including invitations', async () => {
    expect(await list()).toEqual([
      { ...active, has_2fa: false, password_policy_compliant: true },
      { ...invited, has_2fa: true, password_policy_compliant: false },
      { ...missing, has_2fa: false, password_policy_compliant: false },
    ])
    for (const request of Object.values(api))
      expect(request).toHaveBeenCalledOnce()
  })

  it('skips the password status request when the policy is disabled', async () => {
    api.fetchCliOrganization.mockResolvedValue({ password_policy_config: { enabled: false } })
    const rows = await list()
    expect(rows.every(row => !row.password_policy_compliant)).toBe(true)
    expect(rows[1].has_2fa).toBe(true)
    expect(api.fetchCliMembersPasswordPolicyStatus).not.toHaveBeenCalled()
  })

  it('keeps password results when 2FA status is unavailable', async () => {
    api.fetchCliMembers2faStatus.mockRejectedValue(new Error('NO_RIGHTS'))
    const rows = await list()
    expect(rows.every(row => !row.has_2fa)).toBe(true)
    expect(rows[0].password_policy_compliant).toBe(true)
  })

  it('keeps 2FA results when password status is unavailable', async () => {
    api.fetchCliMembersPasswordPolicyStatus.mockRejectedValue(new Error('offline'))
    const rows = await list()
    expect(rows.every(row => !row.password_policy_compliant)).toBe(true)
    expect(rows[1].has_2fa).toBe(true)
  })

  it('propagates member lookup errors before requesting password status', async () => {
    api.invokeCapgoCliApi.mockResolvedValue({ data: null, error: new Error('offline') })
    await expect(list()).rejects.toThrow('Cannot get organization members: offline')
    expect(api.fetchCliMembersPasswordPolicyStatus).not.toHaveBeenCalled()
  })
})
