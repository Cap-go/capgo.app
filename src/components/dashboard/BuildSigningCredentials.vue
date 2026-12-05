<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { invokeCapgoApi } from '~/services/capgoApi'

const props = defineProps<{ appId: string }>()
const { t } = useI18n()
const platform = ref<'ios' | 'android'>('ios')
const busy = ref(false)
const feedback = ref('')
const feedbackIsError = ref(false)
const fields = {
  ios: [
    ['BUILD_CERTIFICATE_BASE64', '.p12', 'signing-certificate'],
    ['P12_PASSWORD', 'password', 'signing-certificate-password'],
    ['profile', '.mobileprovision', 'signing-provision-profile'],
    ['profileBundleId', 'text', 'signing-profile-bundle-id'],
    ['profileName', 'text', 'signing-profile-name'],
    ['APP_STORE_CONNECT_TEAM_ID', 'text', 'signing-team-id'],
    ['APPLE_KEY_ID', 'text', 'signing-apple-key-id'],
    ['APPLE_ISSUER_ID', 'text', 'signing-apple-issuer-id'],
    ['APPLE_KEY_CONTENT', '.p8,text/plain,application/octet-stream', 'signing-apple-upload-key'],
  ],
  android: [
    ['ANDROID_KEYSTORE_FILE', '.jks,.keystore', 'signing-keystore'],
    ['KEYSTORE_KEY_ALIAS', 'text', 'signing-key-alias'],
    ['KEYSTORE_KEY_PASSWORD', 'password', 'signing-key-password'],
    ['KEYSTORE_STORE_PASSWORD', 'password', 'signing-store-password'],
    ['PLAY_CONFIG_JSON', '.json', 'signing-play-account'],
  ],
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
  await Promise.all(fields[currentPlatform].map(async ([key, type]) => {
    const value = values.get(key)
    if (value instanceof File && value.size) {
      credentials[key] = await encodeFile(value)
    }
    else if (typeof value === 'string') {
      // Preserve leading/trailing whitespace on passwords and KEYSTORE_KEY_ALIAS (prescan compares aliases literally).
      const normalized = type === 'password' || key === 'KEYSTORE_KEY_ALIAS' ? value : value.trim()
      if (normalized)
        credentials[key] = normalized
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

async function save(event: SubmitEvent) {
  if (busy.value)
    return
  const form = event.currentTarget as HTMLFormElement
  const values = new FormData(form)
  busy.value = true
  feedback.value = ''
  feedbackIsError.value = false
  try {
    const credentials = await buildCredentialsPayload(values, platform.value)
    const { error } = await invokeCapgoApi('build/credentials/session', {
      method: 'PUT',
      retries: 0,
      body: { app_id: props.appId, platform: platform.value, mode: 'merge', credentials },
    })
    if (error)
      throw error
    form.reset()
    feedbackIsError.value = false
    feedback.value = 'signing-saved'
  }
  catch (error) {
    feedbackIsError.value = true
    const message = error instanceof Error ? error.message : ''
    feedback.value = SAVE_ERROR_FEEDBACK[message] ?? 'signing-save-failed'
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <section id="signing-credentials" class="mb-6 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6 dark:border-white/10 dark:bg-slate-800/60" data-test="signing-credentials">
    <h2 class="text-lg font-semibold">
      {{ t('signing-credentials') }}
      <span class="ml-2 px-2 py-0.5 align-middle text-[10px] font-semibold uppercase rounded border border-azure-500/40 bg-azure-500/10 text-azure-700 dark:text-azure-200">{{ t('beta') }}</span>
    </h2>
    <label class="mt-4 block">
      {{ t('platform') }}
      <select v-model="platform" class="d-select d-select-bordered" :disabled="busy" @change="feedback = ''">
        <option value="ios">iOS</option>
        <option value="android">Android</option>
      </select>
    </label>
    <form :key="platform" autocomplete="off" @submit.prevent="save">
      <fieldset :disabled="busy" class="grid gap-3 py-4">
        <label v-for="[key, type, label] in fields[platform]" :key="key" class="grid gap-1">
          {{ t(label) }}
          <input v-if="type.startsWith('.')" :name="key" type="file" :accept="type" class="d-file-input d-file-input-bordered">
          <input v-else :name="key" :type="type" class="d-input d-input-bordered">
          <span v-if="key === 'P12_PASSWORD'" class="text-xs text-gray-500 dark:text-gray-400">{{ t('signing-certificate-password-hint') }}</span>
        </label>
        <button type="submit" class="d-btn d-btn-primary justify-self-start" :aria-busy="busy ? 'true' : 'false'">
          <span v-if="busy" class="d-loading d-loading-spinner d-loading-xs" aria-hidden="true" />
          {{ t('save') }}
        </button>
      </fieldset>
    </form>
    <output
      v-if="feedback"
      :role="feedbackIsError ? 'alert' : 'status'"
      class="mt-2 block text-sm"
      :class="feedbackIsError ? 'text-rose-700 dark:text-rose-300' : 'text-emerald-700 dark:text-emerald-300'"
    >
      {{ t(feedback) }}
    </output>
  </section>
</template>
