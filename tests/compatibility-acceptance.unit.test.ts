// @vitest-environment happy-dom

import type { App } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import DialogV2 from '../src/components/DialogV2.vue'
import Compatibility from '../src/pages/app/[app].observe.compatibility.vue'
import { useDialogV2Store } from '../src/stores/dialogv2'

const { rpc, formatRow, loadEvents, lookup, toast } = vi.hoisted(() => ({
  rpc: vi.fn(),
  formatRow: vi.fn((date: string) => date),
  loadEvents: vi.fn(),
  lookup: vi.fn(() => ({ data: [] })),
  toast: { success: vi.fn(), error: vi.fn() },
}))
const route = reactive({ params: { app: 'demo' }, path: '/app/demo/observe/compatibility', query: {}, hash: '' })
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({}) }))
vi.mock('vue-sonner', () => ({ toast }))
vi.mock('~/services/date', () => ({ formatLocalDateTime: formatRow }))
vi.mock('~/stores/display', () => ({ useDisplayStore: () => ({}) }))
vi.mock('~/services/compatibilityRollback', () => ({}))
vi.mock('~/services/storage', () => ({}))
vi.mock('~/services/posthog', () => ({}))
vi.mock('~/components/observe/PluginAdoptionPanel.vue', () => ({ default: () => null }))
vi.mock('~/components/observe/ObserveViewSwitch.vue', () => ({ default: () => null }))
vi.mock('~/components/dashboard/AppPageNotFound.vue', () => ({ default: () => null }))
vi.mock('~/services/console', () => ({
  getLocalConfig: () => ({}),
  useConsole: () => ({
    rpc,
    from: () => ({
      select() { return this },
      eq() { return this },
      order() { return this },
      single: () => ({ data: { app_id: route.params.app } }),
      limit: loadEvents,
      in: lookup,
    }),
  }),
}))

function event(id: number, platform: string, version: number, resolved = false) {
  const date = '2026-01-01T10:00:00Z'
  return {
    id,
    platform,
    channel_id: 1,
    current_version_id: version,
    previous_version_id: version - 1,
    change_occurred_at: date,
    created_at: date,
    resolved_at: resolved ? date : null,
  }
}

let app: App | undefined
const submit = () => document.querySelector<HTMLButtonElement>('[data-test="compatibility-accept-submit"]')!
const reason = () => document.querySelector<HTMLTextAreaElement>('[data-test="compatibility-accept-reason"]')!

async function open(index = 0) {
  document.querySelectorAll<HTMLButtonElement>('[data-test="compatibility-accept"]')[index]!.click()
  await nextTick()
  await nextTick()
  expect(document.activeElement).toBe(reason())
  expect(reason().value).toBe('')
  expect(submit().disabled).toBe(true)
}

async function type(value: string) {
  reason().value = value
  reason().dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}

beforeEach(async () => {
  vi.clearAllMocks()
  route.query = {}
  route.hash = ''
  route.params.app = 'demo'
  route.path = '/app/demo/observe/compatibility'
  vi.stubGlobal('useRoute', () => route)
  loadEvents.mockReturnValue({ data: [
    event(1, 'android', 3),
    event(2, 'ios', 3),
    event(3, 'electron', 3, true),
    event(4, 'ios', 2),
  ] })
  rpc.mockResolvedValue({ error: null })
  app = createApp({ render: () => [h(DialogV2), h(Compatibility)] })
  app.use(createPinia())
  app.use(createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false }))
  app.component('Spinner', () => null)
  app.mount(document.body.appendChild(document.createElement('div')))
  await vi.waitFor(() => expect(document.querySelectorAll('[data-test="compatibility-row"]')).toHaveLength(2))
  await open()
})

afterEach(() => {
  app?.unmount()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('compatibility acceptance', () => {
  it('handles composition and required validation without rendering the event rows while typing', async () => {
    expect(formatRow).toHaveBeenCalled()
    formatRow.mockClear()
    await type('  \n ')
    expect(submit().disabled).toBe(true)
    const primary = useDialogV2Store().dialogOptions.buttons!.find(button => button.role === 'primary')!
    expect(await primary.handler!()).toBe(false)
    await nextTick()
    expect(reason().getAttribute('aria-invalid')).toBe('true')
    reason().dispatchEvent(new Event('compositionstart'))
    await type('テスト')
    expect(submit().disabled).toBe(true)
    reason().dispatchEvent(new Event('compositionend'))
    await nextTick()
    expect(submit().disabled).toBe(false)
    expect(reason().hasAttribute('aria-invalid')).toBe(false)
    await type('テスト approved')
    await type('')
    expect(submit().disabled).toBe(true)
    expect(formatRow).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('resets on replacement and cancellation, and submits only the selected single event', async () => {
    await type('old draft')
    await open(1)
    await type('cancel me')
    document.querySelector<HTMLButtonElement>('dialog button:not([data-test])')!.click()
    await nextTick()
    expect(reason()).toBeNull()
    expect(rpc).not.toHaveBeenCalled()
    await open(1)
    await type('  accepted  ')
    submit().click()
    await vi.waitFor(() => expect(reason()).toBeNull())
    expect(rpc).toHaveBeenCalledExactlyOnceWith('acknowledge_compatibility_event', { event_id: 4, note: 'accepted' })
  })

  it('locks a pending group, retains the draft on failure, and closes after retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const pending = Promise.withResolvers<{ error: string }>()
    rpc.mockReturnValueOnce(pending.promise)
    await type('  keep  spaces\nnext line  ')
    submit().click()
    await nextTick()
    expect(reason().readOnly).toBe(true)
    expect(submit().disabled).toBe(true)
    submit().click()
    expect(rpc).toHaveBeenCalledExactlyOnceWith('acknowledge_compatibility_events', { event_ids: [1, 2], note: 'keep  spaces\nnext line' })
    pending.resolve({ error: 'failed' })
    await vi.waitFor(() => expect(submit().disabled).toBe(false))
    expect(toast.error).toHaveBeenCalledOnce()
    expect(reason().readOnly).toBe(false)
    expect(reason().value).toBe('  keep  spaces\nnext line  ')
    await type('revised draft')
    submit().click()
    await vi.waitFor(() => expect(reason()).toBeNull())
    expect(rpc).toHaveBeenLastCalledWith('acknowledge_compatibility_events', { event_ids: [1, 2], note: 'revised draft' })
  })

  it('allows another attempt after a network error without losing the text', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    rpc.mockRejectedValueOnce(new Error('offline'))
    await type('retain this')
    submit().click()
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledOnce())
    expect(reason().value).toBe('retain this')
    expect(reason().readOnly).toBe(false)
    expect(submit().disabled).toBe(false)
  })

  it.each(['success', 'failure', 'offline'])('refreshes and reports %s after query-only navigation', async (result) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const pending = Promise.withResolvers<{ error: string | null }>()
    rpc.mockReturnValueOnce(pending.promise)
    await type('first draft')
    submit().click()
    route.query = { view: 'events' }
    await nextTick()
    expect(reason()).toBeNull()
    loadEvents.mockClear()
    lookup.mockClear()
    if (result === 'success')
      loadEvents.mockReturnValue({ data: [event(4, 'ios', 2)] })
    if (result === 'offline')
      pending.reject(new Error('offline'))
    else
      pending.resolve({ error: result === 'failure' ? 'failed' : null })

    await vi.waitFor(() => expect(lookup).toHaveBeenCalled())
    expect(loadEvents).toHaveBeenCalledOnce()
    expect(toast.success).toHaveBeenCalledTimes(result === 'success' ? 1 : 0)
    expect(toast.error).toHaveBeenCalledTimes(result === 'success' ? 0 : 1)
    expect(document.querySelectorAll('[data-test="compatibility-row"]')).toHaveLength(result === 'success' ? 1 : 2)
    expect(reason()).toBeNull()
  })

  it('refreshes after a hash change without disturbing a replacement draft', async () => {
    const pending = Promise.withResolvers<{ error: null }>()
    rpc.mockReturnValueOnce(pending.promise)
    await type('first draft')
    submit().click()
    route.hash = '#events'
    await nextTick()
    expect(reason()).toBeNull()
    await open(1)
    await type('replacement')
    const replacement = reason()
    lookup.mockClear()
    pending.resolve({ error: null })
    await vi.waitFor(() => expect(lookup).toHaveBeenCalled())
    expect(toast.success).toHaveBeenCalledOnce()
    expect(reason()).toBe(replacement)
    expect(reason().value).toBe('replacement')
    expect(submit().disabled).toBe(false)
  })

  it('ignores a late save after the page unmounts', async () => {
    const pending = Promise.withResolvers<{ error: null }>()
    rpc.mockReturnValueOnce(pending.promise)
    await type('leaving')
    submit().click()
    app!.unmount()
    app = undefined
    loadEvents.mockClear()
    pending.resolve({ error: null })
    await pending.promise
    await nextTick()
    expect(loadEvents).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('ignores a late response after navigating to another app and opening a fresh draft', async () => {
    const pending = Promise.withResolvers<{ error: null }>()
    rpc.mockReturnValueOnce(pending.promise)
    await type('first app')
    submit().click()
    route.params.app = 'other'
    route.path = '/app/other/observe/compatibility'
    await nextTick()
    expect(reason()).toBeNull()
    await open(1)
    await type('second app')
    loadEvents.mockClear()
    pending.resolve({ error: null })
    await pending.promise
    await nextTick()
    expect(loadEvents).not.toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
    expect(reason().value).toBe('second app')
    expect(submit().disabled).toBe(false)
  })
})
