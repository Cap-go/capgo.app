// @vitest-environment happy-dom
import type { App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'

const mocks = vi.hoisted(() => ({
  invokeCapgoApi: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}))

const currentOrganization = ref<{ gid: string } | null>({ gid: 'org-1' })

vi.mock('~/services/capgoApi', () => ({
  invokeCapgoApi: mocks.invokeCapgoApi,
}))

vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => ({
    get currentOrganization() {
      return currentOrganization.value
    },
  }),
}))

vi.mock('vue-sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}))

const { useWebhooksStore } = await import('../src/stores/webhooks.ts')
const { default: WebhookDeliveryLog } = await import('../src/components/WebhookDeliveryLog.vue')

let app: App | undefined

async function settle() {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

function makeDelivery(id: string, status: 'failed' | 'success' = 'failed') {
  return {
    id,
    webhook_id: 'wh-1',
    org_id: 'org-1',
    audit_log_id: null,
    event_type: 'apps.UPDATE',
    status,
    attempt_count: 1,
    max_attempts: 5,
    response_status: status === 'failed' ? 500 : 200,
    response_body: null,
    response_headers: null,
    request_payload: { event: 'apps.UPDATE' },
    created_at: '2026-06-01T00:00:00.000Z',
    completed_at: null,
    duration_ms: 42,
    next_retry_at: null,
    delivery_version: 'standard',
  }
}

describe('webhooks store and delivery log', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    currentOrganization.value = { gid: 'org-1' }
    setActivePinia(createPinia())
  })

  afterEach(() => {
    app?.unmount()
    app = undefined
    document.body.innerHTML = ''
  })

  it('drops stale fetchWebhooks results and mutations after an organization switch', async () => {
    const store = useWebhooksStore()
    let resolveOrg1!: (value: unknown) => void
    mocks.invokeCapgoApi.mockImplementationOnce(() => new Promise((resolve) => {
      resolveOrg1 = resolve
    }))

    const org1Fetch = store.fetchWebhooks()
    currentOrganization.value = { gid: 'org-2' }
    mocks.invokeCapgoApi.mockResolvedValueOnce({ data: [{ id: 'wh-org-2', name: 'Org 2 Hook' }], error: null })
    await store.fetchWebhooks()

    resolveOrg1({ data: [{ id: 'wh-org-1', name: 'Org 1 Hook' }], error: null })
    await org1Fetch

    expect(store.webhooks.map(w => w.id)).toEqual(['wh-org-2'])

    // Creating in org-2 while switching to org-3 must not prepend into org-3's list.
    let resolveCreate!: (value: unknown) => void
    mocks.invokeCapgoApi.mockImplementationOnce(() => new Promise((resolve) => {
      resolveCreate = resolve
    }))
    const createPromise = store.createWebhook({ name: 'Late', url: 'https://example.com/hook', events: ['apps'] })
    currentOrganization.value = { gid: 'org-3' }
    resolveCreate({ data: { webhook: { id: 'wh-late', name: 'Late' } }, error: null })
    await createPromise
    expect(store.webhooks.map(w => w.id)).toEqual(['wh-org-2'])
  })

  it('clears previous webhook deliveries immediately when switching webhooks and records errors', async () => {
    const store = useWebhooksStore()
    mocks.invokeCapgoApi.mockResolvedValueOnce({
      data: { deliveries: [makeDelivery('del-a', 'success')], pagination: { page: 0, per_page: 50, total: 1, has_more: false } },
      error: null,
    })
    await store.fetchDeliveries('wh-a')
    expect(store.deliveries).toHaveLength(1)

    let resolveWhB!: (value: unknown) => void
    mocks.invokeCapgoApi.mockImplementationOnce(() => new Promise((resolve) => {
      resolveWhB = resolve
    }))
    const whBFetch = store.fetchDeliveries('wh-b')
    expect(store.deliveries).toEqual([])
    expect(store.deliveryPagination).toBeNull()

    resolveWhB({ data: null, error: new Error('gateway timeout') })
    await whBFetch
    expect(store.deliveries).toEqual([])
    expect(store.deliveriesError).toContain('gateway timeout')
  })

  it('resets page to 0 when selecting a status filter, shows error alert instead of empty state, and blocks concurrent retries', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)

    // Initial load: page 0 with has_more=true so we can advance to page 1.
    mocks.invokeCapgoApi.mockResolvedValueOnce({
      data: { deliveries: [makeDelivery('del-1', 'failed')], pagination: { page: 0, per_page: 50, total: 60, has_more: true } },
      error: null,
    })

    const webhookRef = ref({
      id: 'wh-1',
      name: 'Hook 1',
      url: 'https://example.com/hook',
      org_id: 'org-1',
      events: ['apps'],
      enabled: true,
      created_at: '2026-06-01T00:00:00.000Z',
      updated_at: '2026-06-01T00:00:00.000Z',
      delivery_version: 'standard',
      source: 'console',
      created_by: null,
      last_triggered_at: null,
      failure_count: 0,
    })

    document.body.innerHTML = '<div id="app"></div>'
    app = createApp({
      components: { WebhookDeliveryLog },
      setup: () => ({ webhook: webhookRef }),
      template: '<WebhookDeliveryLog :webhook="webhook" />',
    })
    app.use(pinia)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.mount('#app')
    await settle()

    // Go to page 1.
    mocks.invokeCapgoApi.mockResolvedValueOnce({
      data: { deliveries: [makeDelivery('del-2', 'failed')], pagination: { page: 1, per_page: 50, total: 60, has_more: false } },
      error: null,
    })
    document.querySelector<HTMLButtonElement>('button[aria-label="Next"]')!.click()
    await settle()
    expect(mocks.invokeCapgoApi).toHaveBeenLastCalledWith(expect.stringContaining('page=1'), { method: 'GET' })

    // Selecting "Failed" filter resets page to 0 in a single fetch.
    const callsBeforeFilter = mocks.invokeCapgoApi.mock.calls.length
    mocks.invokeCapgoApi.mockResolvedValueOnce({
      data: { deliveries: [makeDelivery('del-failed', 'failed')], pagination: { page: 0, per_page: 50, total: 1, has_more: false } },
      error: null,
    })
    const failedBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.trim() === 'Failed')!
    failedBtn.click()
    await settle()
    expect(mocks.invokeCapgoApi.mock.calls.length).toBe(callsBeforeFilter + 1)
    expect(mocks.invokeCapgoApi).toHaveBeenLastCalledWith(expect.stringContaining('page=0&status=failed'), { method: 'GET' })

    // Concurrent retry clicks send only one retry POST.
    let resolveRetry!: (value: unknown) => void
    mocks.invokeCapgoApi.mockImplementationOnce(() => new Promise((resolve) => {
      resolveRetry = resolve
    }))
    mocks.invokeCapgoApi.mockResolvedValueOnce({
      data: { deliveries: [], pagination: { page: 0, per_page: 50, total: 0, has_more: false } },
      error: null,
    })
    const retryRowBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.trim() === 'Retry')!
    retryRowBtn.click()
    retryRowBtn.click()
    await settle()
    const retryPostCalls = mocks.invokeCapgoApi.mock.calls.filter(([path]) => path === 'webhooks/deliveries/retry')
    expect(retryPostCalls).toHaveLength(1)

    resolveRetry({ error: null })
    await settle()

    // Switching webhook to one whose fetch fails renders an inline alert (not fake empty state) with a Retry button.
    mocks.invokeCapgoApi.mockResolvedValueOnce({ data: null, error: new Error('upstream 503') })
    webhookRef.value = { ...webhookRef.value, id: 'wh-2', name: 'Hook 2' }
    await settle()

    const alert = document.querySelector('[data-test="webhook-deliveries-error"]')
    expect(alert?.getAttribute('role')).toBe('alert')
    expect(alert?.textContent).toContain('upstream 503')
    expect(document.body.textContent).not.toContain('No deliveries yet')

    // Clicking Retry inside the error alert reloads deliveries.
    mocks.invokeCapgoApi.mockResolvedValueOnce({
      data: { deliveries: [makeDelivery('del-recovered', 'success')], pagination: { page: 0, per_page: 50, total: 51, total_is_estimated: true, has_more: true } },
      error: null,
    })
    document.querySelector<HTMLButtonElement>('[data-test="webhook-deliveries-retry"]')!.click()
    await settle()
    expect(document.querySelector('[data-test="webhook-deliveries-error"]')).toBeNull()
    expect(document.body.textContent).toContain('apps.UPDATE')
    expect(document.body.textContent).toContain('51+')

    // Empty out-of-range page with unknown total (null) keeps Previous enabled and omits fabricated total text.
    mocks.invokeCapgoApi.mockResolvedValueOnce({
      data: { deliveries: [], pagination: { page: 1, per_page: 50, total: null, total_is_estimated: false, has_more: false } },
      error: null,
    })
    document.querySelector<HTMLButtonElement>('button[aria-label="Next"]')!.click()
    await settle()
    expect(document.body.textContent).not.toContain('of 50 deliveries')
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="Previous"]')?.disabled).toBe(false)
  })
})
