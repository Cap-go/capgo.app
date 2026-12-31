// @vitest-environment happy-dom
import type { App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import AccountPage from '../src/pages/settings/account/index.vue'
import { useDialogV2Store } from '../src/stores/dialogv2'

const mocks = vi.hoisted(() => ({
  main: {
    auth: { id: 'account-deletion-user', email: 'account-deletion@example.com' },
    user: undefined,
    plans: [] as Array<{ name: string }>,
    // Accounts without organizations never fetch dashboard statistics.
    awaitInitialLoad: vi.fn(() => new Promise(() => {})),
  },
  organization: {
    organizations: [] as Array<{ gid: string, name: string, role: string }>,
    awaitInitialLoad: vi.fn(),
  },
  verification: vi.fn(),
  push: vi.fn(),
  rpc: vi.fn(),
  isPayingOrg: vi.fn(),
  getCurrentPlanNameOrg: vi.fn(),
}))

vi.mock('~/stores/main', () => ({ useMainStore: () => mocks.main }))
vi.mock('~/stores/display', () => ({ useDisplayStore: () => ({}) }))
vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => mocks.organization,
  isSuperAdminRole: (role: string) => role === 'org_super_admin',
}))
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ push: mocks.push }),
}))
vi.mock('~/services/emailOtp', () => ({ getRecentEmailOtpVerification: mocks.verification }))
vi.mock('~/services/console', () => ({
  useConsole: () => ({ rpc: mocks.rpc }),
  isPayingOrg: (...args: unknown[]) => mocks.isPayingOrg(...args),
  getCurrentPlanNameOrg: (...args: unknown[]) => mocks.getCurrentPlanNameOrg(...args),
}))
vi.mock('~/services/photos', () => ({ pickPhoto: vi.fn(), takePhoto: vi.fn() }))
vi.mock('~/components/dashboard/GitHubProfileDialog.vue', () => ({ default: { render: () => null } }))

let app: App | undefined

async function settle() {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

async function clickDeleteAccount() {
  const pinia = createPinia()
  setActivePinia(pinia)
  document.body.innerHTML = '<div id="account-page"></div><div id="dialog-v2-content"></div>'
  app = createApp(AccountPage)
  app.use(pinia)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.component('Spinner', { render: () => h('span') })
  app.component('LangSelector', { render: () => h('span') })
  app.mount('#account-page')
  await settle()
  const button = Array.from(document.querySelectorAll('button'))
    .find(button => button.textContent?.trim() === messages['delete-account'])!
  button.click()
  await settle()
  return useDialogV2Store()
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.main.plans = []
  mocks.organization.organizations = []
  mocks.organization.awaitInitialLoad.mockResolvedValue(true)
  mocks.verification.mockResolvedValue({ isVerified: true })
  mocks.rpc.mockResolvedValue({ data: [{ role_name: 'org_super_admin', is_invite: false, is_tmp: false }], error: null })
  mocks.isPayingOrg.mockResolvedValue(false)
  mocks.getCurrentPlanNameOrg.mockResolvedValue('Maker')
})

afterEach(() => {
  app?.unmount()
  app = undefined
  document.body.innerHTML = ''
})

describe('account deletion from settings', () => {
  it('opens the confirmation without dashboard statistics for an account with no organizations', async () => {
    const dialog = await clickDeleteAccount()

    expect(mocks.verification).toHaveBeenCalledWith(expect.anything(), mocks.main.auth.id)
    expect(dialog.showDialog).toBe(true)
    expect(dialog.dialogOptions.id).toBe('delete-account-confirm')
    expect(document.querySelector('#delete-account-password')).not.toBeNull()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('waits for organizations and preserves the organization deletion warning', async () => {
    let finishLoading!: (value: boolean) => void
    mocks.organization.awaitInitialLoad.mockReturnValue(new Promise<boolean>((resolve) => {
      finishLoading = resolve
    }))
    const dialog = await clickDeleteAccount()
    expect(dialog.showDialog).toBe(false)

    mocks.organization.organizations = [{ gid: 'deletion-test-org', name: 'Deletion test organization', role: 'org_super_admin' }]
    finishLoading(true)
    await settle()

    expect(mocks.rpc).toHaveBeenCalledWith('get_org_members_rbac', { p_org_id: 'deletion-test-org' })
    expect(dialog.dialogOptions.id).toBe('delete-account-warning-orgs')
    expect(document.body.textContent).toContain('Deletion test organization')
  })

  it('still requires recent email verification before opening a deletion dialog', async () => {
    mocks.verification.mockResolvedValue({ isVerified: false })
    const dialog = await clickDeleteAccount()

    expect(dialog.showDialog).toBe(false)
    expect(mocks.push).toHaveBeenCalledWith({
      path: '/resend_email',
      query: { reason: 'email_not_verified', return_to: '/settings/account', purpose: 'delete_account' },
    })
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('checks organization impact concurrently with bounded parallelism and deterministic order', async () => {
    mocks.main.plans = [{ name: 'Pro' }, { name: 'Scale' }]
    mocks.organization.organizations = [
      ...Array.from({ length: 20 }, (_, i) => ({
        gid: `org-${i}`,
        name: `Org ${i}`,
        role: i % 5 === 4 ? 'org_member' : 'org_super_admin',
      })),
    ]

    let active = 0
    let maxActive = 0
    const pendingByOrg = new Map<string, () => void>()

    mocks.rpc.mockImplementation((_fn: string, params: { p_org_id: string }) => {
      active++
      maxActive = Math.max(maxActive, active)
      return new Promise((resolve) => {
        pendingByOrg.set(params.p_org_id, () => {
          active--
          // Even-indexed super-admin orgs have only 1 super admin; odd ones have 2.
          const index = Number(params.p_org_id.replace('org-', ''))
          const members = index % 2 === 0
            ? [{ role_name: 'org_super_admin', is_invite: false, is_tmp: false }]
            : [
                { role_name: 'org_super_admin', is_invite: false, is_tmp: false },
                { role_name: 'org_super_admin', is_invite: false, is_tmp: false },
              ]
          resolve({ data: members, error: null })
        })
      })
    })
    mocks.isPayingOrg.mockImplementation(async (orgId: string) => Number(orgId.replace('org-', '')) % 4 === 0)
    mocks.getCurrentPlanNameOrg.mockImplementation(async (orgId: string) => Number(orgId.replace('org-', '')) % 8 === 0 ? 'Pro' : 'Scale')

    const dialog = await clickDeleteAccount()
    expect(dialog.showDialog).toBe(false)
    // 16 super-admin orgs exist; bounded concurrency (12) runs 12 immediately without exceeding the cap.
    expect(maxActive).toBe(12)
    expect(pendingByOrg.size).toBe(12)

    // Resolve all RPCs in reverse order to prove output order stays deterministic.
    while (pendingByOrg.size > 0) {
      const keys = [...pendingByOrg.keys()].reverse()
      for (const key of keys) {
        const resolve = pendingByOrg.get(key)
        pendingByOrg.delete(key)
        resolve?.()
      }
      await settle()
    }

    expect(maxActive).toBeLessThanOrEqual(12)
    expect(dialog.showDialog).toBe(true)
    expect(dialog.dialogOptions.id).toBe('delete-account-warning-orgs')

    const renderedOrgNames = Array.from(document.querySelectorAll('#dialog-v2-content li span.font-medium'))
      .map(node => node.textContent?.trim())
    expect(renderedOrgNames).toEqual(['Org 0', 'Org 2', 'Org 6', 'Org 8', 'Org 10', 'Org 12', 'Org 16', 'Org 18'])

    // Advance past the org deletion warning to inspect paid organizations ordering.
    dialog.closeDialog({ text: messages['understand-and-continue'], role: 'danger' })
    await settle()
    expect(dialog.dialogOptions.id).toBe('delete-account-warning-paid')
    const renderedPaidNames = Array.from(document.querySelectorAll('#dialog-v2-content li span.font-medium'))
      .map(node => node.textContent?.trim())
    expect(renderedPaidNames).toEqual(['Org 0', 'Org 8', 'Org 12', 'Org 16'])
  })

  it('isolates per-org RPC and payment lookup errors without dropping healthy organizations', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.main.plans = [{ name: 'Pro' }]
    mocks.organization.organizations = [
      { gid: 'org-rpc-error', name: 'RPC Error Org', role: 'org_super_admin' },
      { gid: 'org-rpc-throw', name: 'RPC Throw Org', role: 'org_super_admin' },
      { gid: 'org-pay-throw', name: 'Pay Throw Org', role: 'org_super_admin' },
      { gid: 'org-ok-paid', name: 'Healthy Paid Org', role: 'org_super_admin' },
    ]

    mocks.rpc.mockImplementation(async (_fn: string, params: { p_org_id: string }) => {
      if (params.p_org_id === 'org-rpc-error')
        return { data: null, error: { message: 'rpc failed' } }
      if (params.p_org_id === 'org-rpc-throw')
        throw new Error('network down')
      return { data: [{ role_name: 'org_super_admin', is_invite: false, is_tmp: false }], error: null }
    })
    mocks.isPayingOrg.mockImplementation(async (orgId: string) => {
      if (orgId === 'org-pay-throw')
        throw new Error('billing unavailable')
      return orgId === 'org-ok-paid'
    })
    mocks.getCurrentPlanNameOrg.mockResolvedValue('Pro')

    const dialog = await clickDeleteAccount()

    expect(dialog.dialogOptions.id).toBe('delete-account-warning-orgs')
    const renderedOrgNames = Array.from(document.querySelectorAll('#dialog-v2-content li span.font-medium'))
      .map(node => node.textContent?.trim())
    expect(renderedOrgNames).toEqual(['Pay Throw Org', 'Healthy Paid Org'])

    dialog.closeDialog({ text: messages['understand-and-continue'], role: 'danger' })
    await settle()
    expect(dialog.dialogOptions.id).toBe('delete-account-warning-paid')
    const renderedPaidNames = Array.from(document.querySelectorAll('#dialog-v2-content li span.font-medium'))
      .map(node => node.textContent?.trim())
    expect(renderedPaidNames).toEqual(['Healthy Paid Org'])
    expect(errorSpy).toHaveBeenCalledTimes(3)
    errorSpy.mockRestore()
  })

  it('aborts remaining organization impact checks and skips dialogs on unmount', async () => {
    mocks.organization.organizations = Array.from({ length: 16 }, (_, i) => ({
      gid: `org-${i}`,
      name: `Org ${i}`,
      role: 'org_super_admin',
    }))

    const abortedSignals: AbortSignal[] = []
    const resolvers: Array<() => void> = []
    mocks.rpc.mockImplementation(() => {
      const promise = new Promise((resolve) => {
        resolvers.push(() => resolve({ data: [{ role_name: 'org_super_admin', is_invite: false, is_tmp: false }], error: null }))
      }) as Promise<unknown> & { abortSignal: (signal: AbortSignal) => unknown }
      promise.abortSignal = (signal: AbortSignal) => {
        abortedSignals.push(signal)
        return promise
      }
      return promise
    })

    const dialog = await clickDeleteAccount()
    expect(mocks.rpc).toHaveBeenCalledTimes(12)
    expect(abortedSignals).toHaveLength(12)
    expect(abortedSignals[0]?.aborted).toBe(false)

    app?.unmount()
    app = undefined
    expect(abortedSignals[0]?.aborted).toBe(true)

    for (const resolve of resolvers)
      resolve()
    await settle()

    // Remaining 4 queued orgs must never start after unmount, and no dialog opens.
    expect(mocks.rpc).toHaveBeenCalledTimes(12)
    expect(mocks.isPayingOrg).not.toHaveBeenCalled()
    expect(dialog.showDialog).toBe(false)
  })
})
