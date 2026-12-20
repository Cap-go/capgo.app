// @vitest-environment happy-dom

import { expect, it } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import Spinner from '../src/components/Spinner.vue'

it('localizes standalone loading announcements and hides decorative spinners', async () => {
  const i18n = createI18n({
    legacy: false,
    locale: 'fr',
    messages: { fr: { loading: 'Chargement' }, en: { loading: 'Loading' } },
  })
  const container = document.createElement('div')
  const app = createApp(() => h('div', [
    h(Spinner),
    h(Spinner, { 'inline': true, 'aria-hidden': 'true' }),
  ]))
  app.use(i18n)
  app.mount(container)
  try {
    const statuses = container.querySelectorAll('output:not([aria-hidden="true"])')
    expect(statuses).toHaveLength(1)
    expect(statuses[0].textContent).toBe('Chargement')
    expect(container.querySelector('output[aria-hidden="true"]')).toBeTruthy()
    i18n.global.locale.value = 'en'
    await nextTick()
    expect(statuses[0].textContent).toBe('Loading')
  }
  finally {
    app.unmount()
  }
})
