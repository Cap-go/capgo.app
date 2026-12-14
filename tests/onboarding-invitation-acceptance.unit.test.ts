// @vitest-environment happy-dom
import type { Json } from '../src/types/database.types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import InvitationPage from '../src/pages/onboarding/invitation.vue'
import { allowsBlankAccountFirstName, allowsBlankAccountLastName } from '../src/utils/onboardingProfile'

const mocks = vi.hoisted(() => ({
  userId: '550e8400-e29b-41d4-a716-446655440000',
  mainStore: {
    user: { id: '550e8400-e29b-41d4-a716-446655440000', first_name: '', last_name: '', onboarding: {} as Json },
  },
  invitation: { gid: '550e8400-e29b-41d4-a716-446655440001', name: 'Example organization', is_invite: true },
  rpc: vi.fn(),
  from: vi.fn(),
  capture: vi.fn(),
  fetchOrganizations: vi.fn(),
  setCurrentOrganization: vi.fn(),
  replace: vi.fn(),
  success: vi.fn(),
  replaceUserOnboardingWithRetry: vi.fn(),
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
  createI18n: () => ({ global: { t: (key: string) => key }, install: () => {} }),
}))
vi.mock('vue-sonner', () => ({ toast: { success: mocks.success } }))
vi.mock('~/stores/main', () => ({ useMainStore: () => mocks.mainStore }))
vi.mock('~/services/userOnboardingWriteQueue', () => ({
  replaceUserOnboardingWithRetry: mocks.replaceUserOnboardingWithRetry,
  serializeUserOnboardingWrite: (_id: string, write: () => unknown) => write(),
}))
vi.mock('~/stores/display', () => ({ useDisplayStore: () => ({}) }))
vi.mock('~/stores/organization', () => ({
  isPendingOrganizationInvite: (org: { is_invite: boolean }) => org.is_invite,
  useOrganizationStore: () => ({
    organizations: [mocks.invitation],
    get hasOrganizations() { return !mocks.invitation.is_invite },
    fetchOrganizations: mocks.fetchOrganizations,
    setCurrentOrganization: mocks.setCurrentOrganization,
  }),
}))
vi.mock('~/services/nativeCompliance', () => ({ isNativeAppStoreContext: () => false }))
vi.mock('~/services/posthog', () => ({ pushEventForUser: mocks.capture }))
vi.mock('~/services/console', () => ({
  getLocalConfig: () => ({ apiHost: 'https://api.capgo.app' }),
  useConsole: () => ({ rpc: mocks.rpc, from: mocks.from }),
}))

let app: ReturnType<typeof createApp> | undefined

async function mountInvitationPage() {
  const container = document.createElement('div')
  app = createApp(InvitationPage)
  app.mount(container)
  await vi.waitFor(() => expect(container.querySelector('[data-test="pending-invite-join"]')).not.toBeNull())
  for (let i = 0; i < 15; i++) {
    await Promise.resolve()
    await nextTick()
  }
  return container
}

async function clickPendingInviteJoin(container: HTMLElement) {
  container.querySelector<HTMLButtonElement>('[data-test="pending-invite-join"]')!.click()
  for (let i = 0; i < 15; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

async function joinInvitation() {
  const container = await mountInvitationPage()
  await clickPendingInviteJoin(container)
  return container
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('useRoute', () => ({ query: {} }))
  vi.stubGlobal('useRouter', () => ({ replace: mocks.replace }))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.invitation.is_invite = true
  mocks.mainStore.user = { id: mocks.userId, first_name: '', last_name: '', onboarding: {} }
  mocks.replaceUserOnboardingWithRetry.mockImplementation(async (_id: string, current: unknown, build: (c: unknown) => unknown) => ({
    status: 'persisted',
    onboarding: build(current),
  }))
  const hiddenMembership = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
  }
  mocks.from.mockReturnValue(hiddenMembership)
  mocks.rpc.mockImplementation(async () => {
    mocks.invitation.is_invite = false
    return { data: 'OK', error: null }
  })
})

afterEach(() => {
  app?.unmount()
  app = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('pending organization invitation acceptance', () => {
  it('joins through the RPC when RLS hides the pending membership row', async () => {
    await joinInvitation()

    expect(mocks.rpc).toHaveBeenCalledWith('accept_invitation_to_org', { org_id: mocks.invitation.gid })
    expect(mocks.from).not.toHaveBeenCalled()
    expect(mocks.setCurrentOrganization).toHaveBeenCalledWith(mocks.invitation.gid)
    expect(mocks.success).toHaveBeenCalledWith('pending-invite-joined')
    expect(mocks.replace).toHaveBeenCalledWith('/dashboard')
    expect(mocks.capture).toHaveBeenCalledWith(
      'organization_membership_invitation_accepted',
      mocks.userId,
      'https://api.capgo.app',
      expect.objectContaining({ pending_invitation_count: 1 }),
    )
  })

  it('records profile_skipped_name_gate on phones before accepting a pending invitation', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1')
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query.includes('pointer: coarse'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }))

    const container = await mountInvitationPage()
    mocks.replaceUserOnboardingWithRetry.mockClear()
    mocks.mainStore.user = { id: mocks.userId, first_name: '', last_name: '', onboarding: {} }
    await clickPendingInviteJoin(container)

    expect(mocks.replaceUserOnboardingWithRetry).toHaveBeenCalledOnce()
    expect(mocks.replaceUserOnboardingWithRetry.mock.invocationCallOrder[0]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[0])
    expect(mocks.mainStore.user.onboarding).toEqual(expect.objectContaining({ profile_skipped_name_gate: true }))
    expect(allowsBlankAccountFirstName(mocks.mainStore.user)).toBe(true)
    expect(allowsBlankAccountLastName(mocks.mainStore.user)).toBe(true)
    expect(mocks.rpc).toHaveBeenCalledWith('accept_invitation_to_org', { org_id: mocks.invitation.gid })
  })

  it('awaits persisting profile_skipped_name_gate on accept if the mount write failed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1')
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query.includes('pointer: coarse'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }))
    let resolveAcceptWrite!: () => void
    mocks.replaceUserOnboardingWithRetry
      .mockRejectedValueOnce(new Error('transient mount failure'))
      .mockImplementationOnce((_id: string, current: unknown, build: (c: unknown) => Json) => new Promise((resolve) => {
        resolveAcceptWrite = () => resolve({ status: 'persisted', onboarding: build(current) })
      }))

    const container = await mountInvitationPage()
    await vi.waitFor(() => expect(mocks.replaceUserOnboardingWithRetry).toHaveBeenCalledTimes(1))

    await clickPendingInviteJoin(container)
    await vi.waitFor(() => expect(mocks.replaceUserOnboardingWithRetry).toHaveBeenCalledTimes(2))
    expect(mocks.rpc).not.toHaveBeenCalled()

    resolveAcceptWrite()
    await vi.waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('accept_invitation_to_org', { org_id: mocks.invitation.gid }))
    expect(allowsBlankAccountFirstName(mocks.mainStore.user)).toBe(true)
    expect(allowsBlankAccountLastName(mocks.mainStore.user)).toBe(true)
  })

  it.each([
    { label: 'error status', setup: () => mocks.replaceUserOnboardingWithRetry.mockResolvedValue({ status: 'error' }) },
    { label: 'conflict status', setup: () => mocks.replaceUserOnboardingWithRetry.mockResolvedValue({ status: 'conflict' }) },
    { label: 'thrown error', setup: () => mocks.replaceUserOnboardingWithRetry.mockRejectedValue(new Error('network down')) },
  ])('keeps invitation retryable when persisting profile_skipped_name_gate fails with $label', async ({ setup }) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1')
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query.includes('pointer: coarse'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }))
    setup()

    const container = await joinInvitation()

    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(mocks.success).not.toHaveBeenCalled()
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(container.textContent).toContain('pending-invite-join-failed')
    expect(container.querySelector<HTMLButtonElement>('[data-test="pending-invite-join"]')?.disabled).toBe(false)
  })

  it.each([
    { data: 'NO_INVITE', error: null },
    { data: null, error: new Error('Acceptance failed') },
  ])('keeps the invitation pending when the RPC rejects acceptance: %j', async (response) => {
    mocks.rpc.mockResolvedValue(response)
    const container = await joinInvitation()

    expect(mocks.rpc).toHaveBeenCalledOnce()
    expect(mocks.success).not.toHaveBeenCalled()
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(container.textContent).toContain('pending-invite-join-failed')
    expect(mocks.capture.mock.calls.map(call => call[0])).toContain('organization_membership_invitation_failed')
    expect(mocks.capture.mock.calls.map(call => call[0])).not.toContain('organization_membership_invitation_accepted')
  })
})
