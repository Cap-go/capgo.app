<script setup lang="ts">
import type { Database } from '~/types/database.types'
import { useQuery } from '@pinia/colada'
import { storeToRefs } from 'pinia'
import { computed, ref, watch, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { useConsole } from '~/services/console'
import { checkPermissions } from '~/services/permissions'
import { createSignedImageUrl, resolveImagePath } from '~/services/storage'
import { useDisplayStore } from '~/stores/display'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

const route = useRoute('/apps')
const router = useRouter()
const organizationStore = useOrganizationStore()
const main = useMainStore()
const capgo = useConsole()
const { t } = useI18n()
const displayStore = useDisplayStore()
type AppRow = Omit<Database['public']['Tables']['apps']['Row'], 'onboarding' | 'device_data_collection' | 'transfer_history'> & {
  onboarding?: unknown
  device_data_collection?: unknown
  transfer_history?: unknown
}
type AppIconSource = AppRow | Database['public']['Functions']['get_org_apps_with_last_upload']['Returns'][number]
type AppRowWithIconState = AppRow & { icon_url_loading?: boolean, last_upload_at?: string | null }
const apps = ref<AppRowWithIconState[]>([])
const currentPage = ref(1)
const pageSize = 10
const totalApps = ref(0)
const searchQuery = ref('')
const { currentOrganization } = storeToRefs(organizationStore)
const canCreateApp = ref(false)
let appIconLoadRun = 0

// Check if user lacks security compliance (2FA or password) - don't load data in this case
const lacksSecurityAccess = computed(() => {
  const org = organizationStore.currentOrganization
  const lacks2FA = org?.enforcing_2fa === true && org?.['2fa_has_access'] === false
  const lacksPassword = org?.password_policy_config?.enabled && org?.password_has_access === false
  return lacks2FA || lacksPassword
})

function normalizeAppRow(app: AppIconSource): AppRow {
  return {
    ...app,
    serving_regions: 'serving_regions' in app ? app.serving_regions : ['EU', 'NA', 'SA', 'OC', 'AS_INDIA', 'AS_JAPAN', 'HK', 'AF', 'ME'],
    serving_region_mode: 'serving_region_mode' in app ? app.serving_region_mode : 'route',
    bundle_incompatible_alert: 'bundle_incompatible_alert' in app && typeof app.bundle_incompatible_alert === 'string'
      ? app.bundle_incompatible_alert
      : 'default',
    created_from_onboarding: 'created_from_onboarding' in app ? app.created_from_onboarding : false,
    onboarding: 'onboarding' in app ? app.onboarding : {},
    // get_org_apps_with_last_upload does not return it; missing keys mean "collect".
    device_data_collection: 'device_data_collection' in app ? app.device_data_collection : {},
    onboarding_completed_at: 'onboarding_completed_at' in app ? app.onboarding_completed_at : null,
    rollout_channel_count: 'rollout_channel_count' in app ? app.rollout_channel_count : 0,
    rollout_paused_version_names: 'rollout_paused_version_names' in app ? app.rollout_paused_version_names : [],
  }
}

function appWithImmediateIcon(app: AppIconSource) {
  const appRow = normalizeAppRow(app)
  const { normalized, shouldSign } = resolveImagePath(appRow.icon_url)
  return {
    ...appRow,
    icon_url: shouldSign ? '' : normalized,
    icon_url_loading: shouldSign,
  }
}

function updateAppIconState(appId: string, patch: Partial<AppRowWithIconState>, runId: number) {
  if (appIconLoadRun !== runId)
    return

  for (const app of apps.value) {
    if (app.app_id === appId) {
      Object.assign(app, patch)
      return
    }
  }
}

async function loadAppIcon(app: AppIconSource, runId: number) {
  const appRow = normalizeAppRow(app)
  const { shouldSign } = resolveImagePath(appRow.icon_url)
  if (!shouldSign)
    return

  try {
    const signedIcon = await createSignedImageUrl(appRow.icon_url)
    updateAppIconState(appRow.app_id, {
      icon_url: signedIcon || '',
      icon_url_loading: false,
    }, runId)
  }
  catch (error) {
    console.warn('Cannot load signed app icon', { appId: appRow.app_id, error })
    updateAppIconState(appRow.app_id, { icon_url_loading: false }, runId)
  }
}

function loadAppIcons(sourceApps: AppIconSource[], runId: number) {
  for (const app of sourceApps) {
    loadAppIcon(app, runId).catch((error) => {
      console.warn('Cannot load signed app icon', { appId: app.app_id, error })
      updateAppIconState(app.app_id, { icon_url_loading: false }, runId)
    })
  }
}

interface AppsPage {
  rows: AppIconSource[]
  total: number
  canCreateApp: boolean
}

async function fetchAppsPage(orgId: string, page: number, search: string): Promise<AppsPage> {
  // Fetch the page via an RPC that derives each app's real last-upload time
  // (created_at of the bundle matching apps.last_version) and performs search,
  // ordering, pagination and the total count in SQL. This keeps the page order
  // consistent with the displayed "Last upload" sort, which apps.updated_at
  // (bumped by unrelated edits and background/cron jobs) cannot guarantee.
  // The permission check runs alongside it: they are independent round trips.
  const [canCreate, { data, error }] = await Promise.all([
    checkPermissions('org.create_app', { orgId }),
    capgo.rpc('get_org_apps_with_last_upload', {
      p_org_id: orgId,
      p_search: search || undefined,
      p_sort_by: 'last_upload_at',
      p_sort_desc: true,
      p_limit: pageSize,
      p_offset: (page - 1) * pageSize,
    }),
  ])

  if (error) {
    console.error('Cannot fetch apps', error)
    throw error
  }

  const rows = data ?? []
  return { rows, total: rows[0]?.total_count ?? 0, canCreateApp: canCreate }
}

// Cached per user, organization, page and search: coming back to the list shows the last
// result immediately and refreshes it in the background once it is older than staleTime.
const appsQuery = useQuery({
  key: () => ['apps-page', main.auth?.id ?? '', currentOrganization.value?.gid ?? '', currentPage.value, searchQuery.value.trim()],
  query: () => fetchAppsPage(currentOrganization.value!.gid, currentPage.value, searchQuery.value.trim()),
  // Don't fetch apps if user lacks security access - data would be rejected anyway
  enabled: () => route.path === '/apps' && !!currentOrganization.value?.gid && !lacksSecurityAccess.value,
  // Show the cached list at once, but always refresh it when the page opens: apps can be
  // renamed, deleted or transferred elsewhere (other pages, the CLI) without touching this cache.
  refetchOnMount: 'always',
  // Keep the current rows on screen while the next page or search of the same organization loads.
  placeholderData: (previous, previousEntry) => previousEntry?.key[2] === currentOrganization.value?.gid ? previous : undefined,
})

// Skeleton rows before the first result; later loads keep the current rows and show the table's own loading state.
const isLoading = computed(() => !lacksSecurityAccess.value && !!currentOrganization.value?.gid && appsQuery.data.value === undefined && appsQuery.error.value === null)
const isTableLoading = computed(() => appsQuery.isLoading.value)
// A failed request is not an empty organization: keep the table (with its Reload) instead of the welcome card.
// The total comes from the returned rows, so an empty later page says nothing about the organization:
// only page 1 can show the welcome card, and an emptied later page goes back to page 1 (watcher below).
const showEmptyState = computed(() => !isLoading.value && !appsQuery.error.value && totalApps.value === 0 && !searchQuery.value && currentPage.value === 1)

watch(() => appsQuery.data.value, (page) => {
  const currentRun = ++appIconLoadRun
  totalApps.value = page?.total ?? 0
  canCreateApp.value = page?.canCreateApp ?? false
  // appWithImmediateIcon spreads the whole RPC row, so last_upload_at is carried
  // through as-is. Avoid re-building the object inline (e.g. { ...appWithImmediateIcon(app),
  // last_upload_at } ) here: spreading into the AppRowWithIconState intersection makes
  // TypeScript hit TS2589 (excessively deep type instantiation).
  apps.value = (page?.rows ?? []).map(appWithImmediateIcon)
  if (page?.rows.length)
    loadAppIcons(page.rows, currentRun)
}, { immediate: true })

watch(() => appsQuery.error.value, (error) => {
  if (!error)
    return
  apps.value = []
  totalApps.value = 0
})

watch(() => appsQuery.data.value, (page) => {
  if (page && page.rows.length === 0 && currentPage.value > 1)
    currentPage.value = 1
})

function reloadApps() {
  void appsQuery.refetch()
}

watch(() => currentOrganization.value?.gid, (gid, previousGid) => {
  if (gid === previousGid)
    return
  currentPage.value = 1
  searchQuery.value = ''
})

watchEffect(() => {
  if (route.path === '/apps')
    displayStore.NavTitle = ''
})

displayStore.NavTitle = t('apps')
displayStore.defaultBack = '/apps'
</script>

<template>
  <div>
    <!-- Show FailedCard when user lacks security access -->
    <div v-if="lacksSecurityAccess" class="w-full h-full px-0 pt-0 mx-auto mb-8 overflow-y-auto sm:px-6 md:pt-8 lg:px-8 max-w-9xl max-h-fit">
      <FailedCard />
    </div>
    <div v-else>
      <div class="relative h-full pb-4 overflow-hidden">
        <div class="w-full h-full px-0 pt-2 mx-auto mb-8 overflow-y-auto sm:px-6 lg:px-8 max-w-9xl max-h-fit">
          <SectionIntro v-if="!isLoading && (totalApps > 0 || searchQuery)" section="apps" />
          <!-- No apps yet: this card is the page. One heading, one sentence, one action. -->
          <div
            v-if="showEmptyState"
            class="px-4 py-8 bg-white border md:px-8 md:rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10"
            data-test="apps-empty-state"
          >
            <h2 class="text-2xl font-semibold text-slate-900 dark:text-white">
              {{ t('apps-empty-title') }}
            </h2>
            <p class="max-w-2xl mt-2 text-slate-600 dark:text-slate-300">
              {{ t('apps-empty-description') }}
            </p>
            <div class="flex flex-col gap-4 mt-6 sm:flex-row sm:items-center">
              <a
                v-if="canCreateApp"
                :href="resolveRouterHref(router, '/app/new')"
                class="d-btn d-btn-primary"
                @click="handleNavigationClick($event, () => router.push('/app/new'))"
              >
                {{ t('start-onboarding') }}
              </a>
              <button
                v-else
                type="button"
                aria-describedby="cannot-add-app-no-permission"
                aria-disabled="true"
                :title="t('cannot-add-app-no-permission')"
                class="d-btn d-btn-primary aria-disabled:cursor-not-allowed aria-disabled:border-slate-200 aria-disabled:bg-slate-200 aria-disabled:text-slate-500 dark:aria-disabled:border-transparent dark:aria-disabled:bg-white/10 dark:aria-disabled:text-slate-400"
              >
                {{ t('start-onboarding') }}
              </button>
              <button type="button" class="d-btn d-btn-ghost" data-test="apps-empty-reload" @click="reloadApps()">
                {{ t('reload') }}
              </button>
              <span v-if="!canCreateApp" id="cannot-add-app-no-permission" class="sr-only">{{ t('cannot-add-app-no-permission') }}</span>
            </div>
          </div>
          <!-- App table: skeleton rows on first load instead of a full-page spinner; always visible even when payment failed -->
          <div v-else class="flex flex-col overflow-hidden overflow-y-auto bg-white border shadow-sm md:rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
            <!-- Keyed by org: switching orgs clears the search, and a fresh table starts with that cleared search box. -->
            <AppTable
              :key="currentOrganization?.gid ?? ''"
              :current-page="currentPage"
              :search="searchQuery"
              :apps="apps"
              :total="totalApps"
              :offset="pageSize"
              :delete-button="!organizationStore.currentOrganizationFailed"
              :server-side-pagination="true"
              :is-loading="isLoading || isTableLoading"
              :add-disabled="!canCreateApp"
              :add-tooltip="t('cannot-add-app-no-permission')"
              @add-app="router.push('/app/new')"
              @update:current-page="(page) => { currentPage = page }"
              @update:search="(query) => { searchQuery = query; currentPage = 1 }"
              @reload="reloadApps()"
              @reset="reloadApps()"
            />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
