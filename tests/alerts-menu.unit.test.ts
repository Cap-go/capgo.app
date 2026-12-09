// @vitest-environment happy-dom

import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import AlertsMenu from '../src/components/dashboard/AlertsMenu.vue'

const mocks = vi.hoisted(() => ({
  refreshDeployment: vi.fn(),
  refreshCompatibility: vi.fn(),
  route: { path: '/app/com.example.app/bundles/new', fullPath: '/app/com.example.app/bundles/new' },
}))

const reactiveRoute = reactive(mocks.route)

vi.mock('vue-router', () => ({
  useRoute: () => reactiveRoute,
}))

vi.mock('~/components/dashboard/DeploymentBanner.vue', () => ({
  default: defineComponent({
    name: 'DeploymentBanner',
    props: { appId: { type: String, required: true } },
    emits: ['openDialog', 'deployed'],
    setup(_props, { emit, expose }) {
      expose({ refresh: mocks.refreshDeployment })
      return () => h('button', {
        'type': 'button',
        'data-test': 'stub-deployment-banner',
        'onClick': () => emit('openDialog'),
      }, 'Deploy alert')
    },
  }),
}))

vi.mock('~/components/dashboard/CompatibilityBanner.vue', () => ({
  default: defineComponent({
    name: 'CompatibilityBanner',
    props: { appId: { type: String, required: true } },
    setup(_props, { expose }) {
      expose({ refresh: mocks.refreshCompatibility })
      return () => h('div', { 'data-test': 'stub-compatibility-banner' }, 'Compat alert')
    },
  }),
}))

vi.mock('~/components/dashboard/ReleaseBanner.vue', () => ({
  default: defineComponent({
    name: 'ReleaseBanner',
    props: {
      appId: { type: String, required: true },
      release: { type: Object, default: null },
      adoptionPercent: { type: Number, default: null },
      rollout: { type: Object, default: null },
    },
    setup() {
      return () => null
    },
  }),
}))

vi.mock('~/services/imageCache', () => ({
  getCachedImageSrc: (url: string) => url,
}))

let mountedApp: App | undefined
let container: HTMLDivElement

beforeEach(() => {
  vi.clearAllMocks()
  reactiveRoute.path = '/app/com.example.app/bundles/new'
  reactiveRoute.fullPath = '/app/com.example.app/bundles/new'
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = undefined
  container.remove()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

async function mountAlertsMenu() {
  mountedApp = createApp(AlertsMenu, {
    appId: 'com.example.app',
    appName: 'Example App',
    release: null,
    adoptionPercent: null,
  })
  mountedApp.use(createI18n({
    legacy: false,
    locale: 'en',
    missingWarn: false,
    fallbackWarn: false,
    messages: { en: { notifications: 'Notifications' } },
  }))
  mountedApp.mount(container)
  await nextTick()
}

describe('AlertsMenu refresh behavior', () => {
  it('refreshes deployment and compatibility alerts on same-app navigation and when opening the menu', async () => {
    await mountAlertsMenu()

    expect(mocks.refreshDeployment).not.toHaveBeenCalled()
    expect(mocks.refreshCompatibility).not.toHaveBeenCalled()

    // Navigate from upload page back to app overview for the same app.
    reactiveRoute.path = '/app/com.example.app'
    reactiveRoute.fullPath = '/app/com.example.app'
    await nextTick()

    expect(mocks.refreshDeployment).toHaveBeenCalledTimes(1)
    expect(mocks.refreshCompatibility).toHaveBeenCalledTimes(1)

    // Opening the menu triggers another background refresh.
    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-toggle"]')!
    toggle.click()
    await nextTick()

    expect(mocks.refreshDeployment).toHaveBeenCalledTimes(2)
    expect(mocks.refreshCompatibility).toHaveBeenCalledTimes(2)

    // Panel stays below DialogV2 (z-50) and closes when DeploymentBanner opens a dialog.
    const panel = document.body.querySelector<HTMLElement>('[data-testid="alerts-menu-panel"]')!
    expect(panel.className).toContain('z-40')
    expect(panel.style.display).not.toBe('none')

    const deployStub = document.body.querySelector<HTMLButtonElement>('[data-test="stub-deployment-banner"]')!
    deployStub.focus()
    deployStub.click()
    await nextTick()
    expect(panel.style.display).toBe('none')
    expect(document.activeElement).toBe(toggle)
  })
})
