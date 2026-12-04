<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import IconCopy from '~icons/lucide/copy'
import IconAlert from '~icons/lucide/triangle-alert'
import IconX from '~icons/lucide/x'
import { getConsoleApiHost, useConsole } from '../../services/console'
import { useOrganizationStore } from '../../stores/organization'

interface LegacyChannelSelfApp {
  app_id: string
  name: string | null
  channels: string[]
  plugin_versions: string[]
}

const COMMAND = 'npx @capgo/cli@latest channel-self upgrade'

const { t } = useI18n()
const organizationStore = useOrganizationStore()
const orgId = computed(() => organizationStore.currentOrganization?.gid ?? '')
const apps = ref<LegacyChannelSelfApp[]>([])
const dismissedOrgId = ref('')
const copied = ref(false)
let requestId = 0

const open = computed(() => apps.value.length > 0 && dismissedOrgId.value !== orgId.value && orgId.value !== '')

watch(orgId, (next) => {
  apps.value = []
  copied.value = false
  if (!next)
    return
  void load(next)
}, { immediate: true })

async function load(targetOrgId: string) {
  const current = ++requestId
  try {
    const { data } = await useConsole().auth.getSession()
    const token = data.session?.access_token
    if (!token || current !== requestId || orgId.value !== targetOrgId)
      return
    const response = await fetch(`${getConsoleApiHost()}/private/legacy_channel_self`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'authorization': `Bearer ${token}`,
      },
      body: JSON.stringify({ org_id: targetOrgId }),
    })
    if (!response.ok || current !== requestId || orgId.value !== targetOrgId)
      return
    const body = await response.json() as { apps?: LegacyChannelSelfApp[] }
    if (current !== requestId || orgId.value !== targetOrgId)
      return
    apps.value = Array.isArray(body.apps) ? body.apps : []
  }
  catch {
    if (current === requestId)
      apps.value = []
  }
}

function close() {
  dismissedOrgId.value = orgId.value
}

async function copyCommand() {
  await navigator.clipboard.writeText(COMMAND)
  copied.value = true
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && open.value)
    close()
}

watch(open, (isOpen) => {
  if (isOpen)
    window.addEventListener('keydown', onKeydown)
  else
    window.removeEventListener('keydown', onKeydown)
})

onUnmounted(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div
    v-if="open"
    class="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/60 p-4"
    role="presentation"
  >
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="legacy-channel-self-title"
      data-test="legacy-channel-self-modal"
      class="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-900 sm:p-8"
    >
      <div class="mb-5 flex items-start gap-4">
        <div class="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
          <IconAlert class="h-6 w-6" />
        </div>
        <div class="min-w-0 flex-1">
          <h2 id="legacy-channel-self-title" class="text-2xl font-semibold text-slate-900 dark:text-white">
            {{ t('legacy-channel-self-title') }}
          </h2>
          <p class="mt-2 text-slate-600 dark:text-slate-300">
            {{ t('legacy-channel-self-body') }}
          </p>
        </div>
        <button type="button" class="d-btn d-btn-ghost d-btn-sm" :aria-label="t('close')" @click="close">
          <IconX class="h-4 w-4" />
        </button>
      </div>

      <p class="text-slate-700 dark:text-slate-200">
        {{ t('legacy-channel-self-same-major') }}
      </p>

      <div class="mt-4 rounded-xl bg-slate-950 px-4 py-3 font-mono text-sm text-white">
        {{ COMMAND }}
      </div>

      <p class="mt-4 text-sm text-slate-600 dark:text-slate-300">
        {{ t('legacy-channel-self-after') }}
      </p>

      <ul class="mt-5 max-h-48 space-y-2 overflow-y-auto">
        <li
          v-for="app in apps"
          :key="app.app_id"
          class="rounded-xl border border-slate-200 px-4 py-3 dark:border-slate-700"
        >
          <p class="font-medium text-slate-900 dark:text-white">
            {{ app.name || app.app_id }}
          </p>
          <p class="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {{ app.app_id }}
          </p>
          <p class="mt-1 text-sm text-slate-600 dark:text-slate-300">
            {{ t('legacy-channel-self-versions') }} {{ app.plugin_versions.join(', ') }}
          </p>
          <p class="text-sm text-slate-600 dark:text-slate-300">
            {{ t('legacy-channel-self-channels') }} {{ app.channels.join(', ') }}
          </p>
        </li>
      </ul>

      <div class="mt-6 flex flex-wrap justify-end gap-2">
        <button type="button" class="d-btn d-btn-ghost" @click="close">
          {{ t('legacy-channel-self-close') }}
        </button>
        <button type="button" class="d-btn d-btn-primary" @click="copyCommand">
          <IconCopy class="h-4 w-4" />
          {{ t(copied ? 'legacy-channel-self-copied' : 'legacy-channel-self-copy') }}
        </button>
      </div>
    </div>
  </div>
</template>
