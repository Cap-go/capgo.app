<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import IconAlertTriangle from '~icons/lucide/alert-triangle'
import { loadProblemOccurrences } from '~/services/compatibilityEvents'
import { useConsole } from '~/services/console'

const props = defineProps<{
  appId: string
}>()

const router = useRouter()
const { t } = useI18n()
const capgo = useConsole()

const unresolvedCount = ref(0)
let loadSequence = 0

async function fetchUnresolvedCount() {
  const appId = props.appId
  const seq = ++loadSequence
  if (!appId) {
    unresolvedCount.value = 0
    return
  }

  try {
    // Count occurrences, not raw rows: one channel change is many per-platform
    // rows. Expected changes (the channel's update strategy keeps the bundle
    // off older store builds) are not problems, so they are not counted.
    const nextCount = (await loadProblemOccurrences(capgo, appId)).length
    if (seq === loadSequence)
      unresolvedCount.value = nextCount
  }
  catch (error) {
    console.error('[CompatibilityBanner] Error fetching unresolved count:', error)
    if (seq === loadSequence)
      unresolvedCount.value = 0
  }
}

function viewCompatibility() {
  router.push(`/app/${encodeURIComponent(props.appId)}/observe/compatibility`)
}

watch(() => props.appId, () => {
  fetchUnresolvedCount()
}, { immediate: true })

defineExpose({
  refresh: fetchUnresolvedCount,
})
</script>

<template>
  <button
    v-if="unresolvedCount > 0"
    type="button"
    data-test="compatibility-banner"
    class="flex items-center justify-between w-full gap-3 px-4 py-2 mb-4 text-left transition-colors border rounded-lg cursor-pointer min-h-11 border-amber-200 bg-amber-50 hover:bg-amber-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 dark:bg-amber-900/20 dark:border-amber-800 dark:hover:bg-amber-900/30"
    @click="viewCompatibility"
  >
    <span class="flex items-center min-w-0 gap-3">
      <IconAlertTriangle class="w-5 h-5 shrink-0 text-amber-600 dark:text-amber-400" />
      <span class="min-w-0 text-sm">
        <span class="font-semibold text-amber-900 dark:text-amber-100">{{ t('compatibility-events') }}</span>
        <span class="text-amber-700 dark:text-amber-300"> · {{ t('compatibility-unresolved-banner', { count: unresolvedCount }) }}</span>
      </span>
    </span>
    <!-- Visual affordance only: the whole banner is the button, so this is a span. -->
    <span
      data-test="compatibility-banner-view"
      class="px-3 py-1 text-sm font-medium text-white rounded-md shrink-0 bg-amber-600"
    >
      {{ t('compatibility-view-details') }}
    </span>
  </button>
</template>
