<script setup lang="ts">
import type { OrganizationRole } from '~/stores/organization'
import type { Database } from '~/types/database.types'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import ChannelOverrideRetentionNotice from '~/components/ChannelOverrideRetentionNotice.vue'
import EmptyState from '~/components/EmptyState.vue'
import FormField from '~/components/forms/FormField.vue'
import PageHeader from '~/components/PageHeader.vue'
import { useChannelRecord } from '~/composables/useChannelRecord'
import { useDeviceDataCollection } from '~/composables/useDeviceDataCollection'
import IconAlertCircle from '~/icons/alert-circle.svg?component'
import plusOutline from '~/icons/plus.svg?component'
import { invokeCapgoApi } from '~/services/capgoApi'
import { getConsoleApiHost, useConsole } from '~/services/console'
import { withBuiltinChannelVersion } from '~/services/versions'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useDisplayStore } from '~/stores/display'
import { useOrganizationStore } from '~/stores/organization'
import { rules, validateField } from '~/utils/formValidation'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

interface Channel {
  version: Database['public']['Tables']['app_versions']['Row']
}

const route = useRoute('/app/[app].channel.[channel].devices')
const router = useRouter()
const dialogStore = useDialogV2Store()
const displayStore = useDisplayStore()
const organizationStore = useOrganizationStore()
const { t } = useI18n()
const capgo = useConsole()
const packageId = ref<string>('')
const id = ref<number>(0)
const loading = ref(true)
// Whether any device is forced to this channel; the table pages them through the API.
const hasDevices = ref(false)
const deviceCountError = ref(false)
// Cached row first, then a background refresh; stale reads never apply (see useChannelRecord).
const { channel, load: loadChannel, beginNavigation, isMounted } = useChannelRecord<Database['public']['Tables']['channels']['Row'] & Channel>({
  normalize: row => withBuiltinChannelVersion(row) as any,
})
const deviceIdInput = ref('')
const deviceIdErrors = computed(() => validateField(deviceIdInput.value.trim(), [
  rules.required(t('device-id')),
  rules.uuid(t('device-id')),
]))
const role = ref<OrganizationRole | null>(null)
const { collection: deviceDataCollection } = useDeviceDataCollection(() => channel.value?.version.app_id ?? packageId.value)

function countLowercaseLetters(str: string) {
  const matches = str.match(/[a-z]/g)
  return matches ? matches.length : 0
}

function countCapitalLetters(str: string) {
  const matches = str.match(/[A-Z]/g)
  return matches ? matches.length : 0
}

const deviceIdRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function AddDevice() {
  deviceIdInput.value = ''

  dialogStore.openDialog({
    title: t('type-device-id'),
    description: t('type-device-id-msg'),
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('continue'),
        role: 'primary',
        handler: async () => {
          return await customDeviceOverwritePart3()
        },
      },
    ],
  })
  await dialogStore.onDialogDismiss()
}

async function customDeviceOverwritePart3() {
  const input = deviceIdInput.value.trim()
  const deviceId = input

  if (!deviceIdRegex.test(input)) {
    toast.error(t('invalid-uuid'))
    return false
  }

  const bigLetters = countCapitalLetters(input)
  const smallLetters = countLowercaseLetters(input)

  if (bigLetters === smallLetters) {
    toast.error(t('cannot-determine-platform'))
    return false
  }
  const platform = bigLetters > smallLetters ? 'ios' : 'android'

  await customDeviceOverwritePart4(deviceId, platform)
}

async function customDeviceOverwritePart4(
  deviceId: string,
  platform: 'ios' | 'android',
) {
  dialogStore.openDialog({
    title: t('confirm-overwrite'),
    description: t('confirm-overwrite-msg').replace('$1', deviceId).replace('$2', channel.value?.name ?? '').replace('$3', channel.value?.version?.name ?? t('channel-builtin')),
    buttons: [
      {
        text: t('no'),
        role: 'cancel',
      },
      {
        text: t('yes'),
        role: 'primary',
        handler: async () => {
          await customDeviceOverwritePart5(deviceId, platform)
        },
      },
    ],
  })
  await dialogStore.onDialogDismiss()
}

async function setChannelDeviceOverride(deviceId: string) {
  const { data: currentSession } = await capgo.auth.getSession()!
  const currentJwt = currentSession.session?.access_token
  if (!currentJwt)
    throw new Error('Missing session')

  const response = await fetch(`${getConsoleApiHost()}/private/channel_device`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'authorization': `Bearer ${currentJwt}`,
    },
    body: JSON.stringify({
      app_id: route.params.app as string,
      channel_id: Number(route.params.channel),
      device_id: deviceId.toLowerCase(),
    }),
  })
  if (!response.ok)
    throw new Error(`Cannot set channel override: HTTP ${response.status}`)
}

async function customDeviceOverwritePart5(
  deviceId: string,
  platform: 'ios' | 'android',
) {
  // Check if this channel is the public (default) channel
  if (channel.value?.public === true) {
    toast.info(t('channel-override-ignored-default'))
    return
  }

  const { error: addDeviceError } = await invokeCapgoApi('private/create_device', {
    body: {
      device_id: deviceId,
      app_id: route.params.app as string,
      org_id: channel.value?.owner_org ?? '',
      platform,
      version_name: channel.value?.version?.name ?? 'builtin',
    },
  })

  if (addDeviceError) {
    console.error('addDeviceError', addDeviceError)
    toast.error(t('cannot-create-empty-device'))
    return
  }

  try {
    await setChannelDeviceOverride(deviceId)
  }
  catch (error) {
    console.error('overwriteError', error)
    toast.error(t('cannot-create-overwrite'))
    return
  }

  toast.info(t('cloud-replication-delay'))
  reload()
}

/** Check for one visible override, ignoring responses after navigation. */
async function getDeviceIds(isCurrent: () => boolean = () => true) {
  if (!channel.value || !isCurrent())
    return
  try {
    const { data, error } = await capgo
      .from('channel_devices')
      .select('channel_id')
      // ANY plus ORDER BY favors the channel index. With equality Postgres can
      // discard the ordering and scan unrelated devices before finding a match.
      .in('channel_id', [id.value])
      .eq('app_id', channel.value.app_id)
      .order('channel_id')
      .limit(1)
    // A failed check must not pretend the channel has no forced devices.
    if (error) {
      console.error('Cannot check forced devices', error)
      if (isCurrent()) {
        deviceCountError.value = true
        toast.error(t('something-went-wrong-try-again-later'))
      }
      return
    }
    if (isCurrent()) {
      deviceCountError.value = false
      hasDevices.value = (data?.length ?? 0) > 0
    }
  }
  catch (error) {
    console.error(error)
    if (isCurrent()) {
      deviceCountError.value = true
      toast.error(t('something-went-wrong-try-again-later'))
    }
  }
}

async function getChannel(force = false) {
  await loadChannel(id.value, force)
}

const retryingCount = ref(false)
let activeCountRequest = 0

async function reload() {
  if (retryingCount.value)
    return
  // A refresh after an edit: keep it on this channel without cancelling the
  // page load, and drop it (count and error toast included) once the page is gone.
  const channelId = id.value
  const requestId = ++activeCountRequest
  const isCurrent = () => isMounted() && id.value === channelId && activeCountRequest === requestId
  if (!isCurrent())
    return
  retryingCount.value = true
  try {
    await getChannel()
    await getDeviceIds(isCurrent)
  }
  finally {
    if (activeCountRequest === requestId)
      retryingCount.value = false
  }
}

// Load on navigation only: a watchEffect would also track the cached store
// channel read inside getChannel and refetch every time the refresh stores it.
watch(() => route.path, async () => {
  if (route.path.includes('/channel/') && route.path.includes('/devices')) {
    const isCurrent = beginNavigation()
    activeCountRequest += 1
    retryingCount.value = false
    loading.value = true
    hasDevices.value = false
    deviceCountError.value = false
    packageId.value = route.params.app as string
    id.value = Number(route.params.channel as string)
    await getChannel()
    await getDeviceIds(isCurrent)
    if (!isCurrent())
      return
    loading.value = false
    if (!channel.value?.name)
      displayStore.NavTitle = t('channel')
    displayStore.defaultBack = `/app/${route.params.app}/channels`

    // Load role
    await organizationStore.awaitInitialLoad()
    const appRole = await organizationStore.getCurrentRoleForApp(packageId.value)
    if (isCurrent())
      role.value = appRole
  }
}, { immediate: true })
</script>

<template>
  <div>
    <PageLoader v-if="loading" />
    <div v-else-if="channel">
      <div class="w-full h-full px-4 pt-4 mx-auto mb-8 space-y-5 overflow-y-auto sm:px-6 lg:px-8 max-w-9xl max-h-fit">
        <PageHeader
          :title="t('devices')"
          :help="t('devices-description')"
          docs-url="https://capgo.app/docs/webapp/devices/"
        />
        <div class="flex flex-col overflow-hidden overflow-y-auto bg-white border shadow-sm md:rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <DeviceTable v-if="hasDevices" :app-id="channel.version.app_id" :override-channel-id="channel.id" :channel="channel" :device-data-collection="deviceDataCollection" show-add-button @add-device="AddDevice" />
          <EmptyState
            v-else-if="deviceCountError"
            :icon="IconAlertCircle"
            icon-class="text-red-500"
            :title="t('error-loading-data')"
            :description="t('something-went-wrong-try-again-later')"
          >
            <template #action>
              <button type="button" class="mt-4 text-white d-btn d-btn-primary" :disabled="retryingCount" @click="reload">
                {{ t('retry') }}
              </button>
            </template>
          </EmptyState>
          <template v-else-if="!dialogStore.showDialog">
            <div class="flex min-h-96 items-center justify-center px-6 py-10 text-center">
              <div class="flex max-w-2xl flex-col items-center">
                <h2 class="text-xl font-semibold text-slate-900 dark:text-white">
                  {{ t('forced-devices-not-found') }}
                </h2>
                <i18n-t keypath="forced-devices-description" tag="p" class="mt-3 text-sm leading-6 text-slate-500 dark:text-slate-300">
                  <template #setChannel>
                    <code class="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700 dark:bg-slate-700 dark:text-slate-100">setChannel()</code>
                  </template>
                </i18n-t>
                <div class="mt-4">
                  <ChannelOverrideRetentionNotice show-label />
                </div>
                <button type="button" class="mt-8 gap-2 text-white d-btn d-btn-primary" @click="AddDevice">
                  <plusOutline class="h-5 w-5" aria-hidden="true" />
                  {{ t('force-device-to-channel') }}
                </button>
              </div>
            </div>
          </template>
        </div>
      </div>
    </div>
    <EmptyState
      v-else
      :icon="IconAlertCircle"
      icon-class="text-red-500"
      :title="t('channel-not-found')"
      :description="t('channel-not-found-description')"
    >
      <template #action>
        <a
          :href="resolveRouterHref(router, `/app/${packageId}/channels`)"
          class="mt-4 text-white d-btn d-btn-primary"
          @click="handleNavigationClick($event, () => router.push(`/app/${packageId}/channels`))"
        >
          {{ t('back-to-channels') }}
        </a>
      </template>
    </EmptyState>

    <!-- Teleport Content for Add Device Modal -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.title === t('type-device-id')" defer to="#dialog-v2-content">
      <div class="space-y-4">
        <ChannelOverrideRetentionNotice show-label />
        <FormField
          v-model="deviceIdInput"
          type="text"
          :placeholder="t('device-id-placeholder')"
          :label="t('device-id')"
          :errors="deviceIdErrors"
        />
      </div>
    </Teleport>
  </div>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
