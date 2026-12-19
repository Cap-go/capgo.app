<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import IconAlertTriangle from '~/icons/alert-triangle.svg?component'
import { loadProblemOccurrences, occurrenceId } from '~/services/compatibilityEvents'
import { useConsole } from '~/services/console'
import { getCachedImageSrc } from '~/services/imageCache'
import { useDismissedAlertsStore } from '~/stores/dismissedAlerts'
import { useMainStore } from '~/stores/main'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

const props = defineProps<{
  appId: string
  preloadedCount?: number
  // Open occurrences when preloaded, used to remember a cleared alert.
  preloadedOccurrenceIds?: string[]
  appName?: string
  appIconUrl?: string | null
  appAcronym?: string
}>()

const emit = defineEmits<{
  navigate: []
}>()

const router = useRouter()
const { t } = useI18n()
const capgo = useConsole()
const main = useMainStore()
const dismissedAlerts = useDismissedAlertsStore()

const fetchedCount = ref(0)
const fetchedOccurrenceIds = ref<string[]>([])
let loadSequence = 0

const unresolvedCount = computed(() => (
  props.preloadedCount !== undefined ? props.preloadedCount : fetchedCount.value
))

const occurrenceIds = computed(() => (
  props.preloadedCount !== undefined ? (props.preloadedOccurrenceIds ?? []) : fetchedOccurrenceIds.value
))

const visible = computed(() => unresolvedCount.value > 0 && !dismissedAlerts.isCompatDismissed(props.appId, occurrenceIds.value))

watch(occurrenceIds, ids => dismissedAlerts.rememberClearedRows(props.appId, ids), { immediate: true })

function dismiss() {
  if (visible.value)
    dismissedAlerts.dismissCompat(props.appId, occurrenceIds.value)
}

const compatibilityLocation = computed(() => `/app/${encodeURIComponent(props.appId)}/observe/compatibility`)

async function fetchUnresolvedCount() {
  const appId = props.appId
  const seq = ++loadSequence
  if (props.preloadedCount !== undefined || !appId) {
    fetchedCount.value = 0
    fetchedOccurrenceIds.value = []
    return
  }

  try {
    // Count occurrences, not raw rows: one channel change is many per-platform
    // rows. Expected changes (the channel's update strategy keeps the bundle
    // off older store builds) are not problems, so they are not counted.
    const occurrences = await loadProblemOccurrences(capgo, appId, main.authGeneration)
    if (seq === loadSequence) {
      fetchedCount.value = occurrences.length
      fetchedOccurrenceIds.value = occurrences.map(occurrenceId)
    }
  }
  catch (error) {
    console.error('[CompatibilityBanner] Error fetching unresolved count:', error)
    if (seq === loadSequence) {
      fetchedCount.value = 0
      fetchedOccurrenceIds.value = []
    }
  }
}

function viewCompatibility() {
  emit('navigate')
  router.push(compatibilityLocation.value)
}

watch(() => [props.appId, props.preloadedCount] as const, () => {
  fetchUnresolvedCount()
}, { immediate: true })

defineExpose({
  refresh: fetchUnresolvedCount,
  dismiss,
})
</script>

<template>
  <a
    v-if="visible"
    :href="resolveRouterHref(router, compatibilityLocation)"
    data-test="compatibility-banner"
    class="flex items-center justify-between w-full gap-3 px-4 py-2 mb-4 text-left transition-colors border rounded-lg cursor-pointer min-h-11 border-amber-200 bg-amber-50 hover:bg-amber-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 dark:bg-amber-900/20 dark:border-amber-800 dark:hover:bg-amber-900/30"
    @click="handleNavigationClick($event, viewCompatibility)"
  >
    <span class="flex items-center min-w-0 gap-3">
      <template v-if="props.appName">
        <img
          v-if="props.appIconUrl"
          :src="getCachedImageSrc(props.appIconUrl)"
          :alt="`${props.appName} icon`"
          class="size-6 shrink-0 rounded-md object-cover ring-1 ring-amber-300/60 dark:ring-white/10"
        >
        <span
          v-else
          class="flex size-6 shrink-0 items-center justify-center rounded-md bg-amber-100 text-[10px] font-semibold text-amber-800 dark:bg-amber-900/50 dark:text-amber-200"
          aria-hidden="true"
        >
          {{ props.appAcronym || props.appName.slice(0, 2).toUpperCase() }}
        </span>
      </template>
      <IconAlertTriangle v-else class="w-5 h-5 shrink-0 text-amber-600 dark:text-amber-400" />
      <span class="min-w-0 text-sm">
        <template v-if="props.appName">
          <span class="flex items-center gap-1.5 font-semibold text-amber-900 dark:text-amber-100">
            <IconAlertTriangle class="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <span class="truncate">{{ props.appName }}</span>
          </span>
          <span class="block text-xs text-amber-700 dark:text-amber-300">
            {{ t('compatibility-unresolved-banner', { count: unresolvedCount }) }}
          </span>
        </template>
        <template v-else>
          <span class="font-semibold text-amber-900 dark:text-amber-100">{{ t('compatibility-events') }}</span>
          <span class="text-amber-700 dark:text-amber-300"> · {{ t('compatibility-unresolved-banner', { count: unresolvedCount }) }}</span>
        </template>
      </span>
    </span>
    <!-- Visual affordance only: the whole banner is the button, so this is a span. -->
    <span
      data-test="compatibility-banner-view"
      class="px-3 py-1 text-sm font-medium text-white rounded-md shrink-0 bg-amber-600"
    >
      {{ t('compatibility-view-details') }}
    </span>
  </a>
</template>
