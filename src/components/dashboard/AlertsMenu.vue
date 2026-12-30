<script setup lang="ts">
import type { ReleaseLiveDeployment, ReleaseLiveRollout } from '~/composables/useReleaseLive'
import type { OrgCompatibilityAlert } from '~/services/compatibilityEvents'
import { onClickOutside, onKeyStroke, useMutationObserver } from '@vueuse/core'
import { computed, nextTick, onMounted, ref, useId, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import CompatibilityBanner from '~/components/dashboard/CompatibilityBanner.vue'
import DeploymentBanner from '~/components/dashboard/DeploymentBanner.vue'
import ReleaseBanner from '~/components/dashboard/ReleaseBanner.vue'
import EmptyState from '~/components/EmptyState.vue'
import Spinner from '~/components/Spinner.vue'
import { useAnchorPlacement } from '~/composables/useAnchorPopover'
import IconBell from '~/icons/notifications.svg?component'
import { loadOrgProblemOccurrences } from '~/services/compatibilityEvents'
import { useConsole } from '~/services/console'
import { getCachedImageSrc } from '~/services/imageCache'
import { useDismissedAlertsStore } from '~/stores/dismissedAlerts'
import { useMainStore } from '~/stores/main'

interface OrgAlertApp {
  app_id: string
  name?: string | null
  icon_url?: string | null
}

// One global top-bar bell button that stays visible everywhere in the console:
// - Inside an app (`/app/:app`), displays that app's deploy, release, and
//   compatibility banners.
// - Outside an app (`/apps`, `/dashboard`, `/settings`, `/more`, etc.), shows
//   org-wide compatibility alerts attributed to each affected app.
const props = withDefaults(defineProps<{
  appId?: string
  appName?: string
  appIconUrl?: string | null
  organizationName?: string
  organizationApps?: readonly OrgAlertApp[]
  release?: ReleaseLiveDeployment | null
  adoptionPercent?: number | null
  rollout?: ReleaseLiveRollout | null
  variant?: 'topbar' | 'inline'
}>(), {
  appId: '',
  appName: '',
  appIconUrl: null,
  organizationName: '',
  organizationApps: () => [],
  release: null,
  adoptionPercent: null,
  rollout: null,
  variant: 'topbar',
})

const emit = defineEmits<{
  deployed: []
}>()

const { t } = useI18n()
const route = useRoute()
const capgo = useConsole()
const main = useMainStore()
const dismissedAlerts = useDismissedAlertsStore()
const open = ref(false)
const appAlertCount = ref(0)
const orgAlerts = ref<OrgCompatibilityAlert[]>([])
const orgLoading = ref(false)
const orgLoadError = ref(false)
const panelId = useId()
const toggle = useTemplateRef<HTMLButtonElement>('toggle')
const panel = useTemplateRef<HTMLElement>('panel')
const stack = useTemplateRef<HTMLElement>('stack')
const compatibilityBanner = useTemplateRef<InstanceType<typeof CompatibilityBanner>>('compatibilityBanner')
const deploymentBanner = useTemplateRef<InstanceType<typeof DeploymentBanner>>('deploymentBanner')
const releaseBanner = useTemplateRef<InstanceType<typeof ReleaseBanner>>('releaseBanner')
let orgLoadSequence = 0

const isAppScope = computed(() => Boolean(props.appId))

function acronymFor(label: string): string {
  const trimmed = label.trim()
  if (!trimmed)
    return '?'
  const parts = trimmed.split(/\s+/)
  const first = parts[0]?.[0] ?? ''
  const second = parts.length > 1 ? (parts[1]?.[0] ?? '') : (parts[0]?.[1] ?? '')
  return (first + second).toUpperCase()
}

const displayAppName = computed(() => props.appName?.trim() || props.appId)
const displayAppSubtitle = computed(() => (props.appName?.trim() && props.appName.trim() !== props.appId ? props.appId : ''))
const appAcronym = computed(() => acronymFor(displayAppName.value))
const orgHeaderTitle = computed(() => props.organizationName?.trim() || t('notifications'))
const orgAcronym = computed(() => acronymFor(orgHeaderTitle.value))

const orgAppById = computed(() => {
  const map = new Map<string, OrgAlertApp>()
  for (const app of props.organizationApps)
    map.set(app.app_id, app)
  return map
})

const orgAppIdsKey = computed(() => props.organizationApps.map(app => app.app_id).sort().join(','))

const visibleOrgAlerts = computed(() => orgAlerts.value.filter(alert => !dismissedAlerts.isCompatDismissed(alert.appId, alert.occurrenceIds)))

const orgAlertsWithMeta = computed(() => visibleOrgAlerts.value.map((alert) => {
  const app = orgAppById.value.get(alert.appId)
  const name = app?.name?.trim() || alert.appId
  return {
    ...alert,
    appName: name,
    appSubtitle: app?.name?.trim() && app.name.trim() !== alert.appId ? alert.appId : '',
    appIconUrl: app?.icon_url ?? null,
    appAcronym: acronymFor(name),
  }
}))

const alertCount = computed(() => (isAppScope.value ? appAlertCount.value : visibleOrgAlerts.value.length))

const toggleAriaLabel = computed(() => {
  const contextLabel = isAppScope.value ? displayAppName.value : orgHeaderTitle.value
  const countSuffix = alertCount.value > 0 ? ` (${alertCount.value})` : ''
  return contextLabel && contextLabel !== t('notifications')
    ? `${t('notifications')}${countSuffix} — ${contextLabel}`
    : `${t('notifications')}${countSuffix}`
})

async function loadOrgAlerts(options?: { force?: boolean }) {
  const seq = ++orgLoadSequence
  const authGeneration = main.authGeneration
  if (isAppScope.value) {
    orgAlerts.value = []
    orgLoading.value = false
    orgLoadError.value = false
    return
  }
  const appIds = props.organizationApps.map(app => app.app_id)
  if (appIds.length === 0) {
    orgAlerts.value = []
    orgLoading.value = false
    orgLoadError.value = false
    return
  }
  orgLoading.value = true
  orgLoadError.value = false
  try {
    const nextAlerts = await loadOrgProblemOccurrences(capgo, appIds, {
      authGeneration,
      force: options?.force ?? false,
    })
    if (seq === orgLoadSequence && authGeneration === main.authGeneration && !isAppScope.value) {
      orgAlerts.value = nextAlerts
      orgLoadError.value = false
    }
  }
  catch (error) {
    console.error('[AlertsMenu] Error loading organization alerts:', error)
    if (seq === orgLoadSequence && authGeneration === main.authGeneration && !isAppScope.value)
      orgLoadError.value = true
  }
  finally {
    if (seq === orgLoadSequence && authGeneration === main.authGeneration)
      orgLoading.value = false
  }
}

function refreshOrgAlerts() {
  void loadOrgAlerts({ force: true })
}

// Hides what is shown now; each alert comes back when something newer happens.
function clearAll() {
  if (isAppScope.value) {
    dismissedAlerts.batchDismiss(() => {
      compatibilityBanner.value?.dismiss()
      deploymentBanner.value?.dismiss()
      releaseBanner.value?.dismiss()
    })
  }
  else {
    dismissedAlerts.dismissCompatBatch(visibleOrgAlerts.value)
  }
}

function refreshBanners(options?: { force?: boolean }) {
  if (isAppScope.value) {
    void compatibilityBanner.value?.refresh()
    void deploymentBanner.value?.refresh()
  }
  else {
    void loadOrgAlerts(options)
  }
}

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
    refreshBanners({ force: true })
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

function countAppAlerts() {
  if (!isAppScope.value) {
    appAlertCount.value = 0
    return
  }
  // Hidden banners render as comment nodes, so element children are the
  // banners that currently have something to say.
  appAlertCount.value = stack.value?.children.length ?? 0
}

watch(() => route.fullPath, () => {
  close(false)
})

watch(() => [route.path, props.appId] as const, ([nextPath, nextAppId], [prevPath, prevAppId]) => {
  // Only refresh app banners on same-app route transitions (e.g. upload -> overview);
  // appId changes already trigger each banner's own appId watcher, and org-wide
  // alerts refresh via the [isAppScope, orgAppIdsKey] watcher and on menu open.
  if (nextAppId && nextAppId === prevAppId && nextPath !== prevPath)
    refreshBanners()
})

watch([isAppScope, orgAppIdsKey, () => main.authGeneration], async () => {
  orgLoadSequence++
  orgAlerts.value = []
  orgLoading.value = false
  orgLoadError.value = false
  if (isAppScope.value) {
    await nextTick()
    countAppAlerts()
  }
  else {
    appAlertCount.value = 0
    void loadOrgAlerts()
  }
}, { immediate: true })

watch(() => props.appId, async (nextAppId, prevAppId) => {
  if (nextAppId && prevAppId && nextAppId !== prevAppId) {
    appAlertCount.value = 0
    await nextTick()
    countAppAlerts()
  }
})

useMutationObserver(stack, countAppAlerts, { childList: true })
onMounted(countAppAlerts)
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
      ref="toggle"
      type="button"
      class="relative focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
      :class="props.variant === 'inline'
        ? 'inline-flex items-center gap-2 px-3 text-sm font-medium transition-colors bg-white border rounded-lg h-11 border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
        : 'd-btn d-btn-ghost d-btn-square d-btn-sm text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white lg:text-slate-300 lg:hover:bg-slate-700/70 lg:hover:text-white'"
      :aria-expanded="open"
      :aria-controls="panelId"
      :aria-label="toggleAriaLabel"
      :title="toggleAriaLabel"
      data-testid="alerts-menu-toggle"
      @click="toggleOpen"
    >
      <IconBell :class="props.variant === 'inline' ? 'w-4 h-4' : 'size-4.5'" aria-hidden="true" />
      <span class="sr-only">{{ t('notifications') }}</span>
      <span
        v-if="alertCount > 0"
        class="d-badge d-badge-xs pointer-events-none min-w-4 border-0 bg-azure-500 px-1 text-[10px] font-semibold tabular-nums text-white"
        :class="props.variant === 'inline' ? '' : 'absolute -top-0.5 -right-0.5'"
        data-testid="alerts-menu-badge"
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
        <!-- Scope header: current app when inside an app, or current organization on global pages -->
        <div class="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-3 py-2 dark:border-slate-700">
          <div v-if="isAppScope" class="flex min-w-0 items-center gap-2">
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
          <div v-else class="flex min-w-0 items-center gap-2">
            <span
              class="flex size-5 shrink-0 items-center justify-center rounded-md bg-slate-200 text-[10px] font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200"
              aria-hidden="true"
            >
              {{ orgAcronym }}
            </span>
            <span class="truncate text-xs font-semibold text-slate-900 dark:text-white">
              {{ orgHeaderTitle }}
            </span>
          </div>
          <div v-if="alertCount > 0" class="flex shrink-0 items-center gap-2">
            <span
              class="d-badge d-badge-xs border-0 bg-azure-500/15 text-[10px] font-semibold tabular-nums text-azure-700 dark:bg-azure-500/20 dark:text-azure-200"
            >
              {{ alertCount }}
            </span>
            <button
              type="button"
              class="d-btn d-btn-ghost d-btn-xs text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
              data-testid="alerts-menu-clear-all"
              @click="clearAll"
            >
              {{ t('clear-all-notifications') }}
            </button>
          </div>
        </div>

        <!-- App-scoped banners stay mounted while in an app so each banner refreshes its own count -->
        <div
          v-show="isAppScope && appAlertCount > 0"
          ref="stack"
          class="flex flex-1 flex-col gap-2 overflow-y-auto p-2 [&>*]:mb-0!"
        >
          <template v-if="isAppScope">
            <CompatibilityBanner :key="`compat:${props.appId}`" ref="compatibilityBanner" :app-id="props.appId" @navigate="close(false)" />
            <DeploymentBanner :key="`deploy:${props.appId}`" ref="deploymentBanner" :app-id="props.appId" @open-dialog="close(true)" @deployed="emit('deployed')" />
            <ReleaseBanner :key="`release:${props.appId}`" ref="releaseBanner" :app-id="props.appId" :release="props.release" :adoption-percent="props.adoptionPercent" :rollout="props.rollout" />
          </template>
        </div>

        <!-- Org-wide alerts across apps when outside a single app -->
        <div
          v-if="!isAppScope && orgAlertsWithMeta.length > 0"
          class="flex flex-1 flex-col gap-2 overflow-y-auto p-2 [&>*]:mb-0!"
          data-testid="alerts-menu-org-list"
        >
          <CompatibilityBanner
            v-for="item in orgAlertsWithMeta"
            :key="item.appId"
            :app-id="item.appId"
            :preloaded-count="item.count"
            :preloaded-occurrence-ids="item.occurrenceIds"
            :app-name="item.appName"
            :app-icon-url="item.appIconUrl"
            :app-acronym="item.appAcronym"
            @navigate="close(false)"
          />
        </div>

        <!-- Lookup error state with retry (preserves any previously loaded org alerts above) -->
        <div
          v-if="!isAppScope && orgLoadError"
          class="flex items-center justify-between gap-3 px-4 py-3 text-sm text-amber-800 dark:text-amber-200"
          data-testid="alerts-menu-error"
          role="alert"
        >
          <span>{{ t('error-loading-data') }}</span>
          <button
            type="button"
            class="d-btn d-btn-xs d-btn-outline shrink-0"
            data-testid="alerts-menu-retry"
            @click="refreshOrgAlerts"
          >
            {{ t('retry') }}
          </button>
        </div>

        <!-- Loading state while org-wide lookup or retry is pending -->
        <div
          v-else-if="!isAppScope && orgLoading"
          class="flex items-center justify-center gap-2 px-4 text-center text-sm text-slate-500 dark:text-slate-400"
          :class="orgAlertsWithMeta.length > 0 ? 'border-t border-slate-100 py-2.5 dark:border-slate-700/70' : 'py-6'"
          data-testid="alerts-menu-loading"
        >
          <Spinner size="size-4" />
          <span>{{ t('loading') }}</span>
        </div>

        <!-- Empty state when there are no active notifications -->
        <EmptyState
          v-else-if="alertCount === 0"
          compact
          :icon="IconBell"
          :title="t('no-notifications')"
          data-testid="alerts-menu-empty"
        />
      </div>
    </Teleport>
  </div>
</template>
