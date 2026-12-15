// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import McpConnectCard from '../src/components/McpConnectCard.vue'

const sendEventMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))

vi.mock('vue-i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-i18n')>()
  return {
    ...actual,
    useI18n: () => ({ t: (key: string) => key }),
  }
})
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => ({ currentOrganization: { gid: 'org-1' } }),
}))
vi.mock('~/services/tracking', () => ({ sendEvent: sendEventMock }))
vi.mock('~/icons/check.svg?component', () => ({ default: { name: 'IconCheck', setup: () => () => null } }))
vi.mock('~/icons/clipboard.svg?component', () => ({ default: { name: 'IconClipboard', setup: () => () => null } }))
vi.mock('~/icons/sparkles.svg?component', () => ({ default: { name: 'IconSparkles', setup: () => () => null } }))

describe('McpConnectCard hosted URL', () => {
  let container: HTMLDivElement
  let app: ReturnType<typeof createApp>

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('VITE_API_HOST', 'https://api.capgo.app')
    vi.stubGlobal('window', {
      location: { hostname: 'console.capgo.com.cn', origin: 'https://console.capgo.com.cn' },
    })
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(() => {
    vi.useRealTimers()
    app?.unmount()
    container.remove()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('shows the China API MCP URL on console.capgo.com.cn', async () => {
    app = createApp(McpConnectCard)
    app.mount(container)
    await nextTick()
    const code = container.querySelector('[data-test="mcp-connect-copy-url"] code')
    expect(code?.textContent).toBe('https://api.capgo.com.cn/mcp')
  })

  it('copies the China MCP URL to the clipboard when the button is clicked', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    app = createApp(McpConnectCard)
    app.mount(container)
    await nextTick()
    const button = container.querySelector('[data-test="mcp-connect-copy-url"]') as HTMLButtonElement
    button.click()
    await nextTick()
    expect(writeText).toHaveBeenCalledWith('https://api.capgo.com.cn/mcp')
  })

  it('supports compact mode with explicit orgId and resets copied feedback after timeout', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    app = createApp(McpConnectCard, { compact: true, orgId: 'org-mobile-42' })
    app.mount(container)
    await nextTick()

    expect(container.querySelector('h2')).toBeNull()
    const button = container.querySelector('[data-test="mcp-connect-copy-url"]') as HTMLButtonElement
    expect(button.getAttribute('aria-label')).toBeNull()
    expect(button.textContent).toContain('https://api.capgo.com.cn/mcp')
    expect(button.textContent).toContain('copy')

    button.click()
    await Promise.resolve()
    await nextTick()

    expect(button.textContent).toContain('copied-to-clipboard')
    expect(sendEventMock).toHaveBeenCalledWith({
      channel: 'console-mcp',
      event: 'MCP Connect URL Copied',
      org_id: 'org-mobile-42',
    })

    await vi.advanceTimersByTimeAsync(2500)
    await nextTick()
    expect(button.textContent).toContain('copy')
    expect(button.textContent).not.toContain('copied-to-clipboard')
  })
})