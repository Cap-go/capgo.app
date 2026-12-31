// @vitest-environment happy-dom

import { PiniaColada } from '@pinia/colada'
import { createPinia, defineStore } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter } from 'vue-router'
import Apps from '../src/pages/apps.vue'

const rpc = vi.hoisted(() => vi.fn(async () => ({ data: [], error: null })))
vi.mock('~/services/console', () => ({ useConsole: () => ({ rpc }) }))
vi.mock('~/services/permissions', () => ({ checkPermissions: async () => true }))
vi.mock('~/services/storage', () => ({ createSignedImageUrl: vi.fn(), resolveImagePath: vi.fn() }))
vi.mock('~/stores/main', () => ({ useMainStore: () => ({ auth: { id: 'user-1' } }) }))
vi.mock('~/stores/display', () => ({ useDisplayStore: () => ({}) }))
vi.mock('~/stores/organization', () => ({ useOrganizationStore: () => useOrg() }))

const useOrg = defineStore('test-org', {
  state: () => ({ currentOrganization: { gid: '', enforcing_2fa: true, '2fa_has_access': false } }),
})

afterEach(() => {
  vi.clearAllMocks()
})

it.each(['/apps', '/apps/'])('fetches the matched list at %s only after organization access is available', async (path) => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/apps', name: '/apps', component: Apps }],
  })
  await router.push(path)
  const pinia = createPinia()
  const app = createApp({ ...Apps, render: () => null })
  app.use(pinia).use(PiniaColada).use(router).use(createI18n({ legacy: false, messages: { en: { apps: 'Apps' } }, locale: 'en' }))
  app.mount(document.createElement('div'))
  try {
    const org = useOrg(pinia).currentOrganization
    await nextTick()
    expect(rpc).not.toHaveBeenCalled()
    org.gid = 'org-1'
    await nextTick()
    expect(rpc).not.toHaveBeenCalled()
    org['2fa_has_access'] = true
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledWith('get_org_apps_with_last_upload', expect.objectContaining({ p_org_id: 'org-1' })))
    expect(rpc).toHaveBeenCalledOnce()
  }
  finally {
    app.unmount()
  }
})
