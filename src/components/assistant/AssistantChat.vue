<script setup lang="ts">
import type { AssistantAction, AssistantCard, AssistantTurn } from '~/services/assistant'
import type { ChatGptCredentials } from '~/services/chatgptAuth'
import type { ChatGptCallback } from '~/utils/chatgptCallback'
import { Capacitor } from '@capacitor/core'
import { onKeyStroke, useEventListener, useLocalStorage, useResizeObserver } from '@vueuse/core'
import { computed, nextTick, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import chatGptLogoWhite from '~/assets/assistant/chatgpt-logo-white.svg'
import IconExclamationTriangle from '~/icons/alert-triangle.svg?component'
import IconArrowRight from '~/icons/arrow-right.svg?component'
import IconArrowUp from '~/icons/arrow-up.svg?component'
import IconCheckCircle from '~/icons/check-circle.svg?component'
import IconLinkSlash from '~/icons/link-slash.svg?component'
import IconChatBubble from '~/icons/messages.svg?component'
import IconQuestion from '~/icons/question.svg?component'
import IconSparkles from '~/icons/sparkles.svg?component'
import IconTrash from '~/icons/trash.svg?component'
import IconClose from '~/icons/x.svg?component'
import { AssistantKeyError, createAssistantKey, loadAssistantKey, saveAssistantKey } from '~/services/assistant'
import { AssistantUpstreamError, runAssistant } from '~/services/assistantAgent'
import { assistantAnalytics } from '~/services/assistantAnalytics'
import { beginChatGptSignIn, CHATGPT_MANAGE_USAGE_URL, CHATGPT_REDIRECT_URI, ChatGptAuthError, completeChatGptSignIn, getChatGptAccessToken, loadChatGptCredentials, signOutChatGpt } from '~/services/chatgptAuth'
import { useConsole } from '~/services/console'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'
import { parseChatGptCallback } from '~/utils/chatgptCallback'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'
import AssistantMarkdown from './AssistantMarkdown.vue'

interface ChatEntry extends AssistantTurn {
  id: number
  cards: AssistantCard[]
  actions: AssistantAction[]
  error?: boolean
  /** ChatGPT plan limit reached: shown as the "Usage limit reached" card from OpenAI's guidelines. */
  usageLimit?: boolean
  /** Question / confirm cards stay clickable until the user answers once. */
  answered?: boolean
}

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const capgo = useConsole()
const dialogStore = useDialogV2Store()
const main = useMainStore()
const organizationStore = useOrganizationStore()

const open = ref(false)
const input = ref('')
const loading = ref(false)
const connecting = ref(false)
const connectError = ref('')
const entries = ref<ChatEntry[]>([])
/** Web: the sign-in window lands on a loopback address the user pastes back here. */
const pasteStep = ref<{ redirectUri: string } | null>(null)
const pasteValue = ref('')
let signInWindow: Window | null = null
const showWelcome = ref(false)
const welcomeSeen = useLocalStorage('capgo-assistant-chatgpt-welcome-seen', false)
const scroller = useTemplateRef<HTMLElement>('scroller')
const inputEl = useTemplateRef<HTMLTextAreaElement>('inputEl')
let nextId = 1
let finishConnection: ReturnType<typeof assistantAnalytics.start> | undefined

function connectionFinished(outcome: 'success' | 'error' | 'cancelled', code = '') {
  finishConnection?.(outcome, code)
  finishConnection = undefined
}

function analyticsErrorCode(error: unknown) {
  if (error instanceof AssistantUpstreamError)
    return error.code
  if (error instanceof ChatGptAuthError || error instanceof AssistantKeyError)
    return error.message
  return 'unknown'
}

const userId = computed(() => main.user?.id ?? main.auth?.id ?? '')
// Everything the assistant needs stays on this device: the Capgo API key and the ChatGPT tokens.
const apikey = ref('')
const credentials = ref<ChatGptCredentials | null>(null)
const chatgpt = computed(() => ({ connected: !!credentials.value, email: credentials.value?.email ?? '' }))
const needsConnect = computed(() => !apikey.value || !credentials.value)
const signInDialogId = 'assistant-chatgpt-sign-in'

function reloadLocalState() {
  apikey.value = userId.value ? loadAssistantKey(userId.value) : ''
  credentials.value = userId.value ? loadChatGptCredentials(userId.value) : null
}
watch(userId, reloadLocalState, { immediate: true })

const suggestions = computed(() => [
  t('assistant-suggestion-where'),
  t('assistant-suggestion-latest'),
  t('assistant-suggestion-devices'),
])

const pageContext = computed(() => {
  const appParam = 'app' in route.params ? route.params.app : undefined
  const org = organizationStore.currentOrganization
  return {
    path: route.fullPath,
    orgId: org?.gid,
    orgName: org?.name,
    appId: typeof appParam === 'string' ? appParam : undefined,
  }
})

const preview = ref('')
let turnId = 0
let previewTurn = 0

function clearPreview() {
  previewTurn = 0
  preview.value = ''
}

function invalidateTurn() {
  turnId++
  clearPreview()
}

watch([userId, apikey, needsConnect], invalidateTurn, { flush: 'sync' })
// Navigation retires only the preview. A confirmed action may already have run.
watch([() => pageContext.value.path, () => pageContext.value.appId, () => pageContext.value.orgId], clearPreview, { flush: 'sync' })
onUnmounted(invalidateTurn)

let observedSize: { width: number, height: number } | undefined
let followOnResize = true
let lastScrollTop = 0

function atBottom() {
  const panel = scroller.value
  if (!panel || panel.scrollHeight - panel.clientHeight - panel.scrollTop <= 2)
    return true
  // A resize can move the bottom before either notification. Don't follow if
  // the reader also moved up, even if the reply finishes in this frame.
  return followOnResize && panel.scrollTop >= lastScrollTop && !!observedSize
    && (panel.clientWidth !== observedSize.width || panel.clientHeight !== observedSize.height)
}

// A wider viewport can rewrap messages and move the browser's scroll anchor
// up. Measure the new position before scroll events and ResizeObserver run.
useEventListener('resize', () => {
  const panel = scroller.value
  if (!loading.value || !followOnResize || !panel || !observedSize || panel.clientWidth <= observedSize.width)
    return
  // Don't absorb a pending scroll beyond the previously visible reply.
  if (panel.scrollHeight - panel.scrollTop <= observedSize.height + 2)
    lastScrollTop = panel.scrollTop
})
useEventListener(scroller, 'scroll', () => {
  followOnResize = atBottom()
  lastScrollTop = scroller.value?.scrollTop ?? 0
})
useResizeObserver(scroller, () => {
  const panel = scroller.value
  if (!panel)
    return
  followOnResize = atBottom()
  observedSize = { width: panel.clientWidth, height: panel.clientHeight }
  if (loading.value && followOnResize)
    void scrollToBottom('instant')
})

async function scrollToBottom(behavior: ScrollBehavior = 'smooth') {
  await nextTick()
  followOnResize = true
  scroller.value?.scrollTo({ top: scroller.value.scrollHeight, behavior })
  lastScrollTop = scroller.value?.scrollTop ?? 0
}

function toggle() {
  open.value = !open.value
  if (open.value)
    nextTick(() => inputEl.value?.focus())
}

onKeyStroke('j', (event) => {
  if (!(event.metaKey || event.ctrlKey))
    return
  event.preventDefault()
  toggle()
})
useEventListener('keydown', (event) => {
  if (event.key === 'Escape' && open.value && !dialogStore.showDialog)
    open.value = false
}, { capture: true })

/**
 * Native app: same as the Capgo browser app. OpenAI only accepts an http://127.0.0.1 redirect, so the
 * sign-in runs in an in-app web view where 127.0.0.1 is blocked and the code is read from the
 * intercepted redirect URL.
 */
async function signInNative(url: string): Promise<ChatGptCallback> {
  const { InAppBrowser } = await import('@capgo/capacitor-inappbrowser')
  return new Promise<ChatGptCallback>((resolve, reject) => {
    let settled = false
    const handles: Array<Promise<{ remove: () => Promise<void> }>> = []
    const finish = (callback: ChatGptCallback | null) => {
      if (settled)
        return
      settled = true
      handles.forEach(handle => handle.then(h => h.remove()).catch(() => {}))
      if (callback) {
        InAppBrowser.close().catch(() => {})
        resolve(callback)
      }
      else {
        reject(new ChatGptAuthError('access_denied'))
      }
    }
    handles.push(InAppBrowser.addListener('urlChangeEvent', (event) => {
      const callback = parseChatGptCallback(event.url, CHATGPT_REDIRECT_URI)
      if (callback)
        finish(callback)
    }))
    handles.push(InAppBrowser.addListener('closeEvent', () => finish(null)))
    InAppBrowser.openWebView({ url, title: t('assistant-chatgpt-continue'), blockedHosts: ['127.0.0.1'] }).catch(reject)
  })
}

function signInErrorMessage(error: unknown): string {
  if (error instanceof AssistantKeyError)
    return t('assistant-connect-no-org')
  if (error instanceof ChatGptAuthError && error.message === 'access_denied')
    return t('assistant-chatgpt-denied')
  if (error instanceof ChatGptAuthError && error.message === 'chatgpt_plan_usage_not_granted')
    return t('assistant-chatgpt-not-eligible')
  return t('assistant-connect-failed')
}

async function finishSignIn(callback: ChatGptCallback) {
  credentials.value = await completeChatGptSignIn(userId.value, callback)
  pasteStep.value = null
  pasteValue.value = ''
  signInWindow?.close()
  signInWindow = null
  showWelcome.value = !welcomeSeen.value
  connectionFinished('success')
}

function requestConnect() {
  if (!userId.value || connecting.value)
    return
  if (Capacitor.isNativePlatform() || credentials.value) {
    void connect()
    return
  }
  dialogStore.openDialog({
    id: signInDialogId,
    title: t('assistant-chatgpt-sign-in-title'),
    description: t('assistant-chatgpt-sign-in-description'),
    size: '2xl',
    buttons: [
      { text: t('button-cancel'), role: 'cancel' },
      {
        text: t('assistant-chatgpt-sign-in-open'),
        role: 'primary',
        id: 'assistant-chatgpt-sign-in-open',
        handler: () => { void connect() },
      },
    ],
  })
}

async function connect() {
  if (!userId.value)
    return
  connectionFinished('cancelled')
  finishConnection = assistantAnalytics.start('Connection', 'connect')
  connecting.value = true
  connectError.value = ''
  // Popups must open inside the click; the address is set once it is built.
  const web = !Capacitor.isNativePlatform()
  signInWindow = web && !credentials.value ? window.open('', 'capgo-chatgpt-sign-in', 'popup,width=520,height=760') : null
  try {
    // The Capgo API key lets the assistant run MCP tools on the user's orgs.
    if (!apikey.value) {
      await organizationStore.awaitInitialLoad()
      apikey.value = await createAssistantKey(capgo, userId.value, organizationStore.organizations)
      saveAssistantKey(userId.value, apikey.value)
    }
    if (!credentials.value) {
      const url = await beginChatGptSignIn(userId.value)
      if (!web) {
        await finishSignIn(await signInNative(url))
      }
      else {
        if (signInWindow)
          signInWindow.location.href = url
        else
          window.open(url, '_blank', 'noopener')
        pasteStep.value = { redirectUri: CHATGPT_REDIRECT_URI }
      }
    }
    else {
      connectionFinished('success')
    }
  }
  catch (error) {
    connectionFinished('error', analyticsErrorCode(error))
    console.error('Cannot connect the assistant', error)
    signInWindow?.close()
    signInWindow = null
    connectError.value = signInErrorMessage(error)
  }
  finally {
    connecting.value = false
  }
}

async function submitPaste() {
  finishConnection ??= assistantAnalytics.start('Connection', 'connect')
  const callback = parseChatGptCallback(pasteValue.value, CHATGPT_REDIRECT_URI)
  if (!callback) {
    connectionFinished('error', 'invalid_callback')
    connectError.value = t('assistant-chatgpt-paste-invalid')
    return
  }
  connecting.value = true
  connectError.value = ''
  try {
    await finishSignIn(callback)
  }
  catch (error) {
    connectionFinished('error', analyticsErrorCode(error))
    console.error('Cannot complete ChatGPT sign-in', error)
    connectError.value = signInErrorMessage(error)
  }
  finally {
    connecting.value = false
  }
}

function cancelPaste() {
  connectionFinished('cancelled')
  pasteStep.value = null
  pasteValue.value = ''
  connectError.value = ''
  signInWindow?.close()
  signInWindow = null
}

function showTurnError(error: unknown) {
  if (error instanceof ChatGptAuthError || (error instanceof AssistantUpstreamError && error.code === 'chatgpt_reconnect_required')) {
    // Expired, revoked in ChatGPT settings, or plan usage removed: show "Continue with ChatGPT" again.
    signOutChatGpt(userId.value)
    reloadLocalState()
    connectError.value = t('assistant-chatgpt-reconnect')
    return
  }
  if (error instanceof AssistantUpstreamError && error.code === 'assistant_key_invalid') {
    // The Capgo key was revoked or expired: Connect mints a new one.
    saveAssistantKey(userId.value, '')
    reloadLocalState()
    return
  }
  if (error instanceof AssistantUpstreamError && error.code === 'chatgpt_usage_limit') {
    entries.value.push({ id: nextId++, role: 'assistant', content: '', cards: [], actions: [], usageLimit: true })
    return
  }
  if (error instanceof AssistantUpstreamError && error.code === 'assistant_session_required') {
    entries.value.push({ id: nextId++, role: 'assistant', content: t('assistant-session-required'), cards: [], actions: [], error: true })
    return
  }
  console.error('Assistant request failed', error)
  const content = error instanceof AssistantUpstreamError && error.code === 'chatgpt_not_eligible' ? t('assistant-chatgpt-not-eligible') : t('assistant-error')
  entries.value.push({ id: nextId++, role: 'assistant', content, cards: [], actions: [], error: true })
}

async function run(confirm?: { tool: string, arguments: Record<string, unknown> }) {
  const id = ++turnId
  const context = pageContext.value
  previewTurn = id
  function onPreview(text: string) {
    if (id !== previewTurn)
      return
    // Measure before the bubble grows or disappears. Keep the reader's place if they scrolled up.
    const followReply = atBottom()
    preview.value = text
    if (text && followReply)
      void scrollToBottom('instant')
  }
  const finishTurn = assistantAnalytics.start('Turn', confirm ? 'confirmation' : 'message')
  loading.value = true
  await scrollToBottom('instant')
  try {
    const accessToken = await getChatGptAccessToken(userId.value)
    if (id !== turnId)
      return finishTurn('cancelled')
    if (!accessToken) {
      finishTurn('error', 'chatgpt_reconnect_required')
      reloadLocalState()
      return
    }
    const history = entries.value.filter(entry => !entry.error).map(({ role, content }) => ({ role, content }))
    const response = await runAssistant({ accessToken, apikey: apikey.value, messages: history, context, confirm, onPreview })
    if (id !== turnId)
      return finishTurn('cancelled')
    entries.value.push({ id: nextId++, role: 'assistant', content: response.reply, cards: response.cards, actions: response.actions })
    finishTurn('success')
  }
  catch (error) {
    if (id !== turnId)
      return finishTurn('cancelled')
    finishTurn('error', analyticsErrorCode(error))
    showTurnError(error)
  }
  finally {
    // The reader can scroll after a tool or navigation clears the preview.
    const followReply = atBottom()
    clearPreview()
    loading.value = false
    if (followReply)
      await scrollToBottom()
    inputEl.value?.focus()
  }
}

function send(text = input.value) {
  const content = text.trim()
  if (!content || loading.value)
    return
  input.value = ''
  entries.value.push({ id: nextId++, role: 'user', content, cards: [], actions: [] })
  run()
}

function answer(entry: ChatEntry, option: string) {
  entry.answered = true
  send(option)
}

function confirmAction(entry: ChatEntry, card: Extract<AssistantCard, { type: 'confirm' }>) {
  entry.answered = true
  entries.value.push({ id: nextId++, role: 'user', content: t('assistant-confirmed', { action: card.title }), cards: [], actions: [] })
  run({ tool: card.tool, arguments: card.arguments })
}

function cancelAction(entry: ChatEntry) {
  entry.answered = true
  send(t('assistant-cancelled'))
}

function go(path: string) {
  router.push(path)
  // Keep the chat open on large screens so the user can continue; close it on phones where it covers the page.
  if (window.innerWidth < 640)
    open.value = false
}

function onEnter(event: KeyboardEvent) {
  if (event.shiftKey || event.isComposing)
    return
  event.preventDefault()
  send()
}

function clear() {
  invalidateTurn()
  entries.value = []
}

function disconnect() {
  assistantAnalytics.disconnected()
  signOutChatGpt(userId.value)
  reloadLocalState()
}

function dismissWelcome() {
  showWelcome.value = false
  welcomeSeen.value = true
}

watch(open, (value) => {
  if (!value)
    return
  reloadLocalState()
  assistantAnalytics.opened(!needsConnect.value)
  void scrollToBottom(loading.value ? 'instant' : 'smooth')
})
</script>

<template>
  <div class="pointer-events-none fixed inset-x-0 top-0 bottom-[var(--cap-native-navigation-bottom,0px)] z-40 flex items-end justify-end p-3 sm:p-5" data-test="assistant-root">
    <section
      v-if="open"
      class="ph-no-capture pointer-events-auto mb-16 flex h-[min(640px,calc(100dvh-var(--cap-native-navigation-bottom,0px)-7rem))] w-full flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl sm:w-[420px] dark:border-slate-700 dark:bg-slate-800"
      role="dialog"
      :aria-label="t('assistant-title')"
      data-test="assistant-panel"
    >
      <header class="flex items-center gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-700">
        <span class="flex h-8 w-8 items-center justify-center rounded-full bg-azure-500/10 text-azure-500">
          <IconSparkles class="h-4 w-4" />
        </span>
        <div class="min-w-0 flex-1">
          <h2 class="text-sm font-semibold text-slate-900 dark:text-white">
            {{ t('assistant-title') }}
          </h2>
          <p class="truncate text-xs text-slate-500 dark:text-slate-400">
            {{ t('assistant-subtitle') }}
          </p>
        </div>
        <button
          v-if="chatgpt.connected"
          type="button"
          class="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-700 dark:hover:text-slate-200"
          :aria-label="t('assistant-chatgpt-disconnect')"
          :title="t('assistant-chatgpt-disconnect')"
          data-test="assistant-chatgpt-disconnect"
          @click="disconnect"
        >
          <IconLinkSlash class="h-4 w-4" />
        </button>
        <button
          v-if="entries.length"
          type="button"
          class="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-700 dark:hover:text-slate-200"
          :aria-label="t('assistant-clear')"
          :title="t('assistant-clear')"
          @click="clear"
        >
          <IconTrash class="h-4 w-4" />
        </button>
        <button
          type="button"
          class="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-700 dark:hover:text-slate-200"
          :aria-label="t('close')"
          @click="open = false"
        >
          <IconClose class="h-5 w-5" />
        </button>
      </header>

      <!-- Connect: ChatGPT pays for the model, a revocable Capgo API key runs the MCP tools -->
      <div v-if="needsConnect" class="flex flex-1 flex-col justify-center gap-4 p-6" data-test="assistant-connect">
        <div class="flex h-12 w-12 items-center justify-center rounded-2xl bg-azure-500/10 text-azure-500">
          <IconChatBubble class="h-6 w-6" />
        </div>
        <div>
          <h3 class="text-base font-semibold text-slate-900 dark:text-white">
            {{ t('assistant-chatgpt-connect-title') }}
          </h3>
          <p class="mt-1 text-sm text-slate-600 dark:text-slate-300">
            {{ t('assistant-chatgpt-connect-description') }}
          </p>
        </div>
        <p v-if="connectError" class="text-sm text-red-600 dark:text-red-400">
          {{ connectError }}
        </p>
        <!-- Web sign-in with the dynamic client: OpenAI redirects to a loopback address that only the user can see -->
        <form v-if="pasteStep" class="space-y-3" data-test="assistant-chatgpt-paste" @submit.prevent="submitPaste">
          <ol class="list-decimal space-y-1 pl-5 text-sm text-slate-600 dark:text-slate-300">
            <li>{{ t('assistant-chatgpt-paste-step-sign-in') }}</li>
            <li>{{ t('assistant-chatgpt-paste-step-copy') }}</li>
            <li>{{ t('assistant-chatgpt-paste-step-paste') }}</li>
          </ol>
          <input
            v-model="pasteValue"
            type="url"
            class="d-input d-input-bordered w-full font-mono text-xs"
            :placeholder="`${pasteStep.redirectUri}?code=…`"
            autocomplete="off"
            :aria-label="t('assistant-chatgpt-callback-label')"
            data-test="assistant-chatgpt-paste-input"
          >
          <div class="flex gap-2">
            <button type="submit" class="d-btn d-btn-primary flex-1" :disabled="connecting || !pasteValue.trim()">
              <Spinner v-if="connecting" inline class="size-5" />
              {{ t('assistant-chatgpt-paste-submit') }}
            </button>
            <button type="button" class="d-btn d-btn-ghost" @click="cancelPaste">
              {{ t('button-cancel') }}
            </button>
          </div>
        </form>
        <button
          v-else
          type="button"
          class="flex h-11 items-center justify-center gap-2 rounded-full bg-black px-5 text-sm font-medium text-white transition hover:bg-neutral-800 disabled:opacity-60"
          :disabled="connecting"
          data-test="assistant-chatgpt-button"
          @click="requestConnect"
        >
          <Spinner v-if="connecting" inline class="size-5" />
          <img v-else :src="chatGptLogoWhite" alt="" class="h-5 w-5">
          {{ t('assistant-chatgpt-continue') }}
        </button>
        <p v-if="!pasteStep" class="text-xs text-slate-500 dark:text-slate-400">
          {{ t('assistant-chatgpt-connect-note') }}
        </p>
      </div>

      <!-- First sign-in with plan usage (OpenAI UI guidelines) -->
      <div v-else-if="showWelcome" class="flex flex-1 flex-col justify-center gap-4 p-6" data-test="assistant-chatgpt-welcome">
        <div class="flex h-12 w-12 items-center justify-center rounded-2xl bg-black">
          <img :src="chatGptLogoWhite" alt="" class="h-6 w-6">
        </div>
        <div>
          <h3 class="text-base font-semibold text-slate-900 dark:text-white">
            {{ t('assistant-chatgpt-welcome-title') }}
          </h3>
          <p class="mt-1 text-sm text-slate-600 dark:text-slate-300">
            {{ t('assistant-chatgpt-welcome-description') }}
          </p>
        </div>
        <button type="button" class="d-btn d-btn-primary" @click="dismissWelcome">
          {{ t('assistant-chatgpt-welcome-ok') }}
        </button>
      </div>

      <template v-else>
        <div ref="scroller" class="flex-1 space-y-4 overflow-y-auto px-4 py-4" data-test="assistant-messages">
          <div v-if="!entries.length" class="space-y-3">
            <p class="text-sm text-slate-600 dark:text-slate-300">
              {{ t('assistant-empty') }}
            </p>
            <button
              v-for="suggestion in suggestions"
              :key="suggestion"
              type="button"
              class="block w-full rounded-xl border border-slate-200 px-3 py-2 text-left text-sm text-slate-700 hover:border-azure-500 hover:bg-azure-500/5 dark:border-slate-700 dark:text-slate-200"
              @click="send(suggestion)"
            >
              {{ suggestion }}
            </button>
          </div>

          <div v-for="entry in entries" :key="entry.id" class="flex flex-col gap-2" :class="entry.role === 'user' ? 'items-end' : 'items-start'">
            <div
              v-if="entry.actions.length"
              class="flex flex-wrap gap-1"
            >
              <span
                v-for="(action, index) in entry.actions"
                :key="index"
                class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]"
                :class="action.ok ? 'bg-slate-100 text-slate-500 dark:bg-slate-700 dark:text-slate-300' : 'bg-red-50 text-red-600 dark:bg-red-900/30 dark:text-red-300'"
              >
                <IconCheckCircle v-if="action.ok" class="h-3 w-3" />
                <IconExclamationTriangle v-else class="h-3 w-3" />
                {{ action.title }}
              </span>
            </div>
            <div
              v-if="entry.usageLimit"
              class="w-[90%] rounded-xl border border-slate-200 bg-white p-3 shadow-sm dark:border-slate-600 dark:bg-slate-800"
              data-test="assistant-usage-limit"
            >
              <p class="text-sm font-semibold text-slate-900 dark:text-white">
                {{ t('assistant-chatgpt-limit-title') }}
              </p>
              <p class="mt-1 text-xs text-slate-600 dark:text-slate-300">
                {{ t('assistant-chatgpt-limit-description') }}
              </p>
              <a :href="CHATGPT_MANAGE_USAGE_URL" target="_blank" rel="noopener" class="d-btn d-btn-sm d-btn-primary mt-2">
                {{ t('assistant-chatgpt-manage-usage') }}
              </a>
            </div>
            <div
              v-if="entry.content"
              class="min-w-0 max-w-[90%] overflow-x-auto rounded-2xl px-3 py-2 text-sm leading-relaxed"
              :class="entry.role === 'user'
                ? 'bg-azure-500 text-white rounded-br-md'
                : entry.error
                  ? 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-200 rounded-bl-md'
                  : 'bg-slate-100 text-slate-800 dark:bg-slate-700 dark:text-slate-100 rounded-bl-md'"
            >
              <AssistantMarkdown :content="entry.content" />
            </div>

            <template v-for="(card, cardIndex) in entry.cards" :key="cardIndex">
              <a
                v-if="card.type === 'link'"
                :href="resolveRouterHref(router, card.path)"
                class="group flex w-[90%] items-center gap-3 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-left shadow-sm transition hover:border-azure-500 hover:shadow dark:border-slate-600 dark:bg-slate-800"
                data-test="assistant-link-card"
                @click="handleNavigationClick($event, () => go(card.path))"
              >
                <div class="min-w-0 flex-1">
                  <p class="truncate text-sm font-semibold text-slate-900 dark:text-white">
                    {{ card.title }}
                  </p>
                  <p v-if="card.description" class="truncate text-xs text-slate-500 dark:text-slate-400">
                    {{ card.description }}
                  </p>
                  <p class="truncate font-mono text-[11px] text-azure-500">
                    {{ card.path }}
                  </p>
                </div>
                <IconArrowRight class="h-4 w-4 shrink-0 text-slate-400 transition group-hover:translate-x-0.5 group-hover:text-azure-500" />
              </a>

              <div
                v-else-if="card.type === 'question'"
                class="w-[90%] rounded-xl border border-azure-500/40 bg-azure-500/5 p-3"
                data-test="assistant-question-card"
              >
                <p class="mb-2 flex items-start gap-2 text-sm font-medium text-slate-900 dark:text-white">
                  <IconQuestion class="mt-0.5 h-4 w-4 shrink-0 text-azure-500" />
                  {{ card.question }}
                </p>
                <div class="flex flex-wrap gap-2">
                  <button
                    v-for="option in card.options"
                    :key="option"
                    type="button"
                    class="rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:border-azure-500 hover:text-azure-600 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
                    :disabled="entry.answered || loading"
                    @click="answer(entry, option)"
                  >
                    {{ option }}
                  </button>
                </div>
              </div>

              <div
                v-else-if="card.type === 'confirm'"
                class="w-[90%] rounded-xl border border-amber-400/60 bg-amber-50 p-3 dark:bg-amber-900/20"
                data-test="assistant-confirm-card"
              >
                <p class="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                  <IconExclamationTriangle class="h-4 w-4 text-amber-500" />
                  {{ card.title }}
                </p>
                <p class="mt-1 text-xs text-slate-600 dark:text-slate-300">
                  {{ card.description }}
                </p>
                <pre class="mt-2 max-h-28 overflow-auto rounded-md bg-white/70 p-2 font-mono text-[11px] text-slate-600 dark:bg-slate-900/50 dark:text-slate-300">{{ JSON.stringify(card.arguments, null, 1) }}</pre>
                <div class="mt-2 flex gap-2">
                  <button type="button" class="d-btn d-btn-sm d-btn-warning" :disabled="entry.answered || loading" @click="confirmAction(entry, card)">
                    {{ t('assistant-confirm') }}
                  </button>
                  <button type="button" class="d-btn d-btn-sm d-btn-ghost" :disabled="entry.answered || loading" @click="cancelAction(entry)">
                    {{ t('button-cancel') }}
                  </button>
                </div>
              </div>
            </template>
          </div>

          <div
            v-if="loading && preview"
            class="w-fit max-w-[90%] rounded-2xl rounded-bl-md bg-slate-100 px-3 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap text-slate-800 dark:bg-slate-700 dark:text-slate-100"
            data-test="assistant-preview"
          >
            {{ preview }}
          </div>
          <div v-if="loading" class="flex items-center gap-2 text-xs text-slate-500" data-test="assistant-loading">
            <Spinner inline class="size-5" />
            {{ t('assistant-thinking') }}
          </div>
        </div>

        <form class="border-t border-slate-200 p-3 dark:border-slate-700" @submit.prevent="send()">
          <p v-if="chatgpt.connected" class="mb-2 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400" data-test="assistant-chatgpt-indicator">
            <img :src="chatGptLogoWhite" alt="" class="h-3.5 w-3.5 rounded-sm bg-black p-0.5">
            {{ t('assistant-chatgpt-using-plan') }}
            <span v-if="chatgpt.email" class="truncate">· {{ chatgpt.email }}</span>
            <a :href="CHATGPT_MANAGE_USAGE_URL" target="_blank" rel="noopener" class="ml-auto shrink-0 text-azure-500 hover:underline">
              {{ t('assistant-chatgpt-manage-usage') }}
            </a>
          </p>
          <div class="flex items-end gap-2 rounded-xl border border-slate-300 bg-white px-3 py-2 focus-within:border-azure-500 dark:border-slate-600 dark:bg-slate-900">
            <textarea
              ref="inputEl"
              v-model="input"
              rows="1"
              class="max-h-32 flex-1 resize-none border-0 bg-transparent p-0 text-sm text-slate-900 placeholder-slate-400 focus:ring-0 focus:outline-none dark:text-white"
              :placeholder="t('assistant-placeholder')"
              data-test="assistant-input"
              @keydown.enter="onEnter"
            />
            <button
              type="submit"
              class="d-btn d-btn-primary d-btn-square size-8 min-h-8 shrink-0 rounded-lg"
              :disabled="!input.trim() || loading"
              :aria-label="t('assistant-send')"
            >
              <IconArrowUp class="h-4 w-4" />
            </button>
          </div>
        </form>
      </template>
    </section>

    <button
      type="button"
      class="pointer-events-auto absolute right-3 bottom-3 flex h-12 w-12 items-center justify-center rounded-full bg-dusk-500 text-white shadow-lg transition hover:scale-105 sm:right-5 sm:bottom-5 dark:bg-azure-500"
      :aria-label="t('assistant-open')"
      :title="`${t('assistant-open')} (⌘J)`"
      data-test="assistant-toggle"
      @click="toggle"
    >
      <IconClose v-if="open" class="h-5 w-5" />
      <IconSparkles v-else class="h-5 w-5" />
    </button>
  </div>

  <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions.id === signInDialogId" to="#dialog-v2-content" defer>
    <div class="space-y-5 text-sm leading-relaxed text-slate-600 dark:text-slate-300" data-test="assistant-chatgpt-sign-in-instructions">
      <section class="rounded-xl border border-azure-500/20 bg-azure-500/5 p-4 dark:bg-azure-500/10" aria-labelledby="assistant-chatgpt-value-title">
        <h3 id="assistant-chatgpt-value-title" class="mb-1 font-semibold text-slate-900 dark:text-white">
          {{ t('assistant-chatgpt-sign-in-value-title') }}
        </h3>
        <p>{{ t('assistant-chatgpt-sign-in-value') }}</p>
      </section>
      <section aria-labelledby="assistant-chatgpt-privacy-title">
        <h3 id="assistant-chatgpt-privacy-title" class="mb-1 font-semibold text-slate-900 dark:text-white">
          {{ t('assistant-chatgpt-sign-in-privacy-title') }}
        </h3>
        <p>{{ t('assistant-chatgpt-sign-in-privacy-account') }}</p>
        <p class="mt-2">
          {{ t('assistant-chatgpt-sign-in-privacy-proxy') }}
        </p>
        <p class="mt-2">
          {{ t('assistant-chatgpt-sign-in-privacy-device') }}
        </p>
      </section>
      <section class="rounded-xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-800 dark:bg-amber-950/30" aria-labelledby="assistant-chatgpt-manual-title">
        <h3 id="assistant-chatgpt-manual-title" class="mb-1 font-semibold text-slate-900 dark:text-white">
          {{ t('assistant-chatgpt-sign-in-manual-title') }}
        </h3>
        <p>{{ t('assistant-chatgpt-sign-in-manual') }}</p>
      </section>
      <section aria-labelledby="assistant-chatgpt-steps-title">
        <h3 id="assistant-chatgpt-steps-title" class="mb-2 font-semibold text-slate-900 dark:text-white">
          {{ t('assistant-chatgpt-sign-in-steps-title') }}
        </h3>
        <ol class="list-decimal space-y-2 pl-5">
          <li>{{ t('assistant-chatgpt-sign-in-step-sign-in') }}</li>
          <li>{{ t('assistant-chatgpt-sign-in-step-copy') }}</li>
          <li>{{ t('assistant-chatgpt-sign-in-step-paste') }}</li>
        </ol>
      </section>
      <div class="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900">
        <p class="mb-1 text-xs font-medium text-slate-700 dark:text-slate-200">
          {{ t('assistant-chatgpt-callback-label') }}
        </p>
        <code class="break-all text-xs text-slate-600 dark:text-slate-300">{{ CHATGPT_REDIRECT_URI }}?code=…&amp;state=…</code>
        <p class="mt-2 text-xs text-slate-500 dark:text-slate-400">
          {{ t('assistant-chatgpt-sign-in-private') }}
        </p>
      </div>
    </div>
  </Teleport>
</template>
