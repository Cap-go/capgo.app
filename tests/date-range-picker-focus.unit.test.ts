// @vitest-environment happy-dom

import { expect, it, vi } from 'vitest'
import { createApp, defineAsyncComponent, h, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import DateRangePicker from '../src/components/DateRangePicker.vue'

const calendar = vi.hoisted(() => ({ load: () => {} }))

vi.mock('../src/components/lazyDatePicker', () => ({
  VueDatePicker: defineAsyncComponent(async () => {
    await new Promise<void>((resolve) => {
      calendar.load = resolve
    })
    return {
      mounted() {
        document.querySelector<HTMLButtonElement>('#time-control')?.focus()
      },
      render: () => h('button', { id: 'time-control' }),
    }
  }),
}))

it('preserves external focus when the inline calendar loads after keyboard navigation', async () => {
  const host = document.createElement('div')
  const outside = document.createElement('button')
  document.body.appendChild(host)
  document.body.appendChild(outside)
  const app = createApp(DateRangePicker)
  app.use(createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false }))
  try {
    app.mount(host)
    host.querySelector('button')!.click()
    await nextTick()
    await nextTick()
    expect(document.activeElement?.closest('dialog')).not.toBeNull()
    outside.focus()
    calendar.load()
    await vi.waitFor(() => expect(document.querySelector('#time-control')).not.toBeNull())
    expect(document.activeElement).toBe(outside)
  }
  finally {
    app.unmount()
    host.remove()
    outside.remove()
  }
})
