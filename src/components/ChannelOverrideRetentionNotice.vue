<script setup lang="ts">
import { onMounted, useId, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import IconExternalLink from '~icons/heroicons/arrow-top-right-on-square'
import IconInformationCircle from '~icons/heroicons/information-circle'
import { useAnchorPopover } from '~/composables/useAnchorPopover'

withDefaults(defineProps<{
  /** Optional visible label next to the icon. */
  showLabel?: boolean
}>(), {
  showLabel: false,
})

const { t } = useI18n()
const open = defineModel<boolean>('open', { default: false })

/**
 * Keep in sync with cleanup_old_channel_devices retention (90 days). Only
 * device self-set overrides (channel_devices.is_self_set) expire.
 */
const CHANNEL_OVERRIDE_RETENTION_DAYS = 90

const docsUrl = 'https://capgo.app/docs/live-updates/channels/'
const panelId = `channel-override-retention-${useId()}`
const trigger = useTemplateRef<HTMLButtonElement>('trigger')
const panel = useTemplateRef<HTMLElement>('panel')

// Shared anchored-panel behavior: placement between the native bars, outside
// click, Escape (focus back on the trigger) and reposition on scroll/resize/keyboard.
const { isOpen, popoverStyle, openPanel, closePanel, togglePanel } = useAnchorPopover({
  triggerRef: trigger,
  popoverRef: panel,
  defaultWidth: 352,
  align: 'end',
  // Design cap: min(70vh, 24rem).
  maxHeight: () => Math.min(window.innerHeight * 0.7, 384),
})

watch(isOpen, (value) => {
  open.value = value
})
watch(open, (value) => {
  if (value === isOpen.value)
    return
  if (value)
    void openPanel()
  else
    closePanel()
})
// v-model:open can start true: open once the trigger is in the DOM.
onMounted(() => {
  if (open.value && !isOpen.value)
    void openPanel()
})
</script>

<template>
  <div class="relative inline-flex items-center">
    <button
      ref="trigger"
      type="button"
      class="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md px-2 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-100 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500 focus-visible:ring-offset-2 dark:text-gray-200 dark:hover:bg-gray-700 dark:hover:text-white dark:focus-visible:ring-offset-gray-900"
      :class="showLabel ? 'justify-start' : ''"
      :aria-expanded="isOpen"
      :aria-controls="panelId"
      :aria-label="t('channel-override-retention-help')"
      @click="togglePanel()"
    >
      <IconInformationCircle class="size-5 shrink-0 text-azure-600 dark:text-azure-300" aria-hidden="true" />
      <span v-if="showLabel">{{ t('channel-override-retention-help') }}</span>
    </button>

    <Teleport to="body">
      <div
        v-if="isOpen"
        :id="panelId"
        ref="panel"
        role="dialog"
        :aria-label="t('channel-override-retention-title', { days: CHANNEL_OVERRIDE_RETENTION_DAYS })"
        class="fixed z-[100] w-[min(100vw-2rem,22rem)] overflow-y-auto rounded-lg border border-gray-200 bg-white p-4 text-left shadow-xl dark:border-gray-600 dark:bg-gray-800"
        :style="popoverStyle"
      >
        <p class="text-sm font-semibold text-gray-900 dark:text-white">
          {{ t('channel-override-retention-title', { days: CHANNEL_OVERRIDE_RETENTION_DAYS }) }}
        </p>
        <i18n-t
          keypath="channel-override-retention-desc"
          tag="p"
          class="mt-2 text-sm leading-6 text-gray-700 dark:text-gray-200"
        >
          <template #days>
            <span class="font-semibold tabular-nums text-gray-900 dark:text-white">{{ CHANNEL_OVERRIDE_RETENTION_DAYS }}</span>
          </template>
          <template #defaultChannel>
            <code class="rounded bg-gray-100 px-1 py-0.5 font-mono text-xs font-medium text-gray-900 dark:bg-gray-700 dark:text-gray-100">defaultChannel</code>
          </template>
          <template #setChannel>
            <code class="rounded bg-gray-100 px-1 py-0.5 font-mono text-xs font-medium text-gray-900 dark:bg-gray-700 dark:text-gray-100">setChannel()</code>
          </template>
        </i18n-t>
        <a
          :href="docsUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="mt-3 inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-azure-700 underline-offset-2 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500 dark:text-azure-300"
        >
          {{ t('channel-override-retention-learn-more') }}
          <IconExternalLink class="size-3.5 shrink-0" aria-hidden="true" />
        </a>
      </div>
    </Teleport>
  </div>
</template>
