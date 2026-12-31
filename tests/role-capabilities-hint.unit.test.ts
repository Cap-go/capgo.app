// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import en from '../messages/en.json'
import RoleCapabilitiesHint from '../src/components/forms/RoleCapabilitiesHint.vue'

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

it('only listens for outside clicks while a role hint is open', async () => {
  const added = vi.spyOn(window, 'addEventListener')
  const removed = vi.spyOn(window, 'removeEventListener')
  function expectListeners(count: number) {
    for (const event of ['click', 'pointerdown']) {
      const adds = added.mock.calls.filter(([name]) => name === event)
      const removes = removed.mock.calls.filter(([name]) => name === event)
      expect(adds.length - removes.length, event).toBe(count)
    }
  }

  const host = document.body.appendChild(document.createElement('div'))
  const app = createApp(() => ['app_reader', 'org_member'].map(roleName => h(RoleCapabilitiesHint, { roleName })))
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en } }))
  app.mount(host)
  try {
    const [first, second] = host.querySelectorAll('button')
    expectListeners(0)

    first.click()
    await nextTick()
    expectListeners(1)
    second.click()
    await nextTick()
    expect(first.getAttribute('aria-expanded')).toBe('false')
    expect(second.getAttribute('aria-expanded')).toBe('true')
    expectListeners(1)

    document.body.click()
    await nextTick()
    expectListeners(0)
    first.click()
    await nextTick()
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expectListeners(0)

    second.click()
    await nextTick()
    expectListeners(1)
  }
  finally {
    app.unmount()
  }
  expectListeners(0)
})
