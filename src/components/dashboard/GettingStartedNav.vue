<script setup lang="ts">
import type { OrganizationApp } from '~/stores/organization'
import { computed, onMounted, onUnmounted, reactive, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import GettingStartedDismissButton from '~/components/dashboard/GettingStartedDismissButton.vue'
import { setCiCdReminderDismissed } from '~/services/cicdReminder'
import { useConsole } from '~/services/console'
import { getCachedImageSrc } from '~/services/imageCache'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'
import {
  parseAppOnboardingLedger,
  shouldShowGettingStartedNav,
  withGettingStartedDismissed,
  withoutGettingStartedDismissed,
} from '~/utils/appOnboardingProgress'
import { resolveCiGuideContext, shouldShowCiCdNav } from '~/utils/cicdSetupState'
import { isStoreReleaseValidated } from '~/utils/gettingStartedDismiss'
import { getAppGettingStartedPath } from '~/utils/onboardingRedirect'

const props = withDefaults(defineProps<{
  compact?: boolean
}>(), {
  compact: false,
})
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const capgo = useConsole()
const main = useMainStore()
const organizationStore = useOrganizationStore()

const userId = computed(() => main.user?.id ?? main.auth?.id ?? '')

// Keep the sidebar short in large organizations: the most recently active apps first.
const MAX_CICD_ENTRIES = 3

function lastActivity(app: OrganizationApp) {
  const features = parseAppOnboardingLedger(app.onboarding).features ?? {}
  return [features.ota?.last_used_at, features.builder?.last_used_at, features.ota?.succeeded_at, features.builder?.succeeded_at]
    .filter((value): value is string => !!value)
    .sort((a, b) => a.localeCompare(b))
    .at(-1) ?? ''
}

const appEntries = computed(() => {
  const orgId = organizationStore.currentOrganization?.gid
  if (!orgId || !userId.value)
    return { gettingStarted: [] as OrganizationApp[], cicd: [] as OrganizationApp[] }

  const gettingStarted: OrganizationApp[] = []
  const cicd: OrganizationApp[] = []
  for (const app of organizationStore.getAppsByOrgId(orgId)) {
    const showGettingStarted = shouldShowGettingStartedNav(app.onboarding, {
      storeReleaseValidated: isStoreReleaseValidated(userId.value, app.app_id),
    })
    if (showGettingStarted)
      gettingStarted.push(app)
    // After Getting started, the next nudge is automating releases from CI.
    else if (shouldShowCiCdNav(app.onboarding, showGettingStarted))
      cicd.push(app)
  }
  if (cicd.length < 2)
    return { gettingStarted, cicd }

  // Parse each eligible app's ledger once for ranking, instead of on every comparison.
  const recent = cicd
    .map(app => ({ app, activity: lastActivity(app) }))
    .sort((a, b) => b.activity.localeCompare(a.activity))
    .slice(0, MAX_CICD_ENTRIES)
    .map(entry => entry.app)
  return { gettingStarted, cicd: recent }
})
const apps = computed(() => appEntries.value.gettingStarted)
const cicdApps = computed(() => appEntries.value.cicd)
const dismissingCiCd = reactive(new Set<string>())

async function dismissCiCd(app: OrganizationApp) {
  const appId = app.app_id
  if (dismissingCiCd.has(appId))
    return
  const startedOnGuide = isCiCdActive(appId)
  const startingRoute = route.fullPath
  dismissingCiCd.add(appId)
  try {
    const onboarding = await setCiCdReminderDismissed(appId, true)
    organizationStore.updateAppOnboarding(appId, onboarding)
    toast.success(t('cicd-reminder-hidden'))
    if (startedOnGuide && route.fullPath === startingRoute)
      await router.push(`/app/${encodeURIComponent(appId)}`)
  }
  catch (error) {
    console.error('Cannot dismiss CI/CD reminder', error)
    toast.error(t('cicd-reminder-dismiss-error'))
  }
  finally {
    dismissingCiCd.delete(appId)
  }
}

function appLabel(app: OrganizationApp) {
  return app.name || app.app_id
}

function acronym(name: string) {
  const trimmed = name.trim()
  if (!trimmed)
    return '?'
  const parts = trimmed.split(/\s+/)
  const first = parts[0]?.[0] ?? ''
  const second = parts.length > 1 ? (parts[1]?.[0] ?? '') : (parts[0]?.[1] ?? '')
  return (first + second).toUpperCase()
}

function isActive(appId: string) {
  return route.path === getAppGettingStartedPath(appId)
}

function cicdPath(appId: string) {
  return `/app/${encodeURIComponent(appId)}/ci-cd`
}

function cicdLocation(app: OrganizationApp) {
  const context = resolveCiGuideContext({ onboarding: app.onboarding })
  return {
    path: cicdPath(app.app_id),
    query: { product: context.product, ...(context.platform ? { platform: context.platform } : {}) },
  }
}

function isCiCdActive(appId: string) {
  return route.path === cicdPath(appId)
}

async function persistDismiss(app: OrganizationApp) {
  const { data, error } = await capgo.rpc('dismiss_getting_started', {
    p_app_id: app.app_id,
  })
  const current = organizationStore.getAppByAppId(app.app_id)?.onboarding ?? app.onboarding ?? {}
  if (error) {
    console.error('Failed to dismiss getting started', error)
    organizationStore.updateAppOnboarding(app.app_id, withoutGettingStartedDismissed(current))
    organizationStore.updateAppNeedOnboarding(app.app_id, app.need_onboarding)
    return
  }
  organizationStore.updateAppOnboarding(
    app.app_id,
    withGettingStartedDismissed(current, parseAppOnboardingLedger(data).getting_started_dismissed_at ?? undefined),
  )
  const { data: row, error: needError } = await capgo
    .from('apps')
    .select('need_onboarding')
    .eq('app_id', app.app_id)
    .maybeSingle()
  if (needError || !row)
    return
  organizationStore.updateAppNeedOnboarding(app.app_id, row.need_onboarding)
}

function dismiss(app: OrganizationApp, event: Event) {
  event.preventDefault()
  event.stopPropagation()
  organizationStore.updateAppOnboarding(app.app_id, withGettingStartedDismissed(app.onboarding))
  organizationStore.updateAppNeedOnboarding(app.app_id, false)
  void persistDismiss(app)
  if (isActive(app.app_id))
    void router.push(`/app/${encodeURIComponent(app.app_id)}`)
}

// The store's catalog already carries onboarding state when it was just loaded
// (app start): only refresh when it is older than this.
const ONBOARDING_REFRESH_MAX_AGE_MS = 60_000
watch(() => organizationStore.currentOrganization?.gid, async (orgId) => {
  if (!orgId)
    return
  await organizationStore.awaitInitialLoad()
  if (organizationStore.getFreshOrgApps(orgId, ONBOARDING_REFRESH_MAX_AGE_MS))
    return
  void organizationStore.refreshAppsOnboarding(orgId)
}, { immediate: true })

let refreshTimer: ReturnType<typeof setInterval> | undefined
let refreshing = false
async function refreshCiCdState() {
  const orgId = organizationStore.currentOrganization?.gid
  // Poll only the displayed entries. When one completes, the next eligible app
  // takes its place and is included on the following refresh.
  if (!orgId || refreshing || !cicdApps.value.length || document.visibilityState !== 'visible')
    return
  refreshing = true
  try {
    await organizationStore.refreshAppsOnboarding(orgId, { appIds: cicdApps.value.map(app => app.app_id) })
  }
  finally {
    refreshing = false
  }
}
onMounted(() => {
  refreshTimer = setInterval(() => void refreshCiCdState(), 30000)
})
onUnmounted(() => {
  if (refreshTimer)
    clearInterval(refreshTimer)
})
</script>

<template>
  <div v-if="apps.length || cicdApps.length" data-test="getting-started-nav" class="border-t border-slate-700/80 py-2">
    <ul class="max-h-44 space-y-1 overflow-y-auto">
      <li v-for="app in apps" :key="app.app_id">
        <div
          class="flex items-center rounded-lg transition-colors duration-150"
          :class="isActive(app.app_id) ? 'bg-azure-500/20' : 'bg-azure-500/10 hover:bg-azure-500/20'"
        >
          <router-link
            class="d-btn d-btn-ghost flex min-h-11 h-auto min-w-0 flex-1 items-center justify-start border-none bg-transparent p-0 shadow-none hover:bg-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-azure-500"
            :to="{ path: getAppGettingStartedPath(app.app_id), query: { showChecklist: '1' } }"
            :aria-current="isActive(app.app_id) ? 'page' : undefined"
            :aria-label="`${t('getting-started')} — ${appLabel(app)}`"
            :title="`${t('getting-started')} — ${appLabel(app)}`"
            data-test="getting-started-nav-link"
          >
            <span class="flex w-12 h-11 shrink-0 items-center justify-center">
              <img
                v-if="app.icon_url"
                :src="getCachedImageSrc(app.icon_url)"
                :alt="`${appLabel(app)} icon`"
                class="size-6 shrink-0 rounded-sm object-cover d-mask d-mask-squircle"
                width="24"
                height="24"
              >
              <span
                v-else-if="app.icon_url_loading"
                class="flex size-6 shrink-0 items-center justify-center rounded-sm bg-slate-700 d-mask d-mask-squircle"
              >
                <Spinner inline class="size-3 text-azure-400" aria-hidden="true" />
                <span class="sr-only">{{ t('loading') }}</span>
              </span>
              <span
                v-else
                class="flex size-6 shrink-0 items-center justify-center rounded-sm bg-slate-700 text-[10px] font-semibold text-slate-200 d-mask d-mask-squircle"
                aria-hidden="true"
              >
                {{ acronym(appLabel(app)) }}
              </span>
            </span>
            <span class="min-w-0 truncate pr-2 text-sm font-medium text-azure-100 whitespace-nowrap">
              {{ t('getting-started') }}
            </span>
          </router-link>
          <GettingStartedDismissButton
            v-if="!props.compact"
            :label="`${t('getting-started-dismiss')} — ${appLabel(app)}`"
            test-id="getting-started-nav-dismiss"
            @click="dismiss(app, $event)"
          />
        </div>
      </li>
      <li v-for="app in cicdApps" :key="`cicd-${app.app_id}`">
        <div
          class="flex items-center rounded-lg transition-colors duration-150"
          :class="isCiCdActive(app.app_id) ? 'bg-azure-500/20' : 'bg-azure-500/10 hover:bg-azure-500/20'"
        >
          <router-link
            class="d-btn d-btn-ghost flex min-h-11 h-auto min-w-0 flex-1 items-center justify-start border-none bg-transparent p-0 shadow-none hover:bg-transparent focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-azure-500"
            :to="cicdLocation(app)"
            :aria-current="isCiCdActive(app.app_id) ? 'page' : undefined"
            :aria-label="`${t('setup-checklist-cicd-start')} — ${appLabel(app)}`"
            :title="`${t('setup-checklist-cicd-start')} — ${appLabel(app)}`"
            data-test="cicd-nav-link"
          >
            <span class="flex w-12 h-11 shrink-0 items-center justify-center">
              <img
                v-if="app.icon_url"
                :src="getCachedImageSrc(app.icon_url)"
                :alt="`${appLabel(app)} icon`"
                class="size-6 shrink-0 rounded-sm object-cover d-mask d-mask-squircle"
                width="24"
                height="24"
              >
              <span
                v-else
                class="flex size-6 shrink-0 items-center justify-center rounded-sm bg-slate-700 text-[10px] font-semibold text-slate-200 d-mask d-mask-squircle"
                aria-hidden="true"
              >
                {{ acronym(appLabel(app)) }}
              </span>
            </span>
            <span class="min-w-0 truncate pr-2 text-sm font-medium text-azure-100 whitespace-nowrap">
              {{ t('setup-checklist-cicd-start') }}
            </span>
          </router-link>
          <GettingStartedDismissButton
            v-if="!props.compact"
            :label="`${t('cicd-reminder-dismiss')} — ${appLabel(app)}`"
            :disabled="dismissingCiCd.has(app.app_id)"
            test-id="cicd-nav-dismiss"
            @click="dismissCiCd(app)"
          />
        </div>
      </li>
    </ul>
  </div>
</template>
