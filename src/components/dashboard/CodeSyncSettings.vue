<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import PageHeader from '~/components/PageHeader.vue'
import { invokeCapgoApi } from '~/services/capgoApi'
import { FunctionsHttpError } from '~/services/consoleClient'
import { GITHUB_FINE_GRAINED_TOKEN_URL } from '~/utils/mobileOnboarding'
import { parseBranch } from '../../../shared/code-sync-branch'

export interface CodeSyncStatus {
  configured: boolean
  repository: string | null
  repository_url: string | null
  branch: string | null
  account_login: string | null
}

const props = withDefaults(defineProps<{
  appId: string
  embedded?: boolean
  hideHeader?: boolean
  initialRepository?: string
  submitLabel?: string
}>(), {
  embedded: false,
  hideHeader: false,
  initialRepository: '',
  submitLabel: '',
})

const emit = defineEmits<{
  loaded: [status: CodeSyncStatus | null]
  saved: [status: CodeSyncStatus]
  removed: []
  busy: [value: boolean]
}>()

const { t } = useI18n()
const status = ref<CodeSyncStatus | null>(null)
const loading = ref(true)
const busy = ref(false)
watch([busy, loading], () => emit('busy', busy.value || loading.value), { immediate: true, flush: 'sync' })
const feedback = ref('')
const feedbackIsError = ref(false)
const errorDetail = ref('')
let loadGeneration = 0
let unmounted = false
const repositoryValue = computed(() => status.value?.repository ?? props.initialRepository ?? '')
const branchValue = computed(() => status.value?.branch ?? '')
const repositoryInput = ref(repositoryValue.value)
const branchInput = ref(branchValue.value)
const branchField = ref<HTMLInputElement | null>(null)
const invalidBranch = computed(() => !parseBranch(branchInput.value.trim()))
const suggestedBranch = computed(() => parseBranch(branchValue.value) ?? 'main')
const savedRepository = computed(() => (status.value?.repository ?? '').trim())
const tokenRequired = computed(() => {
  if (!status.value?.configured)
    return true
  return repositoryInput.value.trim() !== savedRepository.value
})

watch(repositoryValue, (next) => {
  repositoryInput.value = next
})
watch(branchValue, (next) => {
  branchInput.value = next
})

function formText(values: FormData, name: string): string {
  const value = values.get(name)
  return typeof value === 'string' ? value : ''
}

async function apiErrorDetail(error: unknown): Promise<string> {
  if (error instanceof FunctionsHttpError && error.context instanceof Response) {
    const body = await error.context.clone().json().catch(() => null) as { message?: unknown, error?: unknown } | null
    if (typeof body?.message === 'string' && body.message.trim())
      return body.message.trim()
    if (typeof body?.error === 'string' && body.error.trim())
      return body.error.trim()
  }
  return error instanceof Error ? error.message : ''
}

async function load() {
  const { data, error } = await invokeCapgoApi<CodeSyncStatus>(`build/code-sync?app_id=${encodeURIComponent(props.appId)}`, { method: 'GET' })
  if (error)
    throw error
  status.value = data
}

async function save(event: SubmitEvent) {
  if (busy.value || loading.value)
    return
  const form = event.currentTarget as HTMLFormElement
  const values = new FormData(form)
  const branch = formText(values, 'branch').trim()
  if (!parseBranch(branch)) {
    branchInput.value = branch
    branchField.value?.focus()
    return
  }
  busy.value = true
  feedback.value = ''
  feedbackIsError.value = false
  errorDetail.value = ''
  try {
    const { data, error } = await invokeCapgoApi<CodeSyncStatus>('build/code-sync/session', {
      method: 'PUT',
      retries: 0,
      body: {
        app_id: props.appId,
        repository: formText(values, 'repository'),
        branch: branch || undefined,
        token: formText(values, 'token'),
        create: values.get('create') === 'on',
      },
    })
    if (error)
      throw error
    status.value = data
    const tokenInput = form.elements.namedItem('token')
    if (tokenInput instanceof HTMLInputElement)
      tokenInput.value = ''
    const createInput = form.elements.namedItem('create')
    if (createInput instanceof HTMLInputElement)
      createInput.checked = false
    feedbackIsError.value = false
    feedback.value = 'code-sync-saved'
    if (data)
      emit('saved', data)
  }
  catch (error) {
    feedbackIsError.value = true
    feedback.value = 'code-sync-save-failed'
    errorDetail.value = await apiErrorDetail(error)
  }
  finally {
    busy.value = false
  }
}

async function remove() {
  if (busy.value || loading.value)
    return
  busy.value = true
  feedback.value = ''
  feedbackIsError.value = false
  errorDetail.value = ''
  try {
    const { error } = await invokeCapgoApi(`build/code-sync?app_id=${encodeURIComponent(props.appId)}`, { method: 'DELETE', retries: 0 })
    if (error)
      throw error
  }
  catch (error) {
    feedbackIsError.value = true
    feedback.value = 'code-sync-remove-failed'
    errorDetail.value = await apiErrorDetail(error)
    busy.value = false
    return
  }
  status.value = null
  emit('removed')
  try {
    await load()
    feedbackIsError.value = false
    feedback.value = 'code-sync-removed'
  }
  catch (error) {
    feedbackIsError.value = true
    feedback.value = 'code-sync-load-failed'
    errorDetail.value = await apiErrorDetail(error)
  }
  finally {
    busy.value = false
  }
}

async function refresh() {
  const token = ++loadGeneration
  loading.value = true
  feedback.value = ''
  feedbackIsError.value = false
  errorDetail.value = ''
  try {
    await load()
    if (!unmounted && token === loadGeneration)
      emit('loaded', status.value)
  }
  catch (error) {
    if (!unmounted && token === loadGeneration) {
      feedbackIsError.value = true
      feedback.value = 'code-sync-load-failed'
      errorDetail.value = await apiErrorDetail(error)
    }
  }
  finally {
    if (!unmounted && token === loadGeneration)
      loading.value = false
  }
}

onMounted(() => {
  void refresh()
})

onBeforeUnmount(() => {
  unmounted = true
})

watch(() => props.appId, (nextAppId, prevAppId) => {
  if (nextAppId && nextAppId !== prevAppId)
    void refresh()
})
</script>

<template>
  <section
    id="code-sync"
    data-test="code-sync"
    :class="props.embedded ? '' : 'mb-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-slate-800/60'"
  >
    <PageHeader
      v-if="!props.hideHeader"
      size="section"
      :title="t('code-sync')"
      :help="t('code-sync-intro')"
      docs-url="https://capgo.app/docs/builder/"
    />
    <p v-if="status?.configured" class="mt-3 text-sm" data-test="code-sync-status">
      {{ t('code-sync-connected') }}
      <a :href="status.repository_url ?? undefined" target="_blank" rel="noopener noreferrer" class="font-medium underline">{{ status.repository }}</a>
      ({{ [status.branch, status.account_login].filter(Boolean).join(', ') }})
    </p>
    <form autocomplete="off" @submit.prevent="save">
      <fieldset :disabled="busy || loading" class="grid gap-3 py-4">
        <label class="grid gap-1">
          {{ t('code-sync-repository') }}
          <input v-model="repositoryInput" name="repository" type="text" required :placeholder="repositoryValue || 'owner/my-app'" class="d-input d-input-bordered">
        </label>
        <div class="grid gap-1">
          <label for="code-sync-branch">{{ t('code-sync-branch') }}</label>
          <input
            id="code-sync-branch"
            ref="branchField"
            v-model="branchInput"
            name="branch"
            type="text"
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
            placeholder="main"
            class="d-input d-input-bordered"
            :aria-invalid="invalidBranch"
            aria-describedby="code-sync-branch-hint"
          >
          <p id="code-sync-branch-hint" class="text-xs" :class="invalidBranch ? 'text-rose-700 dark:text-rose-300' : 'text-slate-500 dark:text-slate-400'" aria-live="polite">
            {{ invalidBranch ? t('code-sync-branch-invalid') : t('code-sync-branch-hint') }}
          </p>
          <button
            v-if="invalidBranch"
            type="button"
            class="d-btn d-btn-outline min-h-11 h-auto max-w-full justify-self-start py-2"
            data-test="code-sync-reset-branch"
            @click="branchInput = suggestedBranch"
          >
            <span class="min-w-0 break-all whitespace-normal">{{ t('code-sync-use-branch', { branch: suggestedBranch }) }}</span>
          </button>
        </div>
        <label class="grid gap-1">
          {{ t('code-sync-token') }}
          <input name="token" type="password" :required="tokenRequired" class="d-input d-input-bordered">
          <span class="text-xs text-gray-500 dark:text-gray-400">
            {{ t('code-sync-token-hint') }}
            <a
              :href="GITHUB_FINE_GRAINED_TOKEN_URL"
              target="_blank"
              rel="noopener noreferrer"
              class="ml-1 font-medium text-primary-500 underline underline-offset-2 dark:text-primary-400"
            >
              {{ t('code-sync-create-token-link') }}
            </a>
          </span>
        </label>
        <label class="flex items-center gap-2">
          <input name="create" type="checkbox" class="d-checkbox">
          {{ t('code-sync-create') }}
        </label>
        <div class="flex flex-wrap gap-2">
          <button type="submit" class="d-btn d-btn-primary" :class="{ 'w-full min-h-12': props.embedded }" :aria-busy="busy ? 'true' : 'false'" data-test="code-sync-submit">
            <Spinner v-if="busy" inline class="size-4" aria-hidden="true" />
            {{ props.submitLabel || t('save') }}
          </button>
          <button v-if="status?.configured" type="button" class="d-btn d-btn-outline" @click="remove">
            {{ t('code-sync-remove') }}
          </button>
        </div>
      </fieldset>
    </form>
    <output
      v-if="feedback"
      :role="feedbackIsError ? 'alert' : 'status'"
      class="mt-2 block text-sm"
      :class="feedbackIsError ? 'text-rose-700 dark:text-rose-300' : 'text-emerald-700 dark:text-emerald-300'"
    >
      {{ t(feedback) }}<template v-if="errorDetail">
        {{ errorDetail }}
      </template>
    </output>
  </section>
</template>
