// @vitest-environment happy-dom

import type { App } from 'vue'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter } from 'vue-router'
import en from '../messages/en.json'
import SectionIntro from '../src/components/SectionIntro.vue'

let app: App | undefined

afterEach(() => {
  app?.unmount()
  document.body.innerHTML = ''
  localStorage.removeItem('capgo-section-intro-dismissed')
})

async function mountIntro(section: 'bundles' | 'channels' | 'devices' = 'channels') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }],
  })
  app = createApp(SectionIntro, { section })
  app.use(router)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en } }))
  await router.push(`/app/com.example.channels/${section}`)
  const container = document.createElement('div')
  document.body.appendChild(container)
  app.mount(container)
  await nextTick()
  return container
}

describe('section introduction header', () => {
  it('starts collapsed by default without pipeline tabs and expands the explanation with docs link on click', async () => {
    const container = await mountIntro('channels')
    expect(container.textContent).not.toContain(en['channels-description'])
    expect(container.querySelector('a[href="/app/com.example.channels/bundles"]')).toBeNull()
    const toggle = container.querySelector<HTMLButtonElement>('[data-test="section-intro-toggle"]')
    expect(toggle?.textContent).toContain(en['section-intro-question-channels'])
    toggle!.click()
    await nextTick()
    expect(container.textContent).toContain(en['channels-description'])
    expect(container.querySelector('a[href="https://capgo.app/docs/live-updates/channels/#channels-in-action"]')).not.toBeNull()
    container.querySelector<HTMLButtonElement>('[data-test="section-intro-dismiss"]')!.click()
    await nextTick()
    expect(container.textContent).not.toContain(en['channels-description'])
  })
})
