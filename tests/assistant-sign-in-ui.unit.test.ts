// @vitest-environment happy-dom

import type { App } from 'vue'
import type { ChatGptCredentials } from '../src/services/chatgptAuth'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import en from '../messages/en.json'
import AssistantChat from '../src/components/assistant/AssistantChat.vue'
import DialogV2 from '../src/components/DialogV2.vue'
import { AssistantUpstreamError } from '../src/services/assistantAgent'
import { CHATGPT_REDIRECT_URI } from '../src/services/chatgptAuth'
import { pushEvent } from '../src/services/posthog'

const mocks = vi.hoisted(() => ({
  nativePlatform: vi.fn(() => false),
  createKey: vi.fn(async () => 'assistant-key'),
  loadKey: vi.fn(() => ''),
  saveKey: vi.fn(),
  beginSignIn: vi.fn(async () => 'https://auth.openai.com/test-sign-in'),
  completeSignIn: vi.fn(),
  loadCredentials: vi.fn<() => ChatGptCredentials | null>(() => null),
  getAccessToken: vi.fn(async () => 'test-access-token'),
  signOut: vi.fn(),
  runAssistant: vi.fn(),
  openWebView: vi.fn(async () => {}),
  closeWebView: vi.fn(async () => {}),
  browserListeners: new Map<string, (event: { url: string }) => void>(),
  removeListener: vi.fn(async () => {}),
}))

vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'web', isNativePlatform: mocks.nativePlatform }, CapacitorHttp: {} }))
vi.mock('@capgo/capacitor-inappbrowser', () => ({
  InAppBrowser: {
    openWebView: mocks.openWebView,
    close: mocks.closeWebView,
    addListener: vi.fn(async (name: string, handler: (event: { url: string }) => void) => {
      mocks.browserListeners.set(name, handler)
      return { remove: mocks.removeListener }
    }),
  },
}))
vi.mock('~/services/posthog', () => ({ pushEvent: vi.fn() }))
vi.mock('~/services/console', () => ({ getConsoleApiHost: () => 'https://api.capgo.test', useConsole: () => ({}) }))
vi.mock('~/stores/main', () => ({ useMainStore: () => main }))
vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => organization,
}))
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ push: vi.fn() }) }))
vi.mock('~/services/assistant', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/services/assistant')>(),
  createAssistantKey: mocks.createKey,
  loadAssistantKey: mocks.loadKey,
  saveAssistantKey: mocks.saveKey,
}))
vi.mock('~/services/chatgptAuth', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/services/chatgptAuth')>(),
  beginChatGptSignIn: mocks.beginSignIn,
  completeChatGptSignIn: mocks.completeSignIn,
  loadChatGptCredentials: mocks.loadCredentials,
  getChatGptAccessToken: mocks.getAccessToken,
  signOutChatGpt: mocks.signOut,
}))
vi.mock('~/services/assistantAgent', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/services/assistantAgent')>(),
  runAssistant: mocks.runAssistant,
}))

const main = reactive({ user: { id: 'assistant-ui-test-user' } })
const organization = reactive({ organizations: [], awaitInitialLoad: async () => {}, currentOrganization: { gid: 'a', name: 'Demo', logo: '' } })
const route = reactive({ fullPath: '/dashboard', params: { app: '' } })
const savedCredentials: ChatGptCredentials = {
  clientId: 'test-client', email: 'assistant-ui@example.com', accessToken: 'test-access-token',
  refreshToken: 'test-refresh-token', expiresAt: Date.now() + 3600_000, scopes: [],
}
const popup = { location: { href: '' }, close: vi.fn() }
let app: App | undefined

async function flushUpdates() {
  await Promise.resolve()
  await nextTick()
  await nextTick()
}

function element<Kind extends HTMLElement = HTMLButtonElement>(selector: string): Kind {
  const found = document.querySelector<Kind>(selector)
  expect(found, selector).not.toBeNull()
  return found!
}

async function mountAssistant() {
  app = createApp({ render: () => [h(DialogV2), h(AssistantChat)] })
  app.use(createPinia())
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en } }))
  const container = document.createElement('div')
  document.body.appendChild(container)
  app.mount(container)
  element('[data-test="assistant-toggle"]').click()
  await flushUpdates()
}

async function requestSignIn() {
  await mountAssistant()
  element('[data-test="assistant-chatgpt-button"]').click()
  await flushUpdates()
}

beforeEach(() => {
  vi.clearAllMocks()
  main.user.id = 'assistant-ui-test-user'
  organization.currentOrganization = { gid: 'a', name: 'Demo', logo: '' }
  route.fullPath = '/dashboard'
  route.params.app = ''
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  mocks.nativePlatform.mockReturnValue(false)
  mocks.loadCredentials.mockReturnValue(null)
  mocks.loadKey.mockReturnValue('')
  mocks.browserListeners.clear()
  mocks.completeSignIn.mockResolvedValue(savedCredentials)
  popup.location.href = ''
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window)
  vi.stubGlobal('useRoute', () => route)
})

afterEach(() => {
  app?.unmount()
  app = undefined
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('assistant provisional replies', () => {
  async function submit(text: string) {
    const input = element<HTMLTextAreaElement>('[data-test="assistant-input"]')
    input.value = text
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flushUpdates()
    input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  }

  async function startReply() {
    mocks.loadCredentials.mockReturnValue(savedCredentials)
    mocks.loadKey.mockReturnValue('existing-assistant-key')
    let finish!: (value: unknown) => void
    mocks.runAssistant.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await mountAssistant()
    await submit('Hello')
    await vi.waitFor(() => expect(mocks.runAssistant).toHaveBeenCalledOnce())
    const { onPreview, messages } = mocks.runAssistant.mock.calls[0][0]
    return { onPreview, messages, finish }
  }

  it('keeps streaming across a logo refresh, but ignores late updates after leaving an app', async () => {
    const { onPreview, finish } = await startReply()
    onPreview('First')
    await flushUpdates()
    organization.currentOrganization = { ...organization.currentOrganization, logo: 'signed-logo' }
    await flushUpdates()
    expect(element('[data-test="assistant-preview"]').textContent).toBe('First')
    onPreview('First line')
    await flushUpdates()
    expect(element('[data-test="assistant-preview"]').textContent).toBe('First line')

    route.params.app = 'other'
    route.params.app = ''
    onPreview('Stale')
    await flushUpdates()
    expect(document.querySelector('[data-test="assistant-preview"]')).toBeNull()
    finish({ reply: 'Final', cards: [], actions: [] })
    await flushUpdates()
  })

  it.each([true, false])('keeps the confirmed action and its history across organizations (success: %s)', async (ok) => {
    const { finish } = await startReply()
    const confirm = { tool: 'capgo_delete_channel', arguments: { appId: 'com.example.app', channel: 'beta' } }
    const title = 'Delete channel'
    finish({ reply: 'Please confirm', cards: [{ type: 'confirm', title, description: 'Delete beta', ...confirm }], actions: [] })
    await flushUpdates()
    let complete!: (value: unknown) => void
    mocks.runAssistant.mockReturnValueOnce(new Promise(resolve => { complete = resolve }))
    element('[data-test="assistant-confirm-card"] button').click()
    await vi.waitFor(() => expect(mocks.runAssistant).toHaveBeenCalledTimes(2))
    const turn = mocks.runAssistant.mock.calls[1][0]
    expect(turn.confirm).toEqual(confirm)
    expect(turn.context.orgId).toBe('a')
    turn.onPreview('In progress')
    await flushUpdates()
    expect(element('[data-test="assistant-preview"]').textContent).toBe('In progress')
    organization.currentOrganization = { gid: 'b', name: 'Other', logo: '' }
    turn.onPreview('Stale')
    await flushUpdates()
    expect(document.querySelector('[data-test="assistant-preview"]')).toBeNull()

    const reply = ok ? 'Deleted beta' : 'Could not delete beta'
    complete({ reply, cards: [], actions: [{ tool: confirm.tool, title, ok }] })
    await flushUpdates()
    expect(element('[data-test="assistant-messages"] span').textContent?.trim()).toBe(title)
    expect(element('[data-test="assistant-messages"]').textContent).toContain(reply)
    mocks.runAssistant.mockResolvedValueOnce({ reply: 'Thanks', cards: [], actions: [] })
    await submit('Next')
    await vi.waitFor(() => expect(mocks.runAssistant).toHaveBeenCalledTimes(3))
    const next = mocks.runAssistant.mock.calls[2][0]
    expect(next.context.orgId).toBe('b')
    expect(next.messages.slice(-2)).toEqual([{ role: 'assistant', content: reply }, { role: 'user', content: 'Next' }])
    expect(mocks.runAssistant.mock.calls.filter(([options]) => options.confirm)).toHaveLength(1)
  })

  it('shows a request error after switching organizations', async () => {
    const { finish } = await startReply()
    organization.currentOrganization.gid = 'b'
    finish(Promise.reject(new AssistantUpstreamError('assistant_session_required')))
    await vi.waitFor(() => expect(element('[data-test="assistant-messages"]').textContent).toContain(en['assistant-session-required']))
  })

  it.each([false, true])('follows growing replies only while at the bottom (return to bottom: %s)', async (resume) => {
    const { onPreview, finish } = await startReply()
    const panel = element<HTMLElement>('[data-test="assistant-messages"]')
    Object.defineProperties(panel, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => panel.querySelector('[data-test="assistant-preview"]') ? 1100 : 1000 },
    })
    panel.scrollTop = 600
    const scroll = vi.spyOn(panel, 'scrollTo')
    onPreview('First line')
    await flushUpdates()
    expect(scroll).toHaveBeenCalledWith({ top: 1100, behavior: 'instant' })

    scroll.mockClear()
    panel.scrollTop = 200
    onPreview('First line and more')
    await flushUpdates()
    expect(scroll).not.toHaveBeenCalled()
    if (resume)
      panel.scrollTop = 700
    onPreview('First line and more text')
    await flushUpdates()
    expect(scroll).toHaveBeenCalledTimes(resume ? 1 : 0)
    onPreview('')
    await flushUpdates()
    finish({ reply: 'Final', cards: [], actions: [] })
    await flushUpdates()
    expect(scroll).toHaveBeenCalledTimes(resume ? 2 : 0)
  })

  it.each([
    ['navigation', true],
    ['navigation', false],
    ['tool', true],
    ['tool', false],
    ['no preview', true],
    ['no preview', false],
  ] as const)('uses the reader position at completion after %s (at bottom: %s)', async (scenario, atBottom) => {
    const { onPreview, finish } = await startReply()
    const panel = element<HTMLElement>('[data-test="assistant-messages"]')
    Object.defineProperties(panel, {
      clientHeight: { value: 400 },
      scrollHeight: { value: 1000 },
    })
    if (scenario !== 'no preview') {
      // Start in the opposite position so the last preview measurement is stale.
      panel.scrollTop = atBottom ? 200 : 600
      onPreview('Partial reply')
      await flushUpdates()
      if (scenario === 'navigation')
        route.fullPath = '/apps'
      else
        onPreview('')
      await flushUpdates()
    }
    expect(panel.querySelector('[data-test="assistant-preview"]')).toBeNull()
    panel.scrollTop = atBottom ? 600 : 200
    const scroll = vi.spyOn(panel, 'scrollTo')
    finish({ reply: 'Final', cards: [], actions: [] })
    await flushUpdates()
    expect(panel.textContent).toContain('Final')
    expect(scroll).toHaveBeenCalledTimes(atBottom ? 1 : 0)
  })

  it.each([
    ['following', true],
    ['following', false],
    ['rotation', true],
    ['rotation', false],
    ['reading during rotation', true],
    ['reading before rotation', false],
    ['reading with a pending scroll on rotation', true],
    ['reading with a small scroll on rotation', true],
    ['reading with a small scroll on rotation', false],
    ['within bottom tolerance on rotation', true],
    ['finishes before resize notification', false],
    ['reading before resize', true],
    ['reading during resize', true],
    ['returned during resize', true],
    ['reading at finish', false],
    ['returned at finish', false],
    ['reading after resize', false],
    ['returned to bottom', true],
  ] as const)('respects the reader when the panel shrinks (%s, preview: %s)', async (scenario, streaming) => {
    const observers = new Map<Element, () => void>()
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: (entries: { target: Element, contentRect: { width: number } }[]) => void) {}
      observe(target: Element) {
        observers.set(target, () => this.callback([{ target, contentRect: { width: target.clientWidth - 32 } }]))
      }

      disconnect() {
        observers.clear()
      }
    })
    const { onPreview, finish } = await startReply()
    const panel = element<HTMLElement>('[data-test="assistant-messages"]')
    let height = 474
    let width = 364
    let contentHeight = 1000
    Object.defineProperties(panel, {
      clientHeight: { get: () => height },
      clientWidth: { get: () => width },
      scrollHeight: { get: () => contentHeight },
    })
    function scroll(top: number) {
      panel.scrollTop = top
      panel.dispatchEvent(new Event('scroll'))
    }
    const scrollTo = vi.spyOn(panel, 'scrollTo').mockImplementation(() => scroll(contentHeight - height))
    const startedAbove = scenario.startsWith('reading before') || scenario.startsWith('returned')
    scroll(startedAbove ? 200 : 526)
    observers.get(panel)?.()
    await flushUpdates()
    if (streaming)
      onPreview('First')
    await flushUpdates()
    height = 202
    if (scenario.endsWith('rotation')) {
      // The panel has widened, but the message column should still have its
      // portrait width when the pending scroll is delivered.
      width = 418
      if (scenario === 'reading with a pending scroll on rotation')
        panel.scrollTop -= 300
      if (scenario === 'reading with a small scroll on rotation')
        panel.scrollTop -= 4
      if (scenario === 'within bottom tolerance on rotation')
        panel.scrollTop -= 2
      window.dispatchEvent(new Event('resize'))
      expect(panel.style.gridTemplateColumns).toContain('332px')
      scroll(scenario === 'reading during rotation' ? 100 : panel.scrollTop)
    }
    if (scenario.endsWith('during resize'))
      scroll(scenario.startsWith('reading') ? 200 : 798)
    const readerTop = panel.scrollTop
    if (scenario.endsWith('at finish')) {
      // The reply can finish before either the scroll or resize notification.
      panel.scrollTop = scenario.startsWith('reading') ? 200 : 798
    }
    else if (scenario !== 'finishes before resize notification') {
      const reading = (scenario.startsWith('reading') && scenario !== 'reading after resize') || scenario === 'returned to bottom'
      observers.get(panel)?.()
      if (scenario.endsWith('rotation')) {
        expect(panel.style.gridTemplateColumns).toContain('386px')
        // Simulate Chromium keeping the first visible message anchored as
        // widening changes the height of the messages above it.
        contentHeight -= 182
        panel.scrollTop -= 91
      }
      await flushUpdates()
      const anchoredTop = scenario.endsWith('rotation') ? readerTop - 91 : readerTop
      expect(panel.scrollTop).toBe(reading ? anchoredTop : contentHeight - height)
    }

    if (scenario === 'reading after resize')
      scroll(200)
    if (scenario === 'returned to bottom')
      scroll(798)
    scrollTo.mockClear()
    if (streaming)
      onPreview('First line')
    await flushUpdates()
    finish({ reply: 'Final', cards: [], actions: [] })
    await flushUpdates()
    expect(scrollTo).toHaveBeenCalledTimes(scenario.startsWith('reading') ? 0 : Number(streaming) + 1)
    app!.unmount()
    app = undefined
    expect(observers.size).toBe(0)
  })

  it('reopens at the current bottom and respects scrolling after the last delta', async () => {
    const { onPreview, finish } = await startReply()
    const toggle = element('[data-test="assistant-toggle"]')
    onPreview('First line')
    toggle.click()
    await flushUpdates()
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollTo')
    toggle.click()
    await flushUpdates()
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'instant' }))

    const panel = element<HTMLElement>('[data-test="assistant-messages"]')
    Object.defineProperties(panel, {
      clientHeight: { value: 400 },
      scrollHeight: { value: 2400 },
    })
    panel.scrollTop = 2000
    onPreview('Long reply')
    await flushUpdates()
    expect(scroll).toHaveBeenCalledWith({ top: 2400, behavior: 'instant' })
    scroll.mockClear()
    panel.scrollTop = 1600
    finish({ reply: 'Final', cards: [], actions: [] })
    await flushUpdates()
    expect(scroll).not.toHaveBeenCalled()
    expect(document.querySelector('[data-test="assistant-preview"]')).toBeNull()
  })

  it.each(['complete', 'clear', 'navigate', 'disconnect', 'user', 'key', 'unmount'])('keeps the preview inert and discards stale updates on %s', async (action) => {
    const { onPreview, messages, finish } = await startReply()
    const text = '<button>Confirm</button> ![image](/image) [link](/apps)'
    onPreview(text)
    await flushUpdates()
    const preview = element('[data-test="assistant-preview"]')
    expect(preview.textContent).toBe(text)
    expect(preview.children).toHaveLength(0)
    expect(messages).toEqual([{ role: 'user', content: 'Hello' }])
    if (action === 'clear')
      element(`button[title="${en['assistant-clear']}"]`).click()
    if (action === 'navigate')
      route.fullPath = '/apps'
    if (action === 'user')
      main.user.id = 'other-user'
    if (action === 'key') {
      mocks.loadKey.mockReturnValue('replacement-key')
      element('[data-test="assistant-toggle"]').click()
      await flushUpdates()
      element('[data-test="assistant-toggle"]').click()
      await flushUpdates()
    }
    if (action === 'disconnect') {
      mocks.loadCredentials.mockReturnValue(null)
      element('[data-test="assistant-chatgpt-disconnect"]').click()
    }
    if (action === 'unmount') {
      app!.unmount()
      app = undefined
    }
    if (action !== 'complete') {
      onPreview('late update')
      await flushUpdates()
      expect(document.querySelector('[data-test="assistant-preview"]')).toBeNull()
    }
    finish({ reply: '**Final**', cards: [], actions: [] })
    await flushUpdates()
    expect(document.querySelector('[data-test="assistant-preview"]')).toBeNull()
    expect(document.body.textContent).not.toContain('late update')
    onPreview('after completion')
    await flushUpdates()
    expect(document.querySelector('[data-test="assistant-preview"]')).toBeNull()
    if (action === 'complete' || action === 'navigate')
      expect(element('[data-test="assistant-markdown"] strong').textContent).toBe('Final')
    else
      expect(document.body.textContent).not.toContain('Final')
  })
})

describe('assistant ChatGPT callback instructions', () => {
  it('keeps ChatGPT connected when the Capgo console session expires', async () => {
    mocks.loadCredentials.mockReturnValue(savedCredentials)
    mocks.loadKey.mockReturnValue('existing-assistant-key')
    mocks.runAssistant.mockRejectedValueOnce(new AssistantUpstreamError('assistant_session_required'))
    await mountAssistant()
    const input = element<HTMLTextAreaElement>('[data-test="assistant-input"]')
    input.value = 'Hello'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flushUpdates()
    input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(element('[data-test="assistant-messages"]').textContent).toContain(en['assistant-session-required']))
    expect(element('[data-test="assistant-messages"]').closest('.ph-no-capture')).not.toBeNull()
    expect(mocks.signOut).not.toHaveBeenCalled()
    expect(mocks.saveKey).not.toHaveBeenCalled()
    expect(document.querySelector('[data-test="assistant-chatgpt-button"]')).toBeNull()
    expect(element('[data-test="assistant-chatgpt-indicator"]')).toBeDefined()
    expect(pushEvent).toHaveBeenCalledWith('Assistant Turn Finished', expect.any(String), expect.objectContaining({ outcome: 'error', error_code: 'assistant_session_required' }))
  })

  it('explains the value, privacy and manual callback before opening sign-in or creating a key', async () => {
    await requestSignIn()
    const instructions = element('[data-test="assistant-chatgpt-sign-in-instructions"]')
    expect(instructions.textContent).toContain(en['assistant-chatgpt-sign-in-value'])
    expect(instructions.textContent).toContain(en['assistant-chatgpt-sign-in-privacy-account'])
    expect(instructions.textContent).toContain(en['assistant-chatgpt-sign-in-privacy-proxy'])
    expect(instructions.textContent).toContain(en['assistant-chatgpt-sign-in-privacy-device'])
    expect(instructions.textContent).toContain(en['assistant-chatgpt-sign-in-manual'])
    expect(instructions.textContent).toContain(en['assistant-chatgpt-sign-in-step-copy'])
    expect(instructions.textContent).toContain(en['assistant-chatgpt-sign-in-step-paste'])
    expect(instructions.textContent).toContain(en['assistant-chatgpt-sign-in-private'])
    expect(instructions.textContent).toContain(`${CHATGPT_REDIRECT_URI}?code=…&state=…`)
    expect(element('dialog').getAttribute('aria-modal')).toBe('true')
    expect(window.open).not.toHaveBeenCalled()
    expect(mocks.createKey).not.toHaveBeenCalled()
    expect(mocks.beginSignIn).not.toHaveBeenCalled()
  })

  it('cancels without opening a window or starting authorization', async () => {
    await requestSignIn()
    const cancel = Array.from(document.querySelectorAll<HTMLButtonElement>('dialog button')).find(button => button.textContent?.trim() === en['button-cancel'])
    expect(cancel).toBeDefined()
    cancel!.click()
    await flushUpdates()
    expect(document.querySelector('dialog')).toBeNull()
    expect(window.open).not.toHaveBeenCalled()
    expect(mocks.createKey).not.toHaveBeenCalled()
    expect(mocks.beginSignIn).not.toHaveBeenCalled()
  })

  it('opens the popup synchronously on confirmation and retains the paste flow', async () => {
    await requestSignIn()
    element('[data-test="assistant-chatgpt-sign-in-open"]').click()
    expect(window.open).toHaveBeenCalledOnce()
    await flushUpdates()
    expect(document.querySelector('dialog')).toBeNull()
    expect(mocks.beginSignIn).toHaveBeenCalledWith('assistant-ui-test-user')
    expect(popup.location.href).toBe('https://auth.openai.com/test-sign-in')
    const input = element<HTMLInputElement>('[data-test="assistant-chatgpt-paste-input"]')
    expect(input.closest('.ph-no-capture')).not.toBeNull()
    expect(input.getAttribute('aria-label')).toBe(en['assistant-chatgpt-callback-label'])
    input.value = `${CHATGPT_REDIRECT_URI}?code=test-code&state=test-state&client_id=test-client`
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await flushUpdates()
    element<HTMLFormElement>('[data-test="assistant-chatgpt-paste"]').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flushUpdates()
    expect(mocks.completeSignIn).toHaveBeenCalledWith('assistant-ui-test-user', { code: 'test-code', state: 'test-state', clientId: 'test-client', error: undefined })
    expect(popup.close).toHaveBeenCalledOnce()
    expect(pushEvent).toHaveBeenCalledWith('Assistant Connection Started', expect.any(String), expect.any(Object))
    expect(pushEvent).toHaveBeenCalledWith('Assistant Connection Finished', expect.any(String), expect.objectContaining({ outcome: 'success' }))
    expect(JSON.stringify(vi.mocked(pushEvent).mock.calls)).not.toMatch(/test-code|test-state|test-access-token|test-client/)
  })

  it('dismisses instructions with Escape without closing the assistant', async () => {
    await requestSignIn()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushUpdates()
    expect(document.querySelector('dialog')).toBeNull()
    expect(document.querySelector('[data-test="assistant-panel"]')).not.toBeNull()
    expect(window.open).not.toHaveBeenCalled()
  })

  it('does not show callback instructions when only the Capgo key needs to be recreated', async () => {
    mocks.loadCredentials.mockReturnValue(savedCredentials)
    await requestSignIn()
    expect(document.querySelector('dialog')).toBeNull()
    expect(mocks.createKey).toHaveBeenCalledOnce()
    expect(mocks.beginSignIn).not.toHaveBeenCalled()
    expect(window.open).not.toHaveBeenCalled()
  })

  it('keeps the native automatic callback without copy/paste instructions', async () => {
    mocks.nativePlatform.mockReturnValue(true)
    await requestSignIn()
    await vi.waitFor(() => expect(mocks.openWebView).toHaveBeenCalledOnce())
    expect(document.querySelector('dialog')).toBeNull()
    expect(window.open).not.toHaveBeenCalled()
    mocks.browserListeners.get('urlChangeEvent')?.({ url: `${CHATGPT_REDIRECT_URI}?code=native-code&state=native-state&client_id=test-client` })
    await flushUpdates()
    expect(mocks.completeSignIn).toHaveBeenCalledWith('assistant-ui-test-user', { code: 'native-code', state: 'native-state', clientId: 'test-client', error: undefined })
    expect(mocks.closeWebView).toHaveBeenCalledOnce()
    expect(pushEvent).toHaveBeenCalledWith('Assistant Connection Finished', expect.any(String), expect.objectContaining({ outcome: 'success' }))
  })
})
