<script setup lang="ts">
import { Capacitor } from '@capacitor/core'
import { useElementSize, useWindowSize } from '@vueuse/core'
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import IconExternalLink from '~icons/lucide/external-link'
import IconInfo from '~icons/lucide/info'
import IconPlay from '~icons/lucide/play'
import IconSmartphone from '~icons/lucide/smartphone'
import { buildBundlePreviewDeepLink, buildChannelPreviewDeepLink, resolvePreviewLinkOrigin } from '~/services/previewLinks'
import { routePreviewScan } from '~/services/previewNavigation'
import { buildPreviewQrCodeDataUrl } from '~/services/previewQrCode'
import { getRuntimeConfig } from '~/services/runtimeConfig'
import { buildChannelPreviewSubdomain, buildPreviewSubdomain } from '../../shared/preview-subdomain.ts'

const props = withDefaults(defineProps<{
  appId: string
  versionId?: number
  channelId?: number
  channelName?: string
  browserPreview?: boolean
  browserPreviewUnavailableReason?: 'missing-manifest' | 'encrypted' | null
  nativeStylePreview?: boolean
}>(), {
  browserPreview: true,
  browserPreviewUnavailableReason: null,
  nativeStylePreview: false,
})

const { t } = useI18n()
const router = useRouter()
const isNativePlatform = Capacitor.isNativePlatform()

// Device configurations
const devices = {
  iphone: {
    name: 'iPhone',
    width: 375,
    height: 812,
    frameClass: 'rounded-[40px]',
    screenClass: 'rounded-[28px] [clip-path:inset(0_round_28px)]',
  },
  pixel: {
    name: 'Google Pixel',
    width: 412,
    height: 915,
    frameClass: 'rounded-[30px]',
    screenClass: 'rounded-[18px] [clip-path:inset(0_round_18px)]',
  },
}

type DeviceType = keyof typeof devices
const selectedDevice = ref<DeviceType>('iphone')
const qrCodeDataUrl = ref('')
const isMobile = ref(false)

onMounted(() => {
  checkMobile()
  window.addEventListener('resize', checkMobile)
  generateQRCode()
})

onUnmounted(() => {
  window.removeEventListener('resize', checkMobile)
})

function checkMobile() {
  isMobile.value = window.innerWidth < 768
}

const currentDevice = computed(() => devices[selectedDevice.value])
const phoneStageRef = useTemplateRef<HTMLDivElement>('phoneStageRef')
const { width: stageWidth } = useElementSize(phoneStageRef)
const { height: windowHeight } = useWindowSize()
const FRAME_PADDING = 24
const phoneFrameWidth = computed(() => currentDevice.value.width + FRAME_PADDING)
const phoneFrameHeight = computed(() => currentDevice.value.height + FRAME_PADDING)
const phoneScale = computed(() => {
  const maxHeight = Math.max(460, Math.min(phoneFrameHeight.value, windowHeight.value - 130))
  const maxWidth = stageWidth.value > 0 ? stageWidth.value : phoneFrameWidth.value
  return Math.min(1, maxHeight / phoneFrameHeight.value, maxWidth / phoneFrameWidth.value)
})
const scaledPhoneWidth = computed(() => Math.round(phoneFrameWidth.value * phoneScale.value))
const scaledPhoneHeight = computed(() => Math.round(phoneFrameHeight.value * phoneScale.value))
const isEncryptedPreview = computed(() => props.browserPreviewUnavailableReason === 'encrypted')
const showBrowserPreview = computed(() => props.browserPreview && !isEncryptedPreview.value)
const showNativeStylePreview = computed(() => isNativePlatform || isMobile.value || props.nativeStylePreview)
const showQrCode = computed(() => !!qrCodeDataUrl.value && !isEncryptedPreview.value && (!isMobile.value || !showBrowserPreview.value))
const browserPreviewHelp = computed(() => {
  if (props.browserPreviewUnavailableReason === 'missing-manifest') {
    return {
      title: t('web-preview-needs-manifest'),
      description: t('web-preview-needs-manifest-description'),
      command: 'npx @capgo/cli@latest bundle upload --delta',
    }
  }

  if (props.browserPreviewUnavailableReason === 'encrypted') {
    return {
      title: t('web-preview-encrypted-unavailable'),
      description: t('web-preview-encrypted-unavailable-description'),
      command: '',
    }
  }

  return null
})

const configuredAppUrl = computed(() => getRuntimeConfig().appUrl)
const previewLinkOrigin = computed(() => resolvePreviewLinkOrigin({
  configuredAppUrl: configuredAppUrl.value,
  isNativePlatform,
  locationOrigin: globalThis.location.origin,
}))

function extractPreviewBaseDomain(hostname: string): string | null {
  if (!hostname.includes('.') || hostname === '127.0.0.1')
    return null
  const hostParts = hostname.split('.')
  // Check if hostname contains an env segment (dev, preprod, staging, etc.)
  const envSegments = ['dev', 'preprod', 'staging']
  const hasEnvSegment = hostParts.length > 2 && envSegments.some(env => hostParts.includes(env))
  return hasEnvSegment ? hostParts.slice(-3).join('.') : hostParts.slice(-2).join('.')
}

const isSelfHostedOrigin = computed(() => !previewLinkOrigin.value && !!configuredAppUrl.value)

const selfHostedPreviewBaseDomain = computed<string | null>(() => {
  if (!isSelfHostedOrigin.value || !configuredAppUrl.value)
    return null
  try {
    return extractPreviewBaseDomain(new URL(configuredAppUrl.value).hostname)
  }
  catch {
    return null
  }
})

// Build the preview URL using a reversible preview subdomain format.
const previewUrl = computed<string | null>(() => {
  try {
    const hasVersionId = typeof props.versionId === 'number'
    const hasChannelId = typeof props.channelId === 'number'

    if (hasVersionId === hasChannelId) {
      console.error('BundlePreviewFrame requires exactly one preview target')
      return null
    }

    const subdomain = hasChannelId
      ? buildChannelPreviewSubdomain(props.appId, props.channelId as number)
      : buildPreviewSubdomain(props.appId, props.versionId as number)
    // Extract base domain from canonical preview origin or current host, default to capgo.app for localhost
    // Preserve environment segments (e.g., 'dev' or 'preprod' in console.preprod.capgo.app)
    if (isSelfHostedOrigin.value) {
      if (!selfHostedPreviewBaseDomain.value)
        return null
      return `https://${subdomain}.preview.${selfHostedPreviewBaseDomain.value}/`
    }

    let hostname = globalThis.location.hostname
    if (previewLinkOrigin.value) {
      try {
        hostname = new URL(previewLinkOrigin.value).hostname
      }
      catch {
        // Fall back to location.hostname when previewLinkOrigin is not a valid URL
      }
    }
    const baseDomain = extractPreviewBaseDomain(hostname) ?? 'capgo.app'
    return `https://${subdomain}.preview.${baseDomain}/`
  }
  catch (error) {
    console.error('Failed to build preview URL:', error)
    return null
  }
})

const qrCodeUrl = computed<string | null>(() => {
  if (!previewUrl.value)
    return null

  // On self-hosted builds, include the instance-specific payload URL so /scan
  // fetches from the self-hosted preview domain rather than production capgo.app.
  const selfHostedPayloadUrl = isSelfHostedOrigin.value
    ? new URL('/.capgo/preview.json', previewUrl.value).toString()
    : undefined

  if (typeof props.channelId === 'number' && props.channelName) {
    return buildChannelPreviewDeepLink({
      appId: props.appId,
      channelId: props.channelId,
      channelName: props.channelName,
      origin: previewLinkOrigin.value,
      payloadUrl: selfHostedPayloadUrl,
    })
  }

  if (typeof props.versionId === 'number') {
    return buildBundlePreviewDeepLink({
      appId: props.appId,
      origin: previewLinkOrigin.value,
      payloadUrl: selfHostedPayloadUrl,
      versionId: props.versionId,
    })
  }

  return previewUrl.value
})
const startPreviewDisabled = computed(() => {
  if (isEncryptedPreview.value)
    return true
  if (isNativePlatform)
    return !qrCodeUrl.value
  return !previewUrl.value || !!browserPreviewHelp.value
})
// Generate QR code linking to the preview URL
function generateQRCode() {
  if (!qrCodeUrl.value || isEncryptedPreview.value) {
    qrCodeDataUrl.value = ''
    return
  }

  try {
    qrCodeDataUrl.value = buildPreviewQrCodeDataUrl(qrCodeUrl.value)
  }
  catch (error) {
    console.error('Failed to generate QR code:', error)
  }
}

// Watch for URL/encryption changes to regenerate QR
watch([qrCodeUrl, isEncryptedPreview], generateQRCode)

function openExternal() {
  if (!previewUrl.value)
    return
  window.open(previewUrl.value, '_blank')
}

async function startNativePreview() {
  if (!qrCodeUrl.value)
    return

  await routePreviewScan(router, qrCodeUrl.value)
}

async function startPreview() {
  if (startPreviewDisabled.value)
    return

  if (isNativePlatform) {
    await startNativePreview()
    return
  }

  openExternal()
}
</script>

<template>
  <div
    v-if="showNativeStylePreview"
    class="flex min-h-[calc(100dvh-8rem)] w-full flex-col items-center justify-center gap-5 px-4 py-6"
  >
    <button
      type="button"
      class="d-btn d-btn-primary min-h-12 w-full max-w-xs gap-2"
      :disabled="startPreviewDisabled"
      @click="startPreview"
    >
      <IconPlay class="h-5 w-5" />
      {{ t('start-preview') }}
    </button>

    <div
      v-if="qrCodeDataUrl"
      class="flex w-full max-w-xs flex-col items-center rounded-xl bg-white p-5 shadow-lg dark:bg-gray-800"
    >
      <img
        :src="qrCodeDataUrl"
        :alt="t('qr-code-preview-alt')"
        class="mb-3 h-44 w-44"
      >
      <p class="max-w-40 text-center text-sm text-gray-600 dark:text-gray-400">
        {{ t('scan-qr-to-preview') }}
      </p>
    </div>

    <div
      v-if="browserPreviewHelp && (!isNativePlatform || isEncryptedPreview)"
      class="w-full max-w-xs rounded-lg border border-blue-100 bg-blue-50 p-3 text-left dark:border-blue-500/30 dark:bg-blue-500/10"
    >
      <div class="flex items-start gap-2">
        <IconInfo class="mt-0.5 h-4 w-4 shrink-0 text-blue-600 dark:text-blue-300" />
        <div class="min-w-0">
          <p class="text-sm font-semibold text-blue-950 dark:text-blue-100">
            {{ browserPreviewHelp.title }}
          </p>
          <p class="mt-1 text-xs leading-5 text-blue-900/80 dark:text-blue-100/80">
            {{ browserPreviewHelp.description }}
          </p>
          <code
            v-if="browserPreviewHelp.command"
            class="mt-2 block overflow-x-auto rounded-md bg-white px-2 py-1.5 text-[11px] text-slate-800 dark:bg-slate-950 dark:text-slate-100"
          >
            {{ browserPreviewHelp.command }}
          </code>
        </div>
      </div>
    </div>
  </div>

  <div v-else class="relative w-full px-4 py-3 md:px-6 md:py-4">
    <div
      class="mx-auto max-w-5xl gap-6"
      :class="showBrowserPreview
        ? 'grid items-start lg:grid-cols-[minmax(0,1fr)_17rem]'
        : 'flex min-h-[calc(100dvh-10rem)] items-center justify-center'"
    >
      <div v-if="showBrowserPreview" ref="phoneStageRef" class="flex min-w-0 justify-center">
        <div
          class="relative shrink-0"
          :style="{
            width: `${scaledPhoneWidth}px`,
            height: `${scaledPhoneHeight}px`,
          }"
        >
          <div
            class="relative origin-top-left bg-gray-900 p-3 shadow-2xl ring-1 ring-white/10"
            :class="currentDevice.frameClass"
            :style="{
              width: `${phoneFrameWidth}px`,
              height: `${phoneFrameHeight}px`,
              transform: `scale(${phoneScale})`,
            }"
          >
            <div
              v-if="selectedDevice === 'iphone'"
              class="absolute top-3 left-1/2 z-10 h-7 w-32 -translate-x-1/2 rounded-b-2xl bg-gray-900"
            />

            <div
              class="h-full w-full overflow-hidden bg-white"
              :class="currentDevice.screenClass"
            >
              <iframe
                title="Preview App"
                :src="previewUrl || 'about:blank'"
                class="border-0"
                :style="{
                  width: `${currentDevice.width}px`,
                  height: `${currentDevice.height}px`,
                }"
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                allow="accelerometer; camera; encrypted-media; geolocation; gyroscope; microphone"
              />
            </div>
          </div>
        </div>
      </div>

      <aside
        v-if="showBrowserPreview || showQrCode || browserPreviewHelp"
        class="flex w-full flex-col gap-4"
        :class="showBrowserPreview ? 'lg:sticky lg:top-4' : 'max-w-sm'"
      >
        <div
          v-if="showBrowserPreview"
          class="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-sm dark:border-white/10 dark:bg-slate-800/60"
        >
          <div class="grid grid-cols-2 gap-1 rounded-lg bg-gray-200 p-1 dark:bg-gray-800">
            <button
              type="button"
              class="d-btn d-btn-ghost d-btn-sm [--size:2.25rem] h-9 min-h-9 gap-1.5 rounded-md border-none px-2.5 text-xs font-medium shadow-none"
              :class="selectedDevice === 'iphone'
                ? 'bg-white text-gray-900 shadow-sm hover:bg-white dark:bg-gray-700 dark:text-white dark:hover:bg-gray-700'
                : 'bg-transparent text-gray-600 hover:bg-gray-300/60 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-700/60 dark:hover:text-white'"
              @click="selectedDevice = 'iphone'"
            >
              <IconSmartphone class="h-4 w-4 shrink-0" aria-hidden="true" />
              <span class="truncate">{{ t('device-iphone') }}</span>
            </button>
            <button
              type="button"
              class="d-btn d-btn-ghost d-btn-sm [--size:2.25rem] h-9 min-h-9 gap-1.5 rounded-md border-none px-2.5 text-xs font-medium shadow-none"
              :class="selectedDevice === 'pixel'
                ? 'bg-white text-gray-900 shadow-sm hover:bg-white dark:bg-gray-700 dark:text-white dark:hover:bg-gray-700'
                : 'bg-transparent text-gray-600 hover:bg-gray-300/60 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-700/60 dark:hover:text-white'"
              @click="selectedDevice = 'pixel'"
            >
              <IconSmartphone class="h-4 w-4 shrink-0" aria-hidden="true" />
              <span class="truncate">{{ t('device-pixel') }}</span>
            </button>
          </div>
          <button
            type="button"
            class="d-btn d-btn-ghost d-btn-sm [--size:2.25rem] h-9 min-h-9 w-full gap-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 shadow-xs hover:bg-slate-50 hover:text-slate-900 dark:border-white/10 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700 dark:hover:text-white"
            :disabled="!previewUrl"
            @click="openExternal"
          >
            <IconExternalLink class="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{{ t('open-in-external') }}</span>
          </button>
        </div>

        <div
          v-if="showQrCode"
          class="flex w-full flex-col items-center rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-slate-800/60"
        >
          <img
            :src="qrCodeDataUrl"
            :alt="t('qr-code-preview-alt')"
            class="mb-3 h-44 w-44"
          >
          <p class="text-sm text-center text-gray-600 dark:text-gray-400 max-w-44">
            {{ t('scan-qr-to-preview') }}
          </p>

          <div
            v-if="browserPreviewHelp"
            class="mt-4 w-full rounded-lg border border-blue-100 bg-blue-50 p-3 text-left dark:border-blue-500/30 dark:bg-blue-500/10"
          >
            <div class="flex items-start gap-2">
              <IconInfo class="mt-0.5 h-4 w-4 shrink-0 text-blue-600 dark:text-blue-300" />
              <div class="min-w-0">
                <p class="text-sm font-semibold text-blue-950 dark:text-blue-100">
                  {{ browserPreviewHelp.title }}
                </p>
                <p class="mt-1 text-xs leading-5 text-blue-900/80 dark:text-blue-100/80">
                  {{ browserPreviewHelp.description }}
                </p>
                <code
                  v-if="browserPreviewHelp.command"
                  class="mt-2 block overflow-x-auto rounded-md bg-white px-2 py-1.5 text-[11px] text-slate-800 dark:bg-slate-950 dark:text-slate-100"
                >
                  {{ browserPreviewHelp.command }}
                </code>
              </div>
            </div>
          </div>
        </div>

        <div
          v-else-if="browserPreviewHelp"
          class="w-full rounded-lg border border-blue-100 bg-blue-50 p-3 text-left dark:border-blue-500/30 dark:bg-blue-500/10"
        >
          <div class="flex items-start gap-2">
            <IconInfo class="mt-0.5 h-4 w-4 shrink-0 text-blue-600 dark:text-blue-300" />
            <div class="min-w-0">
              <p class="text-sm font-semibold text-blue-950 dark:text-blue-100">
                {{ browserPreviewHelp.title }}
              </p>
              <p class="mt-1 text-xs leading-5 text-blue-900/80 dark:text-blue-100/80">
                {{ browserPreviewHelp.description }}
              </p>
            </div>
          </div>
        </div>
      </aside>
    </div>
  </div>
</template>
