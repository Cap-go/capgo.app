<script setup lang="ts">
import type { TableColumn } from '~/components/comp_def'
import { computed, h, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import FormField from '~/components/forms/FormField.vue'
import PageHeader from '~/components/PageHeader.vue'
import IconChevronDown from '~/icons/chevron-down.svg?component'
import IconExternalLink from '~/icons/external-link.svg?component'
import IconTrash from '~/icons/trash.svg?component'
import { invokeCapgoApi } from '~/services/capgoApi'
import { formatDate } from '~/services/date'
import { checkPermissions } from '~/services/permissions'
import { useDialogV2Store } from '~/stores/dialogv2'

type Platform = 'ios' | 'android'

interface ProvisioningProfileSummary {
  bundle_id: string
  name: string
  expires_at: string | null
}

interface CredentialsSummary {
  platform: Platform
  keys: string[]
  missing: string[]
  ios_distribution?: string
  app_store_connect_team_id?: string
  ios_upload_auth?: 'app_store_connect_api_key' | 'app_specific_password' | 'none'
  provisioning_profiles?: ProvisioningProfileSummary[]
  play_store_upload?: boolean
}

interface PlatformStatus {
  platform: Platform
  configured: boolean
  created_at?: string
  updated_at?: string
  summary?: CredentialsSummary
}

interface StoredRow {
  platform: Platform
  updated_at: string
  summary: CredentialsSummary
}

const props = defineProps<{ appId: string }>()
const { t } = useI18n()
const dialogStore = useDialogV2Store()

const PLATFORM_LABELS: Record<Platform, string> = { ios: 'iOS', android: 'Android' }
const PLATFORM_ORDER: Platform[] = ['ios', 'android']
const EXPIRY_WARNING_MS = 30 * 24 * 60 * 60 * 1000

const rows = ref<StoredRow[]>([])
const loading = ref(true)
const canManage = ref(false)
const search = ref('')
const currentPage = ref(1)
const ADD_DIALOG_ID = 'signing-add'
const SAVE_BUTTON_ID = 'signing-save'
const DELETE_DIALOG_ID = 'signing-delete'
// Bumped on every dialog this component opens, so a Save or delete that finishes late
// only closes the dialog that started it, never one opened after it was dismissed.
let dialogSeq = 0
function ownsDialog(id: string, seq: number) {
  return seq === dialogSeq && dialogStore.showDialog && dialogStore.dialogOptions?.id === id
}
const addForm = ref<HTMLFormElement>()

type CredentialFieldSpec
  = | {
    kind: 'file'
    key: string
    accept: string
    label: string
    hint?: string
  }
  | {
    kind: 'input'
    key: string
    type: 'text' | 'password'
    label: string
    hint?: string
    placeholder?: string
  }

interface CredentialSectionSpec {
  id: string
  testId: string
  title: string
  badge?: string
  badgeTone?: 'azure' | 'neutral'
  subtitle?: string
  hint?: string
  collapsible?: boolean
  showCertGenerator?: boolean
  fields: readonly CredentialFieldSpec[]
}

const IOS_CERT_GENERATOR_URL = 'https://capgo.app/tools/ios-certificate-generator/'
const CREDENTIALS_DOCS_URL = 'https://capgo.app/docs/cli/cloud-build/credentials/'
const UNSIGNED_IOS_COMMAND = 'npx @capgo/cli build request --platform ios --ios-distribution unsigned --install'
const ENV_VAR_EXAMPLES = ['BUILD_CERTIFICATE_BASE64', 'CAPGO_IOS_PROVISIONING_MAP', 'APPLE_KEY_CONTENT', 'ANDROID_KEYSTORE_FILE'] as const

const platform = ref<Platform>('ios')
const manualIosOpen = ref(false)
const textValues = ref<Record<string, string>>({})
const busy = ref(false)
const loadFailed = ref(false)
const feedback = ref('')

const sectionsByPlatform: Record<Platform, readonly CredentialSectionSpec[]> = {
  ios: [
    {
      id: 'ios-asc',
      testId: 'signing-ios-asc-section',
      title: 'signing-ios-asc-title',
      badge: 'signing-recommended-badge',
      badgeTone: 'azure',
      hint: 'signing-ios-asc-hint',
      fields: [
        { kind: 'input', key: 'APPLE_KEY_ID', type: 'text', label: 'signing-apple-key-id', placeholder: 'AB12CD34EF' },
        { kind: 'input', key: 'APPLE_ISSUER_ID', type: 'text', label: 'signing-apple-issuer-id', placeholder: '00000000-0000-0000-0000-000000000000' },
        { kind: 'file', key: 'APPLE_KEY_CONTENT', accept: '.p8,text/plain,application/octet-stream', label: 'signing-apple-upload-key' },
      ],
    },
    {
      id: 'ios-manual',
      testId: 'signing-ios-manual-section',
      title: 'signing-ios-manual-title',
      badge: 'signing-optional-with-mcp-badge',
      badgeTone: 'neutral',
      subtitle: 'signing-ios-manual-subtitle',
      collapsible: true,
      showCertGenerator: true,
      fields: [
        { kind: 'file', key: 'BUILD_CERTIFICATE_BASE64', accept: '.p12', label: 'signing-certificate' },
        { kind: 'input', key: 'P12_PASSWORD', type: 'password', label: 'signing-certificate-password', hint: 'signing-certificate-password-hint' },
        { kind: 'file', key: 'profile', accept: '.mobileprovision', label: 'signing-provision-profile' },
        { kind: 'input', key: 'profileBundleId', type: 'text', label: 'signing-profile-bundle-id', placeholder: 'com.example.app' },
        { kind: 'input', key: 'profileName', type: 'text', label: 'signing-profile-name' },
        { kind: 'input', key: 'APP_STORE_CONNECT_TEAM_ID', type: 'text', label: 'signing-team-id' },
      ],
    },
  ],
  android: [
    {
      id: 'android-keystore',
      testId: 'signing-android-keystore-section',
      title: 'signing-android-keystore-title',
      fields: [
        { kind: 'file', key: 'ANDROID_KEYSTORE_FILE', accept: '.jks,.keystore', label: 'signing-keystore' },
        { kind: 'input', key: 'KEYSTORE_KEY_ALIAS', type: 'text', label: 'signing-key-alias' },
        { kind: 'input', key: 'KEYSTORE_KEY_PASSWORD', type: 'password', label: 'signing-key-password' },
        { kind: 'input', key: 'KEYSTORE_STORE_PASSWORD', type: 'password', label: 'signing-store-password', hint: 'signing-keystore-password-hint' },
      ],
    },
    {
      id: 'android-play',
      testId: 'signing-android-play-section',
      title: 'signing-android-play-title',
      badge: 'signing-optional-badge',
      badgeTone: 'neutral',
      hint: 'signing-android-play-hint',
      fields: [
        { kind: 'file', key: 'PLAY_CONFIG_JSON', accept: '.json', label: 'signing-play-account' },
      ],
    },
  ],
}

const activeSections = computed(() => sectionsByPlatform[platform.value])

const fields: Record<Platform, readonly CredentialFieldSpec[]> = {
  ios: sectionsByPlatform.ios.flatMap(section => section.fields),
  android: sectionsByPlatform.android.flatMap(section => section.fields),
}

const visibleRows = computed(() => {
  const query = search.value.trim().toLowerCase()
  if (!query)
    return rows.value
  return rows.value.filter(row => PLATFORM_LABELS[row.platform].toLowerCase().includes(query)
    || row.summary.keys.some(key => key.toLowerCase().includes(query)))
})

const LOAD_FAILED_TOAST = 'signing-load-failed'
// Bumped by every load and every successful write, so a stale read never overwrites newer rows.
let rowsVersion = 0
// The newest load owns the loading flag, so an older reload finishing late cannot clear it.
let activeLoad = 0
let unmounted = false

// Hyperdrive caches the stored-rows SELECT for about 60s and we never bypass it, so a reload right
// after a save or delete can return the older snapshot. Remember our own writes long enough for
// that cache to expire and lay them over what a reload returns. null marks a deleted platform.
const RECENT_WRITE_MS = 90_000
const recentWrites = new Map<Platform, { row: StoredRow | null, at: number, deletedVersion?: string }>()

/**
 * A delete is remembered with the deleted row's `updated_at` (server clock, from the DELETE
 * response): cached copies up to that version stay hidden, a row written after it is shown.
 */
function rememberWrite(target: Platform, row: StoredRow | null, deletedVersion?: string) {
  recentWrites.set(target, { row, at: Date.now(), deletedVersion })
}

function withRecentWrites(fetched: StoredRow[]) {
  const now = Date.now()
  const merged = new Map(fetched.map(row => [row.platform, row]))
  for (const [target, write] of recentWrites) {
    if (now - write.at > RECENT_WRITE_MS) {
      recentWrites.delete(target)
      continue
    }
    const current = merged.get(target)
    if (write.row) {
      if (!current || Date.parse(current.updated_at) < Date.parse(write.row.updated_at))
        merged.set(target, write.row)
    }
    else if (current && (!write.deletedVersion || Date.parse(current.updated_at) <= Date.parse(write.deletedVersion))) {
      // Hide only the version the delete removed (or older); one recreated after it is newer.
      merged.delete(target)
    }
  }
  return [...merged.values()].sort((a, b) => PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform))
}

/** After a write: drop pending reads, and re-read if one was running (it may hold platforms not shown yet). */
function afterWrite() {
  const readPending = loading.value
  rowsVersion++
  if (readPending && !unmounted)
    void loadCredentials()
}

async function loadCredentials() {
  const version = ++rowsVersion
  activeLoad = version
  loading.value = true
  try {
    const { data, error } = await invokeCapgoApi<{ platforms: PlatformStatus[] }>(`build/credentials/session?app_id=${encodeURIComponent(props.appId)}`, { method: 'GET' })
    if (version !== rowsVersion)
      return
    if (error || !data)
      throw error ?? new Error('empty-response')
    loadFailed.value = false
    toast.dismiss(LOAD_FAILED_TOAST)
    rows.value = withRecentWrites(data.platforms
      .filter((status): status is PlatformStatus & { summary: CredentialsSummary, updated_at: string } => status.configured && !!status.summary && !!status.updated_at)
      .map(status => ({ platform: status.platform, updated_at: status.updated_at, summary: status.summary })))
  }
  catch (error) {
    if (version !== rowsVersion)
      return
    console.error('Cannot load stored signing credentials', error)
    // Keep any rows already shown; the empty state then says the load failed, not that nothing is stored.
    loadFailed.value = true
    // A sticky shared toast stays visible next to stale rows or a filtered view until a reload succeeds.
    toast.error(t('signing-load-failed'), { id: LOAD_FAILED_TOAST, duration: Number.POSITIVE_INFINITY, dismissible: false, closeButton: false })
  }
  finally {
    if (activeLoad === version)
      loading.value = false
  }
}

function profileExpiryClass(expiresAt: string | null) {
  if (!expiresAt)
    return 'text-slate-500 dark:text-slate-400'
  const remaining = new Date(expiresAt).getTime() - Date.now()
  if (remaining <= 0)
    return 'text-rose-700 dark:text-rose-300 font-semibold'
  if (remaining <= EXPIRY_WARNING_MS)
    return 'text-amber-700 dark:text-amber-300 font-semibold'
  return 'text-slate-500 dark:text-slate-400'
}

function profileExpiryText(expiresAt: string | null) {
  if (!expiresAt)
    return t('signing-profile-expiry-unknown')
  const date = formatDate(expiresAt)
  return new Date(expiresAt).getTime() <= Date.now()
    ? t('signing-profile-expired', { date })
    : t('signing-profile-expires', { date })
}

function uploadText(summary: CredentialsSummary) {
  if (summary.platform === 'android')
    return summary.play_store_upload ? t('signing-play-upload-on') : t('signing-play-upload-off')
  if (summary.ios_upload_auth === 'app_store_connect_api_key')
    return t('signing-upload-api-key')
  if (summary.ios_upload_auth === 'app_specific_password')
    return t('signing-upload-app-password')
  return t('signing-upload-none')
}

function platformCell(row: StoredRow) {
  const summary = row.summary
  const lines: string[] = []
  if (summary.ios_distribution)
    lines.push(t('signing-distribution', { value: summary.ios_distribution }))
  if (summary.app_store_connect_team_id)
    lines.push(t('signing-team', { value: summary.app_store_connect_team_id }))
  lines.push(uploadText(summary))
  lines.push(t('signing-updated', { date: formatDate(row.updated_at) }))
  return h('div', { class: 'flex flex-col gap-0.5 md:min-w-32 md:max-w-56 whitespace-normal' }, [
    h('span', { class: 'font-semibold text-slate-900 dark:text-white' }, PLATFORM_LABELS[row.platform]),
    // Details stay on wider screens; phones keep the row to platform, status and delete.
    ...lines.map(line => h('span', { class: 'hidden md:block text-xs text-slate-500 dark:text-slate-400' }, line)),
  ])
}

function profilesCell(row: StoredRow) {
  const profiles = row.summary.provisioning_profiles ?? []
  if (!profiles.length)
    return h('span', { class: 'text-slate-400 dark:text-slate-500' }, '-')
  return h('ul', { 'class': 'flex flex-col gap-1 text-sm whitespace-normal', 'data-test': 'signing-profiles' }, profiles.map(profile => h('li', { title: profile.name }, [
    h('span', { class: 'font-mono' }, profile.bundle_id),
    h('span', { class: ['block text-xs', profileExpiryClass(profile.expires_at)] }, profileExpiryText(profile.expires_at)),
  ])))
}

function keysCell(row: StoredRow) {
  return h('div', { 'class': 'flex flex-wrap gap-1 w-60 whitespace-normal', 'data-test': 'signing-keys' }, row.summary.keys.map(key => h('code', {
    class: 'px-1.5 py-0.5 text-[11px] leading-4 rounded bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-200',
  }, key)))
}

/** Profiles that expired or expire within 30 days: surfaced in the status column, which stays visible on mobile. */
function expiringProfiles(row: StoredRow) {
  return (row.summary.provisioning_profiles ?? []).filter(profile => profile.expires_at && new Date(profile.expires_at).getTime() - Date.now() <= EXPIRY_WARNING_MS)
}

function statusCell(row: StoredRow) {
  const status = row.summary.missing.length
    ? h('span', { class: 'text-sm text-amber-700 dark:text-amber-300 break-words' }, t('signing-missing', { keys: row.summary.missing.join(', ') }))
    : h('span', { class: 'font-semibold text-emerald-700 dark:text-emerald-300 whitespace-nowrap' }, t('signing-ready'))
  // Phones hide the profiles column, so the expiry warning repeats here below md.
  const warnings = expiringProfiles(row).map(profile => h('span', { class: ['block md:hidden text-xs', profileExpiryClass(profile.expires_at)] }, t('signing-profile-expiring', { bundle: profile.bundle_id, expiry: profileExpiryText(profile.expires_at) })))
  return h('div', { 'class': 'flex flex-col gap-0.5 max-w-36 md:max-w-48 whitespace-normal', 'data-test': 'signing-status' }, [status, ...warnings])
}

const columns = computed<TableColumn<StoredRow>[]>(() => [
  { label: t('platform'), key: 'platform', mobile: true, head: true, renderFunction: platformCell },
  { label: t('signing-build-status'), key: 'status', mobile: true, renderFunction: statusCell },
  { label: t('signing-profiles'), key: 'profiles', renderFunction: profilesCell },
  { label: t('signing-stored-keys'), key: 'keys', renderFunction: keysCell },
  {
    label: t('action'),
    key: 'action',
    mobile: true,
    actions: [
      {
        icon: IconTrash,
        title: row => t('signing-delete-title', { platform: PLATFORM_LABELS[row.platform] }),
        testId: row => `signing-delete-${row.platform}`,
        visible: () => canManage.value,
        onClick: row => deleteCredentials(row.platform),
      },
    ],
  },
])

async function deleteCredentials(target: Platform) {
  const label = PLATFORM_LABELS[target]
  const seq = ++dialogSeq
  dialogStore.openDialog({
    id: DELETE_DIALOG_ID,
    title: t('alert-confirm-delete'),
    description: t('signing-delete-confirm', { platform: label }),
    buttons: [
      { text: t('button-cancel'), role: 'cancel' },
      {
        text: t('button-delete'),
        role: 'danger',
        handler: async () => {
          if (!await removeCredentials(target, label)) {
            // Another save or delete holds the lock: nothing was deleted, so keep the confirmation open.
            toast.info(t('signing-busy'))
            return false
          }
          return ownsDialog(DELETE_DIALOG_ID, seq)
        },
      },
    ],
  })
  return dialogStore.onDialogDismiss()
}

/** Returns false when another mutation holds the lock and nothing was attempted. */
async function removeCredentials(target: Platform, label: string) {
  // Save and delete share one lock so their responses cannot land out of order.
  if (busy.value)
    return false
  busy.value = true
  try {
    const { data, error } = await invokeCapgoApi<{ deleted_updated_at?: string }>('build/credentials/session', {
      method: 'DELETE',
      retries: 0,
      body: { app_id: props.appId, platform: target },
    })
    if (error) {
      console.error('Cannot delete stored signing credentials', error)
      toast.error(t('signing-delete-failed', { platform: label }))
      return true
    }
    rows.value = rows.value.filter(row => row.platform !== target)
    rememberWrite(target, null, data?.deleted_updated_at)
    afterWrite()
    toast.success(t('signing-deleted', { platform: label }))
  }
  finally {
    busy.value = false
  }
  return true
}

function openForm() {
  // Start on a platform that has nothing stored yet; otherwise keep the current choice.
  const stored = new Set(rows.value.map(row => row.platform))
  // A pending save owns the platform choice until it finishes.
  if (!busy.value && stored.has(platform.value)) {
    const empty = PLATFORM_ORDER.find(candidate => !stored.has(candidate))
    if (empty)
      platform.value = empty
  }
  feedback.value = ''
  manualIosOpen.value = false
  textValues.value = {}
  // Same pattern as "Add channel": the form lives in DialogV2, never inline under the table.
  const seq = ++dialogSeq
  dialogStore.openDialog({
    id: ADD_DIALOG_ID,
    title: t('signing-add-title'),
    description: t('signing-add-hint'),
    size: 'xl',
    buttons: [
      { text: t('button-cancel'), role: 'cancel' },
      {
        text: t('save'),
        id: SAVE_BUTTON_ID,
        role: 'primary',
        // Keep the dialog open on failure so the error shows and the fields can be fixed.
        // If it was dismissed while saving, do not close whatever dialog is open now.
        handler: async () => {
          const saved = await save()
          return saved && ownsDialog(ADD_DIALOG_ID, seq)
        },
      },
    ],
  })
  return dialogStore.onDialogDismiss()
}

// Enter in a field runs the dialog's Save button, with its pending and disabled guards.
function submitAddForm() {
  const button = dialogStore.dialogOptions?.buttons?.find(candidate => candidate.id === SAVE_BUTTON_ID)
  if (button)
    void dialogStore.closeDialog(button)
}

async function encodeFile(file: File) {
  if (file.size > 7 * 1024 * 1024)
    throw new Error('file-size')
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCodePoint(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}

const SAVE_ERROR_FEEDBACK: Record<string, string> = {
  'incomplete-profile': 'signing-profile-required',
  'empty-credentials': 'signing-empty',
  'file-size': 'signing-file-too-large',
}

async function buildCredentialsPayload(values: FormData, currentPlatform: keyof typeof fields) {
  const credentials: Record<string, string> = {}
  await Promise.all(fields[currentPlatform].map(async (field) => {
    const value = values.get(field.key)
    if (value instanceof File && value.size) {
      credentials[field.key] = await encodeFile(value)
    }
    else if (typeof value === 'string') {
      // Preserve leading/trailing whitespace on passwords and KEYSTORE_KEY_ALIAS (prescan compares aliases literally).
      const isPassword = field.kind === 'input' && field.type === 'password'
      const normalized = isPassword || field.key === 'KEYSTORE_KEY_ALIAS' ? value : value.trim()
      if (normalized)
        credentials[field.key] = normalized
    }
  }))
  // A new certificate replaces its password too: an empty field means "no password", and the
  // explicit empty value clears a password stored for the previous certificate (merge mode).
  if (credentials.BUILD_CERTIFICATE_BASE64 && !credentials.P12_PASSWORD)
    credentials.P12_PASSWORD = ''
  if (credentials.profile || credentials.profileName || credentials.profileBundleId) {
    const bundleId = credentials.profileBundleId?.trim()
    if (!credentials.profile || !credentials.profileName || !bundleId)
      throw new Error('incomplete-profile')
    credentials.CAPGO_IOS_PROVISIONING_MAP = JSON.stringify({
      [bundleId]: { profile: credentials.profile, name: credentials.profileName },
    })
    delete credentials.profile
    delete credentials.profileBundleId
    delete credentials.profileName
  }
  if (Object.keys(credentials).length === 0)
    throw new Error('empty-credentials')
  return credentials
}

async function save(): Promise<boolean> {
  const form = addForm.value
  if (busy.value || !form)
    return false
  const values = new FormData(form)
  // Fixed before any await: the dialog can be dismissed and reopened on another platform meanwhile.
  const target = platform.value
  busy.value = true
  feedback.value = ''
  try {
    const credentials = await buildCredentialsPayload(values, target)
    const { data, error } = await invokeCapgoApi<{ platform: Platform, updated_at: string, summary: CredentialsSummary }>('build/credentials/session', {
      method: 'PUT',
      retries: 0,
      body: { app_id: props.appId, platform: target, mode: 'merge', credentials },
    })
    if (error || !data)
      throw error ?? new Error('empty-response')
    // The write returns the stored summary: show it without waiting for another read.
    const saved: StoredRow = { platform: data.platform, updated_at: data.updated_at, summary: data.summary }
    rememberWrite(saved.platform, saved)
    rows.value = [...rows.value.filter(row => row.platform !== saved.platform), saved]
      .sort((a, b) => PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform))
    afterWrite()
    toast.success(t('signing-saved'))
    return true
  }
  catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message === 'incomplete-profile')
      manualIosOpen.value = true
    feedback.value = SAVE_ERROR_FEEDBACK[message] ?? 'signing-save-failed'
    return false
  }
  finally {
    busy.value = false
  }
}

function onPlatformChange() {
  feedback.value = ''
  manualIosOpen.value = false
  textValues.value = {}
}

function onManualIosToggle(event: Event) {
  manualIosOpen.value = (event.target as HTMLDetailsElement).open
}

async function init() {
  // Remembered writes belong to the previous app.
  recentWrites.clear()
  const allowed = await checkPermissions('app.update_settings', { appId: props.appId })
  if (unmounted)
    return
  canManage.value = allowed
  await loadCredentials()
}

onMounted(init)
onUnmounted(() => {
  // Drop any pending load so it cannot raise the sticky failure toast after the tab is gone.
  unmounted = true
  rowsVersion++
  toast.dismiss(LOAD_FAILED_TOAST)
})
watch(() => props.appId, init)
</script>

<template>
  <section id="signing-credentials" class="mb-6 space-y-3" data-test="signing-credentials">
    <PageHeader
      size="section"
      :title="t('signing-credentials')"
      :help="t('signing-credentials-description')"
      docs-url="https://capgo.app/docs/builder/credentials/"
    >
      <template #badges>
        <span class="px-2 py-0.5 text-[10px] font-semibold uppercase rounded border border-azure-500/40 bg-azure-500/10 text-azure-700 dark:text-azure-200">{{ t('beta') }}</span>
      </template>
    </PageHeader>

    <div class="flex flex-col overflow-hidden bg-white border shadow-sm md:rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10" data-test="signing-credentials-table">
      <DataTable
        v-model:search="search"
        v-model:current-page="currentPage"
        :columns="columns"
        :element-list="visibleRows"
        :is-loading="loading"
        :auto-reload="false"
        :total="visibleRows.length"
        :offset="10"
        :show-add="canManage"
        add-button-test-id="signing-add"
        :search-placeholder="t('search-signing-credentials')"
        :empty-description="loadFailed ? t('signing-load-failed') : t('signing-empty-state')"
        @add="openForm"
        @reload="loadCredentials"
        @reset="loadCredentials"
      />
    </div>

    <div class="mt-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-white/10 dark:bg-slate-800/40" data-test="signing-credentials-guide">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-semibold text-slate-900 dark:text-white">
          {{ t('signing-guide-title') }}
        </h3>
        <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          <a
            :href="IOS_CERT_GENERATOR_URL"
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex items-center gap-1 font-medium text-azure-600 hover:underline dark:text-azure-400"
            data-test="signing-cert-generator-link"
          >
            {{ t('signing-ios-cert-generator-link') }}
            <IconExternalLink class="h-3.5 w-3.5" aria-hidden="true" />
          </a>
          <a
            :href="CREDENTIALS_DOCS_URL"
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex items-center gap-1 font-medium text-azure-600 hover:underline dark:text-azure-400"
            data-test="signing-docs-link"
          >
            {{ t('signing-guide-docs-link') }}
            <IconExternalLink class="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </div>

      <dl class="mt-3 grid gap-3 text-xs leading-5 text-slate-600 md:grid-cols-3 dark:text-slate-300">
        <div class="space-y-1">
          <dt class="font-semibold text-slate-800 dark:text-slate-100">
            {{ t('signing-guide-stored-title') }}
          </dt>
          <dd>
            <i18n-t keypath="signing-guide-stored-body" tag="span">
              <template #pushCommand>
                <code class="rounded bg-slate-200/70 px-1 py-0.5 text-[11px] text-slate-800 dark:bg-white/10 dark:text-slate-100">npx @capgo/cli build credentials push</code>
              </template>
            </i18n-t>
          </dd>
        </div>

        <div class="space-y-1">
          <dt class="font-semibold text-slate-800 dark:text-slate-100">
            {{ t('signing-guide-env-title') }}
          </dt>
          <dd>
            <i18n-t keypath="signing-guide-env-body" tag="span">
              <template #envVars>
                <span v-for="(envKey, index) in ENV_VAR_EXAMPLES" :key="envKey">
                  <code class="rounded bg-slate-200/70 px-1 py-0.5 text-[11px] text-slate-800 dark:bg-white/10 dark:text-slate-100">{{ envKey }}</code>{{ index < ENV_VAR_EXAMPLES.length - 1 ? ', ' : '' }}
                </span>
              </template>
              <template #requestCommand>
                <code class="rounded bg-slate-200/70 px-1 py-0.5 text-[11px] text-slate-800 dark:bg-white/10 dark:text-slate-100">npx @capgo/cli build request</code>
              </template>
              <template #initCommand>
                <code class="rounded bg-slate-200/70 px-1 py-0.5 text-[11px] text-slate-800 dark:bg-white/10 dark:text-slate-100">npx @capgo/cli build init</code>
              </template>
            </i18n-t>
          </dd>
        </div>

        <div class="space-y-1">
          <dt class="font-semibold text-slate-800 dark:text-slate-100">
            {{ t('signing-guide-accounts-title') }}
          </dt>
          <dd>
            <i18n-t keypath="signing-guide-accounts-body" tag="span">
              <template #unsignedCommand>
                <code class="rounded bg-slate-200/70 px-1 py-0.5 text-[11px] text-slate-800 dark:bg-white/10 dark:text-slate-100">{{ UNSIGNED_IOS_COMMAND }}</code>
              </template>
            </i18n-t>
          </dd>
        </div>
      </dl>
    </div>

    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.id === ADD_DIALOG_ID" defer to="#dialog-v2-content">
      <div class="space-y-4" data-test="signing-add-form">
        <label class="grid gap-1 text-sm font-medium text-slate-800 dark:text-slate-100">
          {{ t('platform') }}
          <select v-model="platform" class="d-select d-select-bordered w-full" :disabled="busy" @change="onPlatformChange">
            <option value="ios">iOS</option>
            <option value="android">Android</option>
          </select>
        </label>
        <form ref="addForm" :key="platform" autocomplete="off" @submit.prevent="submitAddForm">
          <fieldset :disabled="busy" class="space-y-4">
            <div
              class="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs leading-5 text-slate-600 dark:border-white/10 dark:bg-slate-800/70 dark:text-slate-300"
              :data-test="platform === 'ios' ? 'signing-ios-notice' : 'signing-android-notice'"
            >
              <i18n-t v-if="platform === 'ios'" keypath="signing-ios-account-note" tag="p">
                <template #tool>
                  <code class="rounded bg-slate-200/70 px-1 py-0.5 text-[11px] text-slate-800 dark:bg-white/10 dark:text-slate-100">capgo_setup_ios_signing</code>
                </template>
                <template #unsignedCommand>
                  <code class="rounded bg-slate-200/70 px-1 py-0.5 text-[11px] text-slate-800 dark:bg-white/10 dark:text-slate-100">{{ UNSIGNED_IOS_COMMAND }}</code>
                </template>
              </i18n-t>
              <i18n-t v-else keypath="signing-android-account-note" tag="p">
                <template #tool>
                  <code class="rounded bg-slate-200/70 px-1 py-0.5 text-[11px] text-slate-800 dark:bg-white/10 dark:text-slate-100">capgo_setup_android_signing</code>
                </template>
              </i18n-t>
            </div>

            <component
              :is="section.collapsible ? 'details' : 'div'"
              v-for="section in activeSections"
              :key="section.id"
              :open="section.collapsible ? manualIosOpen : undefined"
              class="rounded-lg border border-slate-200 dark:border-white/10"
              :data-test="section.testId"
              @toggle="section.collapsible ? onManualIosToggle($event) : undefined"
            >
              <summary v-if="section.collapsible" class="flex cursor-pointer list-none items-start justify-between gap-3 p-3.5 select-none [&::-webkit-details-marker]:hidden">
                <div class="min-w-0">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="text-sm font-semibold text-slate-900 dark:text-white">
                      {{ t(section.title) }}
                    </span>
                    <span
                      v-if="section.badge"
                      class="rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                      :class="section.badgeTone === 'azure'
                        ? 'border-azure-500/40 bg-azure-500/10 text-azure-700 dark:text-azure-200'
                        : 'border-slate-300 bg-slate-100 text-slate-600 dark:border-white/15 dark:bg-white/10 dark:text-slate-300'"
                    >
                      {{ t(section.badge) }}
                    </span>
                  </div>
                  <p v-if="section.subtitle" class="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">
                    {{ t(section.subtitle) }}
                  </p>
                </div>
                <IconChevronDown
                  class="mt-0.5 h-4 w-4 shrink-0 text-slate-500 transition-transform duration-150 dark:text-slate-400"
                  :class="manualIosOpen ? 'rotate-180' : ''"
                  aria-hidden="true"
                />
              </summary>

              <div :class="section.collapsible ? 'space-y-3 border-t border-slate-200 p-3.5 dark:border-white/10' : 'space-y-3 p-3.5'">
                <div v-if="!section.collapsible">
                  <div class="flex flex-wrap items-center gap-2">
                    <h3 class="text-sm font-semibold text-slate-900 dark:text-white">
                      {{ t(section.title) }}
                    </h3>
                    <span
                      v-if="section.badge"
                      class="rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                      :class="section.badgeTone === 'azure'
                        ? 'border-azure-500/40 bg-azure-500/10 text-azure-700 dark:text-azure-200'
                        : 'border-slate-300 bg-slate-100 text-slate-600 dark:border-white/15 dark:bg-white/10 dark:text-slate-300'"
                    >
                      {{ t(section.badge) }}
                    </span>
                  </div>
                  <p v-if="section.hint" class="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-300">
                    {{ t(section.hint) }}
                  </p>
                </div>

                <i18n-t v-if="section.showCertGenerator" keypath="signing-ios-manual-hint" tag="p" class="text-xs leading-5 text-slate-600 dark:text-slate-300">
                  <template #generator>
                    <a
                      :href="IOS_CERT_GENERATOR_URL"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="inline-flex items-center gap-0.5 font-medium text-azure-600 hover:underline dark:text-azure-400"
                      data-test="signing-modal-cert-generator-link"
                    >
                      {{ t('signing-ios-cert-generator-link') }}
                      <IconExternalLink class="h-3 w-3" aria-hidden="true" />
                    </a>
                  </template>
                </i18n-t>

                <div class="grid gap-3">
                  <template v-for="field in section.fields" :key="field.key">
                    <label v-if="field.kind === 'file'" class="grid gap-1 text-sm font-medium text-slate-800 dark:text-slate-100">
                      {{ t(field.label) }}
                      <input :name="field.key" type="file" :accept="field.accept" class="d-file-input d-file-input-bordered w-full">
                      <span v-if="field.hint" class="text-xs font-normal text-slate-500 dark:text-slate-400">{{ t(field.hint) }}</span>
                    </label>
                    <FormField
                      v-else
                      v-model="textValues[field.key]"
                      :name="field.key"
                      :type="field.type"
                      :label="t(field.label)"
                      :placeholder="field.placeholder"
                      :help="field.hint ? t(field.hint) : undefined"
                      :disabled="busy"
                      outer-class="!mb-0"
                      label-class="!font-medium text-slate-800 dark:text-slate-100"
                      inner-class="shadow-none bg-white border-slate-300 dark:bg-slate-900/40 dark:border-white/15"
                    />
                  </template>
                </div>
              </div>
            </component>
          </fieldset>
          <!-- Enables Enter-to-submit; the visible Save lives in the dialog footer. -->
          <button type="submit" class="sr-only" tabindex="-1" aria-hidden="true" />
        </form>
        <output v-if="feedback" role="alert" class="block text-sm text-rose-700 dark:text-rose-300">
          {{ t(feedback) }}
        </output>
      </div>
    </Teleport>
  </section>
</template>
