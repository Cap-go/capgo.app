<script setup lang="ts">
import type { ReleaseLiveDeployment, ReleaseLiveRollout } from '~/composables/useReleaseLive'
import { onClickOutside, onKeyStroke, useMutationObserver } from '@vueuse/core'
import { computed, nextTick, onMounted, ref, useId, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import IconBell from '~icons/lucide/bell'
import CompatibilityBanner from '~/components/dashboard/CompatibilityBanner.vue'
import DeploymentBanner from '~/components/dashboard/DeploymentBanner.vue'
import ReleaseBanner from '~/components/dashboard/ReleaseBanner.vue'
import { useAnchorPlacement } from '~/composables/useAnchorPopover'
import { getCachedImageSrc } from '~/services/imageCache'

// The deploy, release and compatibility banners live behind one global top-bar
// bell button with a count; the banners stay mounted so each keeps loading its
// own state and the count stays accurate.
const props = withDefaults(defineProps<{
  appId: string
  appName?: string
  appIconUrl?: string | null
  release: ReleaseLiveDeployment | null
  adoptionPercent: number | null
  rollout?: ReleaseLiveRollout | null
  variant?: 'topbar' | 'inline'
}>(), {
  variant: 'topbar',
})

const emit = defineEmits<{
  deployed: []
}>()

const { t } = useI18n()
const route = useRoute()
const open = ref(false)
const alertCount = ref(0)
const panelId = useId()
const toggle = useTemplateRef<HTMLButtonElement>('toggle')
const panel = useTemplateRef<HTMLElement>('panel')
const stack = useTemplateRef<HTMLElement>('stack')
const compatibilityBanner = useTemplateRef<InstanceType<typeof CompatibilityBanner>>('compatibilityBanner')
const deploymentBanner = useTemplateRef<InstanceType<typeof DeploymentBanner>>('deploymentBanner')

function refreshBanners() {
  void compatibilityBanner.value?.refresh()
  void deploymentBanner.value?.refresh()
}

const displayAppName = computed(() => props.appName?.trim() || props.appId)
const displayAppSubtitle = computed(() => (props.appName?.trim() && props.appName.trim() !== props.appId ? props.appId : ''))
const appAcronym = computed(() => {
  const trimmed = displayAppName.value.trim()
  if (!trimmed)
    return '?'
  const parts = trimmed.split(/\s+/)
  const first = parts[0]?.[0] ?? ''
  const second = parts.length > 1 ? (parts[1]?.[0] ?? '') : (parts[0]?.[1] ?? '')
  return (first + second).toUpperCase()
})

const { style: panelStyle, update: updatePanelPosition } = useAnchorPlacement({
  anchor: () => toggle.value,
  panelRef: panel,
  active: () => open.value,
  align: 'end',
  defaultWidth: 560,
  margin: 12,
  maxHeight: () => 480,
})

async function toggleOpen() {
  open.value = !open.value
  if (open.value) {
    refreshBanners()
    updatePanelPosition()
    await nextTick()
    if (open.value)
      updatePanelPosition()
  }
}

function close(restoreFocus = false) {
  if (!open.value)
    return
  open.value = false
  if (restoreFocus)
    toggle.value?.focus()
}

function countAlerts() {
  // Hidden banners render as comment nodes, so element children are the
  // banners that currently have something to say.
  alertCount.value = stack.value?.children.length ?? 0
  if (alertCount.value === 0)
    open.value = false
}

watch(() => route.fullPath, () => {
  close(false)
})

watch(() => route.path, () => {
  refreshBanners()
})

useMutationObserver(stack, countAlerts, { childList: true })
onMounted(countAlerts)
onClickOutside(panel, () => {
  close(false)
}, { ignore: [toggle] })
onKeyStroke('Escape', (event) => {
  if (!open.value)
    return
  event.preventDefault()
  close(true)
})
</script>

<template>
  <div class="relative flex items-center" data-testid="alerts-menu">
    <button
      v-show="alertCount > 0"
      ref="toggle"
      type="button"
      class="relative focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
      :class="props.variant === 'inline'
        ? 'inline-flex items-center gap-2 px-3 text-sm font-medium transition-colors bg-white border rounded-lg h-11 border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
        : 'd-btn d-btn-ghost d-btn-square d-btn-sm text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white lg:text-slate-300 lg:hover:bg-slate-700/70 lg:hover:text-white'"
      :aria-expanded="open"
      :aria-controls="panelId"
      :aria-label="`${t('notifications')} (${alertCount}) — ${displayAppName}`"
      :title="`${t('notifications')} — ${displayAppName}`"
      data-testid="alerts-menu-toggle"
      @click="toggleOpen"
    >
      <IconBell :class="props.variant === 'inline' ? 'w-4 h-4' : 'size-4.5'" aria-hidden="true" />
      <span class="sr-only">{{ t('notifications') }}</span>
      <span
        class="d-badge d-badge-xs pointer-events-none min-w-4 border-0 bg-azure-500 px-1 text-[10px] font-semibold tabular-nums text-white"
        :class="props.variant === 'inline' ? '' : 'absolute -top-0.5 -right-0.5'"
      >
        {{ alertCount }}
      </span>
    </button>
    <Teleport to="body">
      <div
        v-show="open"
        :id="panelId"
        ref="panel"
        class="fixed z-40 flex w-[min(calc(100vw-24px),35rem)] flex-col overflow-hidden bg-white border shadow-xl rounded-xl border-slate-200 dark:bg-slate-800 dark:border-slate-700"
        :style="panelStyle"
        data-testid="alerts-menu-panel"
      >
        <!-- App-specific context header so each alert is clearly attributed to its app -->
        <div class="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 dark:border-slate-700">
          <div class="flex min-w-0 items-center gap-2">
            <img
              v-if="props.appIconUrl"
              :src="getCachedImageSrc(props.appIconUrl)"
              :alt="`${displayAppName} icon`"
              class="size-5 shrink-0 rounded-md object-cover ring-1 ring-slate-200 dark:ring-white/10"
            >
            <span
              v-else
              class="flex size-5 shrink-0 items-center justify-center rounded-md bg-slate-200 text-[10px] font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200"
              aria-hidden="true"
            >
              {{ appAcronym }}
            </span>
            <span class="truncate text-xs font-semibold text-slate-900 dark:text-white">
              {{ displayAppName }}
            </span>
            <span v-if="displayAppSubtitle" class="truncate font-mono text-[11px] text-slate-400 dark:text-slate-500">
              {{ displayAppSubtitle }}
            </span>
          </div>
          <span class="d-badge d-badge-xs shrink-0 border-0 bg-azure-500/15 text-[10px] font-semibold tabular-nums text-azure-700 dark:bg-azure-500/20 dark:text-azure-200">
            {{ alertCount }}
          </span>
        </div>
        <div ref="stack" class="flex flex-1 flex-col gap-2 overflow-y-auto p-2 [&>*]:mb-0!">
          <CompatibilityBanner ref="compatibilityBanner" :app-id="props.appId" />
          <DeploymentBanner ref="deploymentBanner" :app-id="props.appId" @open-dialog="close(false)" @deployed="emit('deployed')" />
          <ReleaseBanner :app-id="props.appId" :release="props.release" :adoption-percent="props.adoptionPercent" :rollout="props.rollout" />
        </div>
      </div>
    </Teleport>
  </div>
</template>
