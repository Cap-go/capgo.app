// @vitest-environment happy-dom

import type { App } from 'vue'
import type { BreadcrumbSegment } from '../src/components/comp_def'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import BreadcrumbDropdown from '../src/components/BreadcrumbDropdown.vue'

vi.mock('vue-router', () => ({
  useRoute: () => ({ fullPath: '/app/com.example.app/observe/errors' }),
}))

let mounted: App | undefined
let host: HTMLDivElement | undefined

function mountDropdown(segment: BreadcrumbSegment, isLast = false) {
  host = document.createElement('div')
  document.body.appendChild(host)
  mounted = createApp(BreadcrumbDropdown, { segment, isLast })
  mounted.use(createI18n({
    legacy: false,
    locale: 'en',
    missingWarn: false,
    fallbackWarn: false,
    messages: {
      en: {
        'breadcrumb-switch-label': 'Switch {label}',
        'breadcrumb-filter-placeholder': 'Filter...',
        'no-matching-results': 'No matching results',
      },
    },
  }))
  mounted.mount(host)
  return host
}

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  host?.remove()
  host = undefined
})

describe('BreadcrumbDropdown', () => {
  it('uses a distinct Switch aria-label so triggers never collide with sidebar tab names', async () => {
    const onSelectNative = vi.fn()
    const root = mountDropdown({
      id: 'sub:errors',
      label: 'Update health',
      testId: 'breadcrumb-app-subpage',
      options: [
        { id: 'live', label: 'Live release', active: false, onSelect: vi.fn() },
        { id: 'errors', label: 'Update health', active: true, onSelect: vi.fn() },
        { id: 'native', label: 'Native', active: false, onSelect: onSelectNative },
      ],
    }, true)

    const trigger = root.querySelector<HTMLButtonElement>('[data-test="breadcrumb-app-subpage"]')
    expect(trigger).toBeTruthy()
    expect(trigger?.getAttribute('aria-label')).toBe('Switch Update health')
    expect(trigger?.getAttribute('aria-expanded')).toBe('false')

    trigger?.click()
    await nextTick()

    const menu = document.body.querySelector<HTMLElement>('[data-test="breadcrumb-dropdown-menu"]')
    expect(menu).toBeTruthy()
    expect(trigger?.getAttribute('aria-expanded')).toBe('true')

    const items = Array.from(menu!.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
    expect(items.map(item => item.textContent?.trim())).toEqual(['Live release', 'Update health', 'Native'])
    expect(items[1].getAttribute('aria-current')).toBe('page')

    items[2].click()
    await nextTick()

    expect(onSelectNative).toHaveBeenCalledTimes(1)
    expect(document.body.querySelector('[data-test="breadcrumb-dropdown-menu"]')).toBeNull()
  })

  it('shows a search filter when more than 8 options exist and filters options', async () => {
    const options = Array.from({ length: 10 }, (_, index) => ({
      id: `app-${index}`,
      label: index === 7 ? 'Capgo Demo' : `App ${index}`,
      subtitle: `com.example.app${index}`,
      active: index === 0,
      onSelect: vi.fn(),
    }))

    const root = mountDropdown({
      id: 'app:app-0',
      label: 'App 0',
      testId: 'breadcrumb-app',
      options,
    })

    root.querySelector<HTMLButtonElement>('[data-test="breadcrumb-app"]')?.click()
    await nextTick()

    const search = document.body.querySelector<HTMLInputElement>('[data-test="breadcrumb-dropdown-search"]')
    expect(search).toBeTruthy()

    search!.value = 'capgo'
    search!.dispatchEvent(new Event('input'))
    await nextTick()

    const items = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[data-test="breadcrumb-dropdown-menu"] button[role="menuitem"]'))
    expect(items).toHaveLength(1)
    expect(items[0].textContent).toContain('Capgo Demo')
  })

  it('closes on Escape and restores focus to the trigger button', async () => {
    const root = mountDropdown({
      id: 'settings-scope',
      label: 'Organization',
      testId: 'breadcrumb-settings-scope',
      options: [
        { id: 'organization', label: 'Organization', active: true, onSelect: vi.fn() },
        { id: 'account', label: 'Account', active: false, onSelect: vi.fn() },
      ],
    })

    const trigger = root.querySelector<HTMLButtonElement>('[data-test="breadcrumb-settings-scope"]')!
    trigger.click()
    await nextTick()
    expect(document.body.querySelector('[data-test="breadcrumb-dropdown-menu"]')).toBeTruthy()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()

    expect(document.body.querySelector('[data-test="breadcrumb-dropdown-menu"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('invokes an option action button without selecting the row', async () => {
    const onSelect = vi.fn()
    const onSettings = vi.fn()
    const root = mountDropdown({
      id: 'app:demo',
      label: 'Demo App',
      testId: 'breadcrumb-app',
      options: [
        {
          id: 'com.demo.app',
          label: 'Demo App',
          active: true,
          onSelect,
          action: {
            label: 'Demo App Settings',
            icon: { template: '<svg />' },
            onClick: onSettings,
          },
        },
        {
          id: 'com.other.app',
          label: 'Other App',
          active: false,
          onSelect: vi.fn(),
        },
      ],
    })

    root.querySelector<HTMLButtonElement>('[data-test="breadcrumb-app"]')?.click()
    await nextTick()

    const settingsBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="Demo App Settings"]')
    expect(settingsBtn).toBeTruthy()
    settingsBtn?.click()
    await nextTick()

    expect(onSettings).toHaveBeenCalledTimes(1)
    expect(onSelect).not.toHaveBeenCalled()
    expect(document.body.querySelector('[data-test="breadcrumb-dropdown-menu"]')).toBeNull()
  })

  it('renders and invokes footerActions with optional counts and closes the menu', async () => {
    const onAllApps = vi.fn()
    const onAddApp = vi.fn()
    const root = mountDropdown({
      id: 'app:demo',
      label: 'Demo App',
      testId: 'breadcrumb-app',
      options: [
        { id: 'com.demo.app', label: 'Demo App', active: true, onSelect: vi.fn() },
      ],
      footerActions: [
        {
          id: 'all-apps',
          label: 'View all apps',
          count: 6,
          testId: 'breadcrumb-all-apps',
          onSelect: onAllApps,
        },
        {
          id: 'add-app',
          label: 'Add app',
          testId: 'breadcrumb-add-app',
          onSelect: onAddApp,
        },
      ],
    })

    root.querySelector<HTMLButtonElement>('[data-test="breadcrumb-app"]')?.click()
    await nextTick()

    const footerBtn = document.body.querySelector<HTMLButtonElement>('[data-test="breadcrumb-all-apps"]')
    expect(footerBtn?.textContent).toContain('View all apps')
    expect(footerBtn?.textContent).toContain('6')
    const addBtn = document.body.querySelector<HTMLButtonElement>('[data-test="breadcrumb-add-app"]')
    expect(addBtn?.textContent).toContain('Add app')
    footerBtn?.click()
    await nextTick()

    expect(onAllApps).toHaveBeenCalledTimes(1)
    expect(onAddApp).not.toHaveBeenCalled()
    expect(document.body.querySelector('[data-test="breadcrumb-dropdown-menu"]')).toBeNull()
  })

  it('renders anchor links with href when options, option actions, and footerActions provide `to`', async () => {
    const onSelect = vi.fn()
    const onAction = vi.fn()
    const onFooter = vi.fn()
    const root = mountDropdown({
      id: 'app:demo',
      label: 'Demo App',
      testId: 'breadcrumb-app',
      options: [
        {
          id: 'com.demo.app',
          label: 'Demo App',
          active: true,
          to: '/app/com.demo.app',
          onSelect,
          action: {
            label: 'Demo App Settings',
            icon: { template: '<svg />' },
            to: '/app/com.demo.app/settings',
            onClick: onAction,
          },
        },
      ],
      footerActions: [
        {
          id: 'all-apps',
          label: 'View all apps',
          testId: 'breadcrumb-all-apps',
          to: '/apps',
          onSelect: onFooter,
        },
      ],
    })

    root.querySelector<HTMLButtonElement>('[data-test="breadcrumb-app"]')?.click()
    await nextTick()

    const optionLink = document.body.querySelector<HTMLAnchorElement>('[role="menuitem"][aria-label="Demo App"]')!
    const actionLink = document.body.querySelector<HTMLAnchorElement>('a[aria-label="Demo App Settings"]')!
    const footerLink = document.body.querySelector<HTMLAnchorElement>('a[data-test="breadcrumb-all-apps"]')!
    expect(optionLink.tagName).toBe('A')
    expect(optionLink.getAttribute('href')).toBe('/app/com.demo.app')
    expect(actionLink.tagName).toBe('A')
    expect(actionLink.getAttribute('href')).toBe('/app/com.demo.app/settings')
    expect(footerLink.tagName).toBe('A')
    expect(footerLink.getAttribute('href')).toBe('/apps')

    const cmdClick = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })
    optionLink.dispatchEvent(cmdClick)
    expect(cmdClick.defaultPrevented).toBe(false)
    expect(onSelect).not.toHaveBeenCalled()
  })
})
