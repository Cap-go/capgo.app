<script setup lang="ts">
import type { Passkey } from '~/services/consoleAuth'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { useConsole } from '~/services/console'
import { formatLocalDate } from '~/services/date'
import { passkeyErrorKey, passkeysEnabled, passkeysSupportedHere } from '~/services/passkeys'
import { isSsoUser } from '~/services/ssoProvisioning'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useMainStore } from '~/stores/main'

const props = defineProps<{
  /** The user has 2FA (an authenticator app): a passkey also replaces the 2FA code. */
  twoFactorEnabled?: boolean
}>()

const emit = defineEmits<{ 'update:count': [count: number] }>()

// GoTrue's limit on friendly_name (PATCH /passkeys/{id}).
const MAX_NAME_LENGTH = 120

const { t } = useI18n()
const capgo = useConsole()
const main = useMainStore()
const dialogStore = useDialogV2Store()

const available = ref(false)
const loading = ref(true)
const adding = ref(false)
const busyId = ref('')
const passkeys = ref<Passkey[]>([])
const editingId = ref('')
const editingName = ref('')
const trimmedEditingName = computed(() => editingName.value.trim())
const explanation = computed(() => t(props.twoFactorEnabled ? 'passkeys-info-with-2fa' : 'passkeys-info'))

watch(() => passkeys.value.length, count => emit('update:count', count))

function displayName(passkey: Passkey) {
  return passkey.friendly_name || t('passkey-default-name')
}

function showError(error: { code?: string }, fallback: string) {
  const key = passkeyErrorKey(error, fallback)
  if (key)
    toast.error(t(key))
}

async function loadPasskeys() {
  const { data, error } = await capgo.auth.passkey.list()
  if (error) {
    console.error('Cannot list passkeys', error)
    toast.error(t('passkey-list-failed'))
    return
  }
  passkeys.value = data
}

async function addPasskey() {
  if (adding.value)
    return
  adding.value = true
  try {
    const { error } = await capgo.auth.passkey.register()
    if (error) {
      if (error.code !== 'webauthn_cancelled')
        console.error('Cannot add passkey', error)
      showError(error, 'passkey-add-failed')
      return
    }
    toast.success(t('passkey-added'))
    await loadPasskeys()
  }
  finally {
    adding.value = false
  }
}

function startRename(passkey: Passkey) {
  editingId.value = passkey.id
  editingName.value = passkey.friendly_name ?? ''
}

function cancelRename() {
  editingId.value = ''
  editingName.value = ''
}

async function saveRename(passkey: Passkey) {
  const name = trimmedEditingName.value
  if (!name || busyId.value)
    return
  busyId.value = passkey.id
  try {
    const { data, error } = await capgo.auth.passkey.rename(passkey.id, name)
    if (error || !data) {
      console.error('Cannot rename passkey', error)
      toast.error(t('passkey-rename-failed'))
      return
    }
    passkeys.value = passkeys.value.map(item => item.id === passkey.id ? { ...item, ...data } : item)
    cancelRename()
  }
  finally {
    busyId.value = ''
  }
}

async function deletePasskey(passkey: Passkey) {
  dialogStore.openDialog({
    title: t('passkey-delete-title'),
    description: t('passkey-delete-confirm', { name: displayName(passkey) }),
    buttons: [
      { text: t('button-cancel'), role: 'cancel' },
      { text: t('delete'), role: 'danger', id: 'confirm-button' },
    ],
  })
  if (await dialogStore.onDialogDismiss())
    return
  busyId.value = passkey.id
  try {
    const { error } = await capgo.auth.passkey.delete(passkey.id)
    if (error) {
      console.error('Cannot delete passkey', error)
      showError(error, 'passkey-delete-failed')
      return
    }
    passkeys.value = passkeys.value.filter(item => item.id !== passkey.id)
    toast.success(t('passkey-deleted'))
  }
  finally {
    busyId.value = ''
  }
}

onMounted(async () => {
  // SSO users sign in through their company's identity provider only.
  if (!passkeysSupportedHere() || isSsoUser(main.auth) || !(await passkeysEnabled(capgo)))
    return
  available.value = true
  try {
    await loadPasskeys()
  }
  finally {
    loading.value = false
  }
})
</script>

<template>
  <section v-if="available" class="space-y-4" data-test="passkeys-section">
    <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <h3 class="text-xl font-semibold dark:text-white text-slate-800">
        {{ t('passkeys') }}
      </h3>
      <button
        type="button"
        class="d-btn d-btn-primary d-btn-sm shrink-0"
        :disabled="adding"
        :aria-busy="adding ? 'true' : 'false'"
        data-test="add-passkey"
        @click="addPasskey"
      >
        <Spinner v-if="adding" size="w-4 h-4" class="mr-2" color="fill-white text-blue-300" />
        {{ t('passkey-add') }}
      </button>
    </div>

    <div v-if="loading" class="flex justify-center py-6">
      <Spinner size="w-8 h-8" color="fill-blue-500 text-gray-200 dark:text-gray-600" />
    </div>

    <p v-else-if="!passkeys.length" class="text-sm text-slate-500 dark:text-slate-400" data-test="passkeys-empty">
      {{ t('passkeys-empty') }}
    </p>

    <ul v-else class="border divide-y rounded-lg divide-slate-200 border-slate-200 dark:divide-white/10 dark:border-white/10">
      <li v-for="passkey in passkeys" :key="passkey.id" class="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between" data-test="passkey-row">
        <form v-if="editingId === passkey.id" class="flex flex-col w-full gap-2 sm:flex-row sm:items-center" @submit.prevent="saveRename(passkey)">
          <label :for="`passkey-name-${passkey.id}`" class="sr-only">{{ t('passkey-name') }}</label>
          <input
            :id="`passkey-name-${passkey.id}`"
            v-model="editingName"
            type="text"
            class="w-full d-input d-input-sm"
            :maxlength="MAX_NAME_LENGTH"
            :aria-label="t('passkey-name')"
            data-test="passkey-name-input"
            @keydown.esc.prevent="cancelRename"
          >
          <div class="flex gap-2 shrink-0">
            <button type="submit" class="d-btn d-btn-primary d-btn-sm" :disabled="!trimmedEditingName || busyId === passkey.id" data-test="passkey-name-save">
              {{ t('save') }}
            </button>
            <button type="button" class="d-btn d-btn-ghost d-btn-sm" @click="cancelRename">
              {{ t('button-cancel') }}
            </button>
          </div>
        </form>
        <template v-else>
          <div class="min-w-0">
            <p class="font-medium truncate dark:text-white text-slate-800" data-test="passkey-name">
              {{ displayName(passkey) }}
            </p>
            <p class="text-sm text-slate-500 dark:text-slate-400">
              {{ t('passkey-created', { date: formatLocalDate(passkey.created_at) }) }}
              ·
              {{ passkey.last_used_at ? t('passkey-last-used', { date: formatLocalDate(passkey.last_used_at) }) : t('passkey-never-used') }}
            </p>
          </div>
          <div class="flex gap-2 shrink-0">
            <button type="button" class="d-btn d-btn-ghost d-btn-sm" :disabled="busyId === passkey.id" data-test="passkey-rename" @click="startRename(passkey)">
              {{ t('rename') }}
            </button>
            <button type="button" class="d-btn d-btn-outline d-btn-error d-btn-sm" :disabled="busyId === passkey.id" data-test="passkey-delete" @click="deletePasskey(passkey)">
              {{ t('delete') }}
            </button>
          </div>
        </template>
      </li>
    </ul>

    <div v-if="!loading" role="note" class="flex gap-3 p-3 text-sm rounded-lg bg-blue-50 text-slate-700 dark:bg-slate-700/50 dark:text-slate-200" data-test="passkeys-info">
      <svg class="w-5 h-5 shrink-0 text-blue-600 dark:text-azure-400" fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" d="M11.25 11.25l.041-.02a.75.75 0 011.063.852l-.708 2.836a.75.75 0 001.063.853l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z" />
      </svg>
      <span>{{ explanation }}</span>
    </div>
  </section>
</template>
