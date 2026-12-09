// @vitest-environment happy-dom
import type { App } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import { findActiveSubNavItem, groupTabsBySection } from '../src/utils/sectionSubNav'

const isDesktopRef = ref(true)

vi.mock('@vueuse/core', () => ({
  useMediaQuery: () => isDesktopRef,
}))

const { default: SectionSubNav } = await import('../src/components/SectionSubNav.vue')

const organizationTabs = [
  { label: 'general', key: '/settings/organization', group: 'organization' },
  { label: 'plans', key: '/settings/organization/plans', group: 'billing' },
  { label: 'usage', key: '/settings/organization/usage', group: 'billing' },
  { label: 'members', key: '/settings/organization/members', group: 'team' },
  { label: 'groups', key: '/settings/organization/groups', group: 'team' },
  { label: 'webhooks', key: '/settings/organization/webhooks', group: 'activity' },
]

const apps: App[] = []

function mountSubNav(options: { activeKey?: string, onSelect?: (key: string) => void } = {}) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  const activeKey = ref(options.activeKey ?? '/settings/organization/members')
  const groups = [
    ...groupTabsBySection(organizationTabs),
    {
      id: 'account',
      label: 'account',
      dividerBefore: true,
      items: [
        { label: 'general', key: '/settings/account', testId: 'settings-switch-section' },
        { label: 'manage-2fa', key: '/settings/account/manage-2fa' },
      ],
    },
  ]

  const app = createApp({
    setup() {
      return () => h(SectionSubNav, {
        'groups': groups,
        'activeKey': activeKey.value,
        'label': 'Settings',
        'data-test': 'settings-navigation',
        'onSelect': (key: string) => {
          activeKey.value = key
          options.onSelect?.(key)
        },
      })
    },
  })
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.mount(el)
  apps.push(app)
  return { el, activeKey }
}

afterEach(() => {
  while (apps.length > 0)
    apps.pop()?.unmount()
  document.body.innerHTML = ''
  isDesktopRef.value = true
})

describe('sectionSubNav helpers', () => {
  it('groups flat tabs by group key in first-appearance order', () => {
    const groups = groupTabsBySection(organizationTabs)
    expect(groups.map(group => ({ id: group.id, label: group.label, keys: group.items.map(item => item.key) }))).toEqual([
      { id: 'organization', label: 'organization', keys: ['/settings/organization'] },
      { id: 'billing', label: 'billing', keys: ['/settings/organization/plans', '/settings/organization/usage'] },
      { id: 'team', label: 'team', keys: ['/settings/organization/members', '/settings/organization/groups'] },
      { id: 'activity', label: 'activity', keys: ['/settings/organization/webhooks'] },
    ])
  })

  it('uses the fallback group for ungrouped tabs', () => {
    const groups = groupTabsBySection([
      { label: 'live', key: '/app/demo' },
      { label: 'errors', key: '/app/demo/observe/errors' },
    ], { fallbackGroupId: 'observe', fallbackLabel: 'observe' })

    expect(groups).toEqual([
      {
        id: 'observe',
        label: 'observe',
        items: [
          { label: 'live', key: '/app/demo' },
          { label: 'errors', key: '/app/demo/observe/errors' },
        ],
      },
    ])
  })

  it('finds the active item and owning group, falling back to the first item', () => {
    const groups = groupTabsBySection(organizationTabs)
    const active = findActiveSubNavItem(groups, '/settings/organization/members')
    expect(active?.group.id).toBe('team')
    expect(active?.item.label).toBe('members')

    const fallback = findActiveSubNavItem(groups, '/unknown')
    expect(fallback?.group.id).toBe('organization')
    expect(fallback?.item.label).toBe('general')

    expect(findActiveSubNavItem([], '/anything')).toBeNull()
  })
})

describe('SectionSubNav component', () => {
  it('renders grouped desktop vertical navigation and forwards caller data-test', () => {
    isDesktopRef.value = true
    const onSelect = vi.fn()
    const { el } = mountSubNav({ onSelect })

    const nav = el.querySelector<HTMLElement>('[data-test="settings-navigation"]')
    expect(nav).not.toBeNull()
    expect(nav?.tagName).toBe('NAV')
    expect(nav?.getAttribute('aria-label')).toBe('Settings')

    const active = nav?.querySelector<HTMLButtonElement>('[aria-current="page"]')
    expect(active?.getAttribute('aria-label')).toBe('Members')

    const accountSwitch = nav?.querySelector<HTMLButtonElement>('[data-test="settings-switch-section"]')
    expect(accountSwitch?.getAttribute('aria-label')).toBe('General')
    accountSwitch?.click()
    expect(onSelect).toHaveBeenCalledWith('/settings/account')
  })

  it('shows the active group and page in a mobile picker, opens the grouped menu, and closes on select or Escape', async () => {
    isDesktopRef.value = false
    const onSelect = vi.fn()
    const { el } = mountSubNav({ activeKey: '/settings/organization/members', onSelect })

    const wrapper = el.querySelector<HTMLElement>('[data-test="settings-navigation"]')
    expect(wrapper).not.toBeNull()

    const trigger = wrapper?.querySelector<HTMLButtonElement>('[data-test="section-subnav-trigger"]')
    expect(trigger?.hasAttribute('aria-haspopup')).toBe(false)
    expect(trigger?.textContent).toContain('Team')
    expect(trigger?.textContent).toContain('Members')
    expect(document.body.querySelector('[data-test="section-subnav-menu"]')).toBeNull()

    trigger?.focus()
    trigger?.click()
    await nextTick()
    await nextTick()

    const menu = document.body.querySelector<HTMLElement>('[data-test="section-subnav-menu"]')
    expect(menu).not.toBeNull()
    expect(menu?.style.maxHeight).toMatch(/^\d+px$/)
    const activeMenuButton = menu?.querySelector<HTMLButtonElement>('[aria-current="page"]')
    expect(activeMenuButton?.getAttribute('aria-label')).toBe('Members')
    // Opening the teleported menu moves focus directly to the active item so Tab walks menu items first.
    expect(document.activeElement).toBe(activeMenuButton)

    // Moving focus to another item inside the teleported menu keeps the picker open.
    const groupsButton = menu?.querySelector<HTMLButtonElement>('button[aria-label="Groups"]')
    expect(groupsButton).not.toBeNull()
    activeMenuButton?.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: groupsButton }))
    groupsButton?.focus()
    await nextTick()
    expect(document.body.querySelector('[data-test="section-subnav-menu"]')).not.toBeNull()
    expect(document.activeElement).toBe(groupsButton)

    // Escape closes the mobile menu and restores focus to the trigger.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(document.body.querySelector('[data-test="section-subnav-menu"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    // Backdrop pointer-down prevents focus loss so click closes the menu and restores focus to the trigger.
    trigger?.click()
    await nextTick()
    await nextTick()
    const backdrop = document.body.querySelector<HTMLButtonElement>('[data-test="section-subnav-backdrop"]')
    expect(backdrop).not.toBeNull()
    const mousedownEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    backdrop?.dispatchEvent(mousedownEvent)
    expect(mousedownEvent.defaultPrevented).toBe(true)
    expect(document.body.querySelector('[data-test="section-subnav-menu"]')).not.toBeNull()
    backdrop?.click()
    await nextTick()
    expect(document.body.querySelector('[data-test="section-subnav-menu"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    // Tabbing focus outside the mobile picker closes the menu.
    trigger?.click()
    await nextTick()
    await nextTick()
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    document.body.querySelector('[data-test="section-subnav-menu"]')?.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: outside }))
    await nextTick()
    expect(document.body.querySelector('[data-test="section-subnav-menu"]')).toBeNull()

    // Reopen and pick another item across groups.
    trigger?.click()
    await nextTick()
    await nextTick()
    const plansBtn = document.body.querySelector<HTMLButtonElement>('[data-test="section-subnav-menu"] button[aria-label="Plans"]')
    expect(plansBtn).not.toBeNull()
    plansBtn?.click()
    await nextTick()

    expect(onSelect).toHaveBeenCalledWith('/settings/organization/plans')
    expect(document.body.querySelector('[data-test="section-subnav-menu"]')).toBeNull()
    expect(trigger?.textContent).toContain('Billing')
    expect(trigger?.textContent).toContain('Plans')
  })

  it('filters mobile picker items via the search input without stealing initial focus', async () => {
    isDesktopRef.value = false
    const onSelect = vi.fn()
    const { el } = mountSubNav({ activeKey: '/settings/organization/members', onSelect })

    const trigger = el.querySelector<HTMLButtonElement>('[data-test="section-subnav-trigger"]')
    trigger?.click()
    await nextTick()
    await nextTick()

    const menu = document.body.querySelector<HTMLElement>('[data-test="section-subnav-menu"]')
    const activeMenuButton = menu?.querySelector<HTMLButtonElement>('[aria-current="page"]')
    expect(document.activeElement).toBe(activeMenuButton)

    const search = menu?.querySelector<HTMLInputElement>('[data-test="section-subnav-search"]')
    expect(search).not.toBeNull()
    search!.value = 'webh'
    search!.dispatchEvent(new Event('input'))
    await nextTick()

    const visibleButtons = Array.from(menu!.querySelectorAll<HTMLButtonElement>('button[data-subnav-item]'))
    expect(visibleButtons.map(btn => btn.getAttribute('aria-label'))).toEqual(['Webhooks'])
    visibleButtons[0].click()
    await nextTick()

    expect(onSelect).toHaveBeenCalledWith('/settings/organization/webhooks')
    expect(document.body.querySelector('[data-test="section-subnav-menu"]')).toBeNull()
  })
})
