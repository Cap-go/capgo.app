<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import PageHeader from '~/components/PageHeader.vue'
import { invokeCapgoApi } from '~/services/capgoApi'
import { FunctionsHttpError } from '~/services/consoleClient'
import { useDialogV2Store } from '~/stores/dialogv2'
import { generateVaultSecret, OTA_KEY_VAULT_SECRET_ENV, sealOtaPrivateKey } from '../../../cli/src/key/vault-envelope'

interface VaultStatus {
  configured: boolean
  revision?: number
  public_key_sha256?: string
  updated_at?: string
}

const props = defineProps<{ appId: string }>()
const { t } = useI18n()
const dialogStore = useDialogV2Store()
const status = ref<VaultStatus | null>(null)
// Bumped on every read start, save and delete: only the latest operation may set the status,
// so neither an earlier read nor a read overtaken by a write can overwrite a newer result.
let statusVersion = 0
const busy = ref(false)
const feedback = ref('')
const secret = ref('')
const generated = ref(false)
const secretSaved = ref(false)
const path = `app/${encodeURIComponent(props.appId)}/ota-key-vault`

// Lowest revision a status read may report, learned from writes and conflicts. Status reads can be
// served from a cache, so a read older than what this page already knows is ignored.
let knownRevision = 0
let knownDeleted = false
let knownAt = 0
// Longer than the read cache TTL: after this, an absence report is trusted again, so a deletion
// made elsewhere shows up on the next open instead of being hidden forever.
const CACHED_ABSENCE_WINDOW_MS = 2 * 60 * 1000

function isStale(value: VaultStatus | null) {
  if (!value)
    return true
  if (value.configured)
    return (value.revision ?? 0) < knownRevision || (knownDeleted && (value.revision ?? 0) <= knownRevision)
  return knownRevision > 0 && !knownDeleted && Date.now() - knownAt < CACHED_ABSENCE_WINDOW_MS
}

async function loadStatus() {
  const version = ++statusVersion
  const { data, error } = await invokeCapgoApi<VaultStatus>(`${path}?include_envelope=false`, { method: 'GET' })
  if (version !== statusVersion)
    return
  if (error) {
    feedback.value = 'ota-key-vault-load-failed'
    return
  }
  // A successful current read clears only its own earlier load error, not other feedback.
  if (feedback.value === 'ota-key-vault-load-failed')
    feedback.value = ''
  if (!isStale(data))
    status.value = data
}

/** Keep the newer key already shown: drop in-flight reads and remember its revision. */
function keepShownStatus(shown: VaultStatus) {
  statusVersion++
  knownAt = Date.now()
  knownDeleted = false
  knownRevision = Math.max(knownRevision, shown.revision ?? 0)
}

function setStatus(value: VaultStatus) {
  statusVersion++
  knownAt = Date.now()
  knownDeleted = !value.configured
  if (value.configured)
    knownRevision = Math.max(knownRevision, value.revision ?? 0)
  status.value = value
}

/**
 * The 409 body carries the current key (revision, fingerprint, date) read on the write path, so the
 * card shows exactly the key the user is asked to review, never a cached or mixed state.
 */
async function conflictStatus(error: unknown): Promise<VaultStatus | undefined> {
  if (!(error instanceof FunctionsHttpError) || !(error.context instanceof Response))
    return undefined
  const body = await error.context.clone().json().catch(() => null) as { error?: string, moreInfo?: { current?: VaultStatus } } | null
  const current = body?.error === 'ota_key_vault_conflict' ? body.moreInfo?.current : undefined
  return current && typeof current.configured === 'boolean' ? current : undefined
}

/** After a failed write, reload the real state; a changed revision means another client changed the key. */
async function refreshAfterFailure(error: unknown, sentRevision: number | undefined, fallback: string) {
  const current = await conflictStatus(error)
  // A conflict body can arrive after a read already showed a newer key: keep the newer one.
  const shown = status.value
  const shownIsNewer = shown?.configured && (shown.revision ?? 0) > (current?.configured ? (current.revision ?? 0) : (sentRevision ?? 0))
  if (current && shownIsNewer) {
    keepShownStatus(shown)
    feedback.value = 'ota-key-vault-conflict'
    return
  }
  if (current) {
    if (current.configured)
      knownDeleted = false
    else
      knownRevision = Math.max(knownRevision, sentRevision ?? 0)
    setStatus(current)
    feedback.value = 'ota-key-vault-conflict'
    return
  }
  await loadStatus()
  if (feedback.value !== 'ota-key-vault-load-failed')
    feedback.value = (status.value?.revision ?? 0) !== (sentRevision ?? 0) ? 'ota-key-vault-conflict' : fallback
}

onMounted(() => {
  void loadStatus()
})

function generate() {
  secret.value = generateVaultSecret()
  generated.value = true
  secretSaved.value = false
}

async function save(event: SubmitEvent) {
  if (busy.value)
    return
  const form = event.currentTarget as HTMLFormElement
  const file = new FormData(form).get('privateKey')
  feedback.value = ''
  if (!(file instanceof File) || !file.size || file.size > 64 * 1024) {
    feedback.value = 'ota-key-vault-file-required'
    return
  }
  if (generated.value && !secretSaved.value) {
    feedback.value = 'ota-key-vault-confirm-saved'
    return
  }
  busy.value = true
  const sentRevision = status.value?.revision
  try {
    // Encrypted here, in the browser: only the ciphertext and the public key are sent.
    const sealed = await sealOtaPrivateKey({ appId: props.appId, privateKeyPem: await file.text(), secret: secret.value })
    const { data, error } = await invokeCapgoApi<VaultStatus>(path, {
      method: 'PUT',
      retries: 0,
      body: { envelope: sealed.envelope, public_key: sealed.publicKeyPem, expected_revision: sentRevision ?? 0 },
    })
    if (error)
      throw error
    // A read may already show a newer key stored by another client: keep it.
    const shown = status.value
    const shownIsNewer = shown?.configured && data?.configured && (shown.revision ?? 0) > (data.revision ?? 0)
    if (shownIsNewer)
      keepShownStatus(shown)
    else if (data)
      setStatus(data)
    form.reset()
    secret.value = ''
    generated.value = false
    feedback.value = 'ota-key-vault-saved'
  }
  catch (error) {
    await refreshAfterFailure(error, sentRevision, 'ota-key-vault-save-failed')
  }
  finally {
    busy.value = false
  }
}

async function remove() {
  // Delete exactly the key the user saw when confirming, never one that replaced it meanwhile.
  const confirmedRevision = status.value?.revision
  dialogStore.openDialog({
    title: t('ota-key-vault-delete-title'),
    description: t('ota-key-vault-delete-description'),
    buttons: [
      { text: t('button-cancel'), role: 'cancel' },
      {
        text: t('button-delete'),
        role: 'danger',
        handler: async () => {
          const sentRevision = confirmedRevision
          const { error } = await invokeCapgoApi(`${path}?expected_revision=${sentRevision ?? ''}`, { method: 'DELETE', retries: 0 })
          if (error) {
            await refreshAfterFailure(error, sentRevision, 'ota-key-vault-delete-failed')
            return
          }
          feedback.value = 'ota-key-vault-deleted'
          // Another client may already have stored a newer key that a read is showing: keep it.
          const shown = status.value
          if (shown?.configured && (shown.revision ?? 0) > (sentRevision ?? 0)) {
            keepShownStatus(shown)
            return
          }
          if (sentRevision)
            knownRevision = Math.max(knownRevision, sentRevision)
          setStatus({ configured: false })
        },
      },
    ],
  })
}
</script>

<template>
  <section class="mb-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-slate-800/60" data-test="ota-key-vault">
    <PageHeader
      size="section"
      :title="t('ota-key-vault')"
      :help="t('ota-key-vault-description')"
      docs-url="https://capgo.app/docs/live-updates/encryption/#setting-up-encryption"
    >
      <template #badges>
        <span class="px-2 py-0.5 text-[10px] font-semibold uppercase rounded border border-azure-500/40 bg-azure-500/10 text-azure-700 dark:text-azure-200">{{ t('beta') }}</span>
      </template>
    </PageHeader>
    <p v-if="status?.configured" class="mt-3 text-sm break-all">
      {{ t('ota-key-vault-stored', { revision: status.revision }) }}
      <code>{{ status.public_key_sha256 }}</code>
    </p>
    <form autocomplete="off" @submit.prevent="save">
      <fieldset :disabled="busy" class="grid gap-3 py-4">
        <label class="grid gap-1">
          {{ t('ota-key-vault-private-key') }}
          <input name="privateKey" type="file" class="d-file-input d-file-input-bordered">
        </label>
        <label class="grid gap-1">
          {{ t('ota-key-vault-secret') }}
          <span class="flex gap-2">
            <input v-model="secret" :type="generated ? 'text' : 'password'" :readonly="generated" required minlength="16" class="d-input d-input-bordered grow font-mono" autocomplete="new-password">
            <button type="button" class="d-btn" @click="generate">{{ t('ota-key-vault-generate') }}</button>
          </span>
        </label>
        <label v-if="generated" class="flex items-center gap-2 text-sm">
          <input v-model="secretSaved" type="checkbox" class="d-checkbox">
          {{ t('ota-key-vault-secret-saved', { env: OTA_KEY_VAULT_SECRET_ENV }) }}
        </label>
        <span class="flex gap-2">
          <button type="submit" class="d-btn d-btn-primary">
            {{ status?.configured ? t('ota-key-vault-replace') : t('save') }}
          </button>
          <button v-if="status?.configured" type="button" class="d-btn d-btn-outline d-btn-error" @click="remove">
            {{ t('button-delete') }}
          </button>
        </span>
      </fieldset>
    </form>
    <output v-if="feedback">
      {{ t(feedback) }}
    </output>
    <p class="text-xs text-gray-500 dark:text-gray-400">
      {{ t('ota-key-vault-usage', { env: OTA_KEY_VAULT_SECRET_ENV }) }}
    </p>
  </section>
</template>
