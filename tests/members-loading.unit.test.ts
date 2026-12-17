// @vitest-environment happy-dom
import { createPinia, defineStore } from 'pinia'
import { expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import DataTable from '../src/components/DataTable.vue'
import { useOrganizationStore } from '~/stores/organization'
import Members from '../src/pages/settings/organization/Members.vue'

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), sso: vi.fn() }))
vi.mock('vue-router', () => ({ useRouter: () => ({}), useRoute: () => ({}) }))
vi.mock('~/services/console', () => ({ useConsole: () => ({ rpc: mocks.rpc }) }))
vi.mock('~/services/runtimeConfig', () => ({ getRuntimeConfig: () => ({ captchaKey: '' }) }))
vi.mock('~/services/permissions', () => ({ checkPermissions: async () => false }))
vi.mock('~/services/ssoManaged', () => ({ fetchSsoManagedAccess: mocks.sso }))
vi.mock('~/services/storage', () => ({ getImmediateImageUrl: () => '' }))
vi.mock('~/stores/main', () => ({ useMainStore: () => ({ user: { id: 'viewer' } }) }))
vi.mock('~/stores/organization', () => ({
  useOrganizationStore: defineStore('members-test', {
    state: () => ({ currentOrganization: { gid: 'example' }, currentRole: 'org_member' }),
  }),
  getRbacRoleI18nKey: () => 'role-org-member',
  isAdminRole: () => false,
}))

async function withMembers(check: (host: HTMLElement) => Promise<void>) {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.stubGlobal('useRouter', () => ({}))
  vi.stubGlobal('useDisplayStore', () => ({}))
  const rows = ['first', 'second'].map(user => ({ user_id: user, email: `${user}@example.com`, role_name: 'org_member' }))
  mocks.rpc.mockResolvedValue({ data: rows })
  mocks.sso.mockResolvedValue(new Map())
  const app = createApp(Members)
  app.use(createPinia())
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.component('DataTable', DataTable)
  const host = document.createElement('div')
  try {
    app.mount(host)
    await vi.advanceTimersByTimeAsync(2100)
    await check(host)
  }
  finally {
    app.unmount()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
}

it('loads members once, filters locally and refreshes both reads on explicit reload', async () => {
  await withMembers(async (host) => {
    expect(host.querySelectorAll('tbody tr')).toHaveLength(2)
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
    expect(host.querySelectorAll('tbody button')).toHaveLength(0)
    const input = host.querySelector<HTMLInputElement>('input[placeholder]')!
    input.value = 'first'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(2100)
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1)
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
    expect(mocks.sso).toHaveBeenCalledTimes(1)
    host.querySelector<HTMLButtonElement>('[aria-label="Reload"]')!.click()
    await vi.advanceTimersByTimeAsync(2100)
    expect(mocks.rpc).toHaveBeenCalledTimes(2)
    expect(mocks.sso).toHaveBeenCalledTimes(2)
  })
})

it('discards a late refresh after switching organizations and returning', async () => {
  await withMembers(async (host) => {
    const store = useOrganizationStore()
    let finish!: () => void
    mocks.rpc.mockReturnValueOnce(new Promise((resolve) => {
      finish = () => resolve({ data: [] })
    }))
    host.querySelector<HTMLButtonElement>('[aria-label="Reload"]')!.click()
    await vi.advanceTimersByTimeAsync(1)
    store.currentOrganization!.gid = 'other'
    await vi.advanceTimersByTimeAsync(1)
    store.currentOrganization!.gid = 'example'
    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.rpc).toHaveBeenCalledTimes(4)
    finish()
    await vi.advanceTimersByTimeAsync(1)
    expect(host.querySelectorAll('tbody tr')).toHaveLength(2)
  })
})
