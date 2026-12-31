// @vitest-environment happy-dom
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createApp, nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter } from 'vue-router'
import GettingStartedNav from '../src/components/dashboard/GettingStartedNav.vue'

const catalog = ref<{ app_id: string, onboarding: unknown }[]>([])

vi.mock('~/services/console', () => ({ useConsole: () => ({}) }))
vi.mock('~/services/imageCache', () => ({ getCachedImageSrc: vi.fn() }))
vi.mock('~/stores/main', () => ({ useMainStore: () => ({ user: { id: 'demo' } }) }))
vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => ({
    currentOrganization: { gid: 'demo' },
    getAppsByOrgId: () => catalog.value,
    getFreshOrgApps: () => catalog.value,
    awaitInitialLoad: async () => {},
  }),
}))

const early = '2026-01-01T00:00:00Z'
const late = '2026-02-01T00:00:00Z'

function shipping(appId: string, features: Record<string, unknown>, cicd = {}) {
  return {
    app_id: appId,
    onboarding: { getting_started_dismissed_at: early, setup: { outcome: 'completed' }, features, cicd },
  }
}

function mountNav() {
  const host = document.createElement('div')
  const app = createApp(GettingStartedNav)
  app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: '/:pathMatch(.*)*', component: {} }] }))
  app.use(createI18n({ legacy: false, locale: 'en', missingWarn: false }))
  app.component('Spinner', { render: () => null })
  app.mount(host)
  onTestFinished(() => {
    app.unmount()
    catalog.value = []
  })
  return () => Array.from(host.querySelectorAll('[data-test="cicd-nav-link"]'), link => link.getAttribute('href')?.split('/')[2])
}

describe('CI/CD reminders in GettingStartedNav', () => {
  it('keeps catalog order for ties at the cutoff and reranks on refresh', async () => {
    catalog.value = [
      shipping('unknown', { future: { last_used_at: late } }),
      shipping('zulu', { ota: { succeeded_at: early } }),
      shipping('alpha', { builder: { succeeded_at: early } }),
      shipping('beta', { ota: { last_used_at: early } }),
      shipping('recent', { ota: { succeeded_at: early }, builder: { last_used_at: late } }),
      shipping('hidden', { ota: { succeeded_at: late } }, { dismissed_at: late }),
      { app_id: 'new', onboarding: {} },
    ]
    const links = mountNav()
    expect(links()).toEqual(['recent', 'zulu', 'alpha'])

    catalog.value[3].onboarding = shipping('beta', { ota: { last_used_at: late } }).onboarding
    await nextTick()
    expect(links()).toEqual(['beta', 'recent', 'zulu'])

    catalog.value[4].onboarding = shipping('recent', {}, { builder_detected_at: late }).onboarding
    await nextTick()
    expect(links()).toEqual(['beta', 'zulu', 'alpha'])
  })

  it('bounds ledger reads even when many apps compete for the three slots', () => {
    let reads = 0
    catalog.value = Array.from({ length: 64 }, (_, i) => {
      const row = shipping(`demo-${i}`, { ota: { succeeded_at: new Date((i * 17 % 64) * 1000).toISOString() } })
      return {
        app_id: row.app_id,
        onboarding: {
          ...row.onboarding,
          get features() {
            reads++
            return row.onboarding.features
          },
        },
      }
    })
    const links = mountNav()
    expect(links()).toHaveLength(3)
    // Getting started, shipping and ranking each read the ledger once. Only visible links need guide context.
    expect(reads).toBeLessThanOrEqual(catalog.value.length * 3 + 3)
  })

  it('shows zero, one or two reminders and leaves undated apps last', async () => {
    const links = mountNav()
    expect(links()).toEqual([])
    catalog.value.push(shipping('undated', {}))
    await nextTick()
    expect(links()).toEqual(['undated'])
    catalog.value.push(shipping('dated', { builder: { succeeded_at: early } }))
    await nextTick()
    expect(links()).toEqual(['dated', 'undated'])
  })
})
