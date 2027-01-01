import type { ComputedRef, Ref, ShallowRef } from 'vue'
import type { AuthChangeEvent } from '~/services/consoleClient'
import type { Database } from '~/types/database.types'
import { defineStore } from 'pinia'
import { computed, nextTick, ref, shallowReactive, shallowRef, watch } from 'vue'
import { getAllDashboard, stripeEnabled, useConsole } from '~/services/console'
import { readAllConsoleRows } from '~/services/consoleRows'
import { addUtcDays, normalizeToUtcStartOfDay } from '~/services/date'
import { invalidatePermissionCache } from '~/services/permissions'
import { clearSimulatorSessions } from '~/services/simulatorSessions'
import * as storageService from '~/services/storage'
import { createSignedImageUrl, getImmediateImageUrl, resolveImagePath } from '~/services/storage'
import { clearWebsitePaidUserCookie, syncWebsitePaidUserCookieFromOrganizations } from '~/services/websiteAuthCookie'
import { dashboardPlanFit, planFitBillingKey } from '~/utils/organizationBilling'
import { createResettableDeferred } from '../utils/promise'
import { useDashboardAppsStore } from './dashboardApps'
import { useDisplayStore } from './display'
import { useMainStore } from './main'

// Password policy configuration interface
export interface PasswordPolicyConfig {
  enabled: boolean
  min_length: number
  require_uppercase: boolean
  require_number: boolean
  require_special: boolean
}

// Extended organization type with password policy and 2FA fields (from get_orgs_v7)
// Note: Using get_orgs_v7 return type with explicit JSON parsing for password_policy_config
type RawOrganization = Database['public']['Functions']['get_orgs_v7']['Returns'][number]
export type Organization = Omit<RawOrganization, 'password_policy_config' | 'stats_refresh_requested_at' | 'stats_updated_at'> & {
  logo_storage_path?: string | null
  logo_is_loading?: boolean
  password_policy_config: PasswordPolicyConfig | null
  stats_refresh_requested_at: string | null
  stats_updated_at: string | null
}
export interface OrganizationApp {
  app_id: string
  name: string | null
  owner_org: string
  need_onboarding: boolean
  icon_url: string | null
  icon_storage_path?: string | null
  icon_url_loading?: boolean
  onboarding?: Database['public']['Tables']['apps']['Row']['onboarding']
}
export type OrganizationRole
  = 'owner'
    | 'org_member'
    | 'org_billing_admin'
    | 'org_admin'
    | 'org_super_admin'
type OrgMemberRow = Database['public']['Functions']['get_org_members']['Returns'][number]
export type ExtendedOrganizationMember = OrgMemberRow & { id: number | string }
export type ExtendedOrganizationMembers = ExtendedOrganizationMember[]
type SignedMemberImageCallback = (signedImages: Map<string, string>) => void
type OrgPermissionFloor = 'org_member' | 'org_billing_admin' | 'org_admin' | 'org_super_admin' | 'owner'
interface OrganizationFetchOptions {
  loadImages?: boolean
  /** Reads the auth guard already sent for this user; sent here when absent. */
  startedRequests?: {
    organizations?: ReturnType<typeof readOrganizations>
    platformAdmin?: Promise<boolean>
  }
}

const STORAGE_KEY = 'capgo_current_org_id'

/** Last 30 UTC days. The end is the next UTC midnight, to include all of today's UTC data. */
function dashboardRange() {
  const todayUtc = normalizeToUtcStartOfDay()
  return { start: addUtcDays(todayUtc, -29).toISOString(), end: addUtcDays(todayUtc, 1).toISOString() }
}

/** Usage of the organization selected last time, asked before the list confirms it. */
function startStoredDashboard() {
  const orgId = localStorage.getItem(STORAGE_KEY)
  if (!orgId)
    return undefined
  const { start, end } = dashboardRange()
  const promise = getAllDashboard(orgId, start, end, { early: true })
  // Often dropped unused (token refused, another organization selected): never report it.
  promise.catch(() => {})
  return { orgId, start, end, promise }
}

/** We have RLS that ensure that we only select rows where we are member or owner. */
async function listOrganizations() {
  // Using get_orgs_v7 which includes 2FA and password policy fields
  return await useConsole().rpc('get_orgs_v7')
}

/**
 * The organization list for the auth guard, sent before the session is confirmed, together
 * with the usage of the stored organization. The store uses that usage only if the list
 * makes it select the same organization; the guard drops both when the token is refused.
 */
export async function readOrganizations() {
  const list = listOrganizations()
  // Read from the stored token, without a request: no usage is asked before the second factor.
  const { data: assurance } = await useConsole().auth.mfa.getAuthenticatorAssuranceLevel()
  const startedDashboard = assurance && assurance.currentLevel === assurance.nextLevel ? startStoredDashboard() : undefined
  return { ...await list, startedDashboard }
}

interface AppOnboardingRefreshOptions {
  appIds: readonly string[]
}

// Mapping des rôles RBAC d'organisation vers leurs clés de traduction i18n
export const RBAC_ORG_ROLE_I18N_KEYS: Record<string, string> = {
  org_super_admin: 'role-org-super-admin',
  org_admin: 'role-org-admin',
  org_billing_admin: 'role-org-billing-admin',
  org_member: 'role-org-member',
  app_admin: 'role-app-admin',
  app_preview: 'role-app-preview',
  app_developer: 'role-app-developer',
  app_notifications: 'role-app-notifications',
  app_uploader: 'role-app-uploader',
  app_reader: 'role-app-reader',
  channel_admin: 'role-channel-admin',
  channel_developer: 'role-channel-developer',
  channel_preview: 'role-channel-preview',
  channel_uploader: 'role-channel-uploader',
  channel_reader: 'role-channel-reader',
}

/**
 * Obtient la clé i18n pour un rôle RBAC d'organisation
 * @param role Le nom technique du rôle
 * @returns La clé de traduction i18n, ou undefined si non mappé
 */
export function getRbacRoleI18nKey(role: string): string | undefined {
  return RBAC_ORG_ROLE_I18N_KEYS[role]
}

const ORG_ROLE_RANK: Record<string, number> = {
  org_member: 1,
  org_billing_admin: 2,
  org_admin: 3,
  org_super_admin: 4,
  owner: 4,
}

export function roleHasOrgRank(role: string | null | undefined, minRole: 'org_member' | 'org_billing_admin' | 'org_admin' | 'org_super_admin') {
  if (!role)
    return false
  return (ORG_ROLE_RANK[role] ?? 0) >= ORG_ROLE_RANK[minRole]
}

export function isAdminRole(role: string | null | undefined) {
  return roleHasOrgRank(role, 'org_admin')
}

export function isSuperAdminRole(role: string | null | undefined) {
  return roleHasOrgRank(role, 'org_super_admin')
}

function normalizeRbacRole(role: string, scope: 'org' | 'app') {
  if (role === 'owner')
    return scope === 'org' ? 'org_super_admin' : 'app_admin'
  if (scope === 'app' && (role === 'org_admin' || role === 'org_super_admin'))
    return 'app_admin'
  return role
}

function matchesRbacRole(role: string, requiredRole: string) {
  if (role === requiredRole)
    return true
  if (requiredRole.startsWith('org_'))
    return normalizeRbacRole(role, 'org') === requiredRole
  if (requiredRole.startsWith('app_'))
    return normalizeRbacRole(role, 'app') === requiredRole
  return role === requiredRole
}

export function isPendingOrganizationInvite(org: Pick<Organization, 'is_invite' | 'role'>) {
  if (org.is_invite !== null && org.is_invite !== undefined)
    return org.is_invite === true
  return org.role.startsWith('invite')
}

function isSelectableOrganization(org: Pick<Organization, 'is_invite' | 'role'>) {
  return !isPendingOrganizationInvite(org)
}

const capgo = useConsole()

export const useOrganizationStore = defineStore('organization', () => {
  const main = useMainStore()
  const _organizations: Ref<Map<string, Organization>> = ref(new Map())
  const _organizationsByAppId: Ref<Map<string, Organization>> = ref(new Map())
  const _appsByOrgId: ShallowRef<Map<string, OrganizationApp[]>> = shallowRef(new Map())
  const _appsByAppId: ShallowRef<Map<string, OrganizationApp>> = shallowRef(new Map())
  const initialLoad = createResettableDeferred<boolean>()
  const appsCatalogError = ref<string | null>(null)
  const appsCatalogLoading = ref(false)
  const appsCatalogVersion = ref(0)
  // When the app catalog (_appsByOrgId) was last loaded from the API; 0 = never.
  const _appsCatalogLoadedAt = ref(0)
  // Each organization's app_count (from the organization list) when the catalog
  // was loaded. A later list with another count means apps were added or removed.
  let appsCatalogOrgAppCounts = new Map<string, number>()
  // Apps indexed locally in this session so an in-flight catalog snapshot that predates
  // the POST cannot drop the newly created app while still applying all other catalog rows.
  const locallyUpsertedApps = new Map<string, { app: OrganizationApp, catalogLoadRun: number }>()
  const _initialized = ref(false)

  const organizations: ComputedRef<Organization[]> = computed(
    () => {
      return Array.from(
        _organizations.value,
        ([_key, value]) => value,
      )
    },
  )
  const hasOrganizations = computed(() => organizations.value.some(org => isSelectableOrganization(org)))

  // WARNING: currentOrganization does not guarantee correctness when used in an app-based URL
  // For example if you try to use this value when fetching app channels it COULD BE incorrect
  // When trying to fetch an organization in an app based component the following should be used
  //
  // const organization = ref(null as null | Organization)
  // watchEffect(async () => {
  //  await organizationStore.awaitInitialLoad()
  //  organization.value = organizationStore.getOrgByAppId(appId.value) ?? null
  // }
  //
  const currentOrganization = ref<Organization | undefined>(undefined)
  const currentOrganizationFailed = ref(false)
  const currentRole = ref<OrganizationRole | null>(null)
  const selectionVersion = ref(0)
  const lastSelectedOrgId = ref<string | null>(null)

  // Set only while the watcher below reacts to the organization selected by a first load.
  let startedDashboard: ReturnType<typeof startStoredDashboard>
  let organizationLogoLoadRun = 0
  let organizationAppIconLoadRun = 0
  // Catalog requests have their own generation: an icon load starting while a
  // catalog request is in flight must not discard its response.
  let organizationAppCatalogLoadRun = 0
  let organizationListFetchRun = 0
  let lastAppliedOrganizationListFetchRun = 0
  let organizationListAuthGeneration = -1
  let organizationInvalidationVersion = 0

  // The previous list stays visible during a refresh and can outlive an auth
  // change. Only the latest successful read can rule out single-org setup.
  function hasMultipleCurrentMemberships() {
    return !!main.auth && main.user?.id === main.auth.id
      && organizationListAuthGeneration === main.authGeneration
      && lastAppliedOrganizationListFetchRun === organizationListFetchRun
      && organizations.value.filter(isSelectableOrganization).length > 1
  }

  const getMemberImageKey = (member: { uid?: string | null, id?: number | string | null, email?: string | null }) => {
    return String(member.uid ?? member.id ?? member.email ?? '')
  }

  const loadSignedMemberImages = async (
    sources: Array<{ key: string, imageUrl?: string | null }>,
    onSignedImages: SignedMemberImageCallback,
  ) => {
    const signedImageEntries = await Promise.all(sources.map(async (source) => {
      if (!source.key || !source.imageUrl || getImmediateImageUrl(source.imageUrl))
        return null

      try {
        const signedImageUrl = await createSignedImageUrl(source.imageUrl)
        return signedImageUrl ? [source.key, signedImageUrl] as const : null
      }
      catch (error) {
        console.warn('Cannot load signed member image', { memberKey: source.key, error })
        return null
      }
    }))

    const signedImages = new Map<string, string>()
    for (const entry of signedImageEntries) {
      if (entry)
        signedImages.set(entry[0], entry[1])
    }

    if (signedImages.size > 0)
      onSignedImages(signedImages)
  }

  const signImagePathsBatch = async (
    paths: readonly (string | null | undefined)[],
    options: {
      forceRefresh?: boolean
      onPartial?: (results: string[]) => void
      onStatus?: (status: { hasTransientFailure: boolean, hasTokenTransientFailure: boolean, hasLegacyTransientFailure: boolean }) => void
    } = {},
  ): Promise<string[]> => {
    if (paths.length === 0) {
      options.onStatus?.({ hasTransientFailure: false, hasTokenTransientFailure: false, hasLegacyTransientFailure: false })
      return []
    }
    let batchSigner: typeof storageService.createSignedImageUrls | undefined
    try {
      batchSigner = storageService.createSignedImageUrls
    }
    catch {
      batchSigner = undefined
    }
    if (typeof batchSigner === 'function')
      return batchSigner(paths, options)
    // Fallback for test doubles that mock only createSignedImageUrl.
    const settled = await Promise.allSettled(
      paths.map(path => createSignedImageUrl(path, options)),
    )
    const values = settled.map(result => result.status === 'fulfilled' ? result.value : '')
    const failed = settled.some(result => result.status === 'rejected') || values.every(value => !value)
    options.onStatus?.({ hasTransientFailure: failed, hasTokenTransientFailure: failed, hasLegacyTransientFailure: failed })
    return values
  }

  const commitOrganizationLogoPatches = (patches: Map<string, Partial<Organization>>, run: number) => {
    if (run !== organizationLogoLoadRun || patches.size === 0)
      return

    let nextOrganizations: Map<string, Organization> | null = null
    let nextCurrentOrganization: Organization | null = null
    const currentOrgId = currentOrganization.value?.gid

    for (const [orgId, patch] of patches) {
      const organization = _organizations.value.get(orgId)
      if (!organization)
        continue

      const hasChanges = Object.entries(patch).some(([key, value]) => organization[key as keyof Organization] !== value)
      if (!hasChanges)
        continue

      const nextOrganization = {
        ...organization,
        ...patch,
      }
      if (!nextOrganizations)
        nextOrganizations = new Map(_organizations.value)
      nextOrganizations.set(orgId, nextOrganization)
      if (currentOrgId === orgId)
        nextCurrentOrganization = nextOrganization
    }

    if (!nextOrganizations)
      return

    _organizations.value = nextOrganizations
    if (nextCurrentOrganization && currentOrganization.value?.gid === nextCurrentOrganization.gid)
      currentOrganization.value = nextCurrentOrganization
  }

  const loadOrganizationLogos = async (sourceOrganizations: Organization[], run: number): Promise<void> => {
    if (sourceOrganizations.length === 0)
      return

    const patches = new Map<string, Partial<Organization>>()
    const toSign: Array<{ org: Organization, normalized: string }> = []

    for (const org of sourceOrganizations) {
      const logoSource = org.logo_storage_path ?? org.logo
      const { normalized, shouldSign } = resolveImagePath(logoSource)
      if (!normalized || !shouldSign) {
        if (org.logo_is_loading)
          patches.set(org.gid, { logo_is_loading: false })
        continue
      }
      toSign.push({ org, normalized })
    }

    if (toSign.length > 0) {
      const publishedIndices = new Set<number>()
      try {
        const signedLogos = await signImagePathsBatch(toSign.map(item => item.normalized), {
          onPartial: (partialLogos) => {
            const partialPatches = new Map<string, Partial<Organization>>(patches)
            for (let index = 0; index < toSign.length; index++) {
              const { org, normalized } = toSign[index]!
              const signedLogo = partialLogos[index]
              if (signedLogo) {
                publishedIndices.add(index)
                partialPatches.set(org.gid, {
                  logo: signedLogo,
                  logo_storage_path: normalized,
                  logo_is_loading: false,
                })
              }
            }
            commitOrganizationLogoPatches(partialPatches, run)
          },
        })
        for (let index = 0; index < toSign.length; index++) {
          if (publishedIndices.has(index))
            continue
          const { org, normalized } = toSign[index]!
          const signedLogo = signedLogos[index]
          patches.set(org.gid, {
            logo: signedLogo || org.logo,
            logo_storage_path: normalized,
            logo_is_loading: false,
          })
        }
      }
      catch (error) {
        console.warn('Cannot load signed organization logos', { error })
        for (let index = 0; index < toSign.length; index++) {
          if (publishedIndices.has(index))
            continue
          patches.set(toSign[index]!.org.gid, { logo_is_loading: false })
        }
      }
    }

    commitOrganizationLogoPatches(patches, run)
  }

  const appWithImmediateIcon = (app: {
    app_id: string
    name: string | null
    owner_org: string
    need_onboarding: boolean
    icon_url: string | null
    onboarding?: Exclude<OrganizationApp['onboarding'], undefined>
  }): OrganizationApp => {
    const { normalized, shouldSign } = resolveImagePath(app.icon_url)
    return shallowReactive({
      app_id: app.app_id,
      name: app.name,
      owner_org: app.owner_org,
      need_onboarding: app.need_onboarding,
      icon_url: shouldSign ? '' : normalized || null,
      icon_storage_path: normalized || null,
      icon_url_loading: shouldSign,
      onboarding: app.onboarding ?? {},
    })
  }

  const loadOrganizationAppIcons = async (sourceApps: OrganizationApp[], run: number): Promise<void> => {
    if (sourceApps.length === 0)
      return

    const toSign: OrganizationApp[] = []
    const toClearLoading: OrganizationApp[] = []
    for (const app of sourceApps) {
      if (!app.icon_url_loading)
        continue
      if (app.icon_storage_path)
        toSign.push(app)
      else
        toClearLoading.push(app)
    }

    let signedIcons: string[] = []
    const publishedIconIndices = new Set<number>()
    if (toSign.length > 0) {
      try {
        signedIcons = await signImagePathsBatch(toSign.map(app => app.icon_storage_path!), {
          onPartial: (partialIcons) => {
            if (run !== organizationAppIconLoadRun)
              return
            for (const app of toClearLoading) {
              const liveApp = _appsByAppId.value.get(app.app_id)
              if (liveApp)
                liveApp.icon_url_loading = false
            }
            for (let index = 0; index < toSign.length; index++) {
              const app = toSign[index]!
              const signedIcon = partialIcons[index]
              if (!signedIcon)
                continue
              publishedIconIndices.add(index)
              const liveApp = _appsByAppId.value.get(app.app_id)
              if (!liveApp)
                continue
              liveApp.icon_url = signedIcon
              liveApp.icon_url_loading = false
            }
          },
        })
      }
      catch (error) {
        console.warn('Cannot load signed app icons', { error })
      }
    }

    if (run !== organizationAppIconLoadRun)
      return

    // Commit all icon patches in one synchronous pass so Vue flushes any
    // reactive consumers at most once instead of once per resolved app.
    for (const app of toClearLoading) {
      const liveApp = _appsByAppId.value.get(app.app_id)
      if (liveApp)
        liveApp.icon_url_loading = false
    }

    for (let index = 0; index < toSign.length; index++) {
      if (publishedIconIndices.has(index))
        continue
      const app = toSign[index]!
      const liveApp = _appsByAppId.value.get(app.app_id)
      if (!liveApp)
        continue
      const signedIcon = signedIcons[index]
      if (signedIcon)
        liveApp.icon_url = signedIcon
      liveApp.icon_url_loading = false
    }
  }

  let pendingOrganizationImageLoad: Promise<void> | undefined
  let pendingOrganizationImageLoadRequested = false

  const loadPendingOrganizationImages = () => {
    if (pendingOrganizationImageLoad) {
      pendingOrganizationImageLoadRequested = true
      return
    }

    const imageLoads: Promise<void>[] = []
    const organizationsWithPendingLogos = Array.from(_organizations.value.values())
      .filter(organization => organization.logo_is_loading)
    if (organizationsWithPendingLogos.length > 0)
      imageLoads.push(loadOrganizationLogos(organizationsWithPendingLogos, ++organizationLogoLoadRun))

    const appsWithPendingIcons = Array.from(_appsByAppId.value.values())
      .filter(app => app.icon_url_loading)
    if (appsWithPendingIcons.length > 0)
      imageLoads.push(loadOrganizationAppIcons(appsWithPendingIcons, ++organizationAppIconLoadRun))

    if (imageLoads.length === 0)
      return

    pendingOrganizationImageLoad = Promise.all(imageLoads)
      .then(() => undefined)
      .finally(() => {
        pendingOrganizationImageLoad = undefined
        if (pendingOrganizationImageLoadRequested) {
          pendingOrganizationImageLoadRequested = false
          loadPendingOrganizationImages()
        }
      })
  }

  // Cached permission results belong to one org and role set: drop them when
  // the active org or the caller's role in it changes.
  watch(
    () => [currentOrganization.value?.gid, currentOrganization.value?.role, currentRole.value],
    () => invalidatePermissionCache(),
  )

  // Derived state only (no requests): the current organization object is
  // replaced on every refetch or logo load, so recompute the role and the
  // failed state from it each time.
  watch([currentOrganization, stripeEnabled], ([currentOrganizationRaw, stripeEnabledValue]) => {
    if (!currentOrganizationRaw) {
      currentRole.value = null
      return
    }

    currentRole.value = (currentOrganizationRaw.role as OrganizationRole) ?? null
    // Don't mark as failed if user lacks 2FA or password access - the data is redacted and unreliable
    const lacks2FAAccess = currentOrganizationRaw.enforcing_2fa === true && currentOrganizationRaw['2fa_has_access'] === false
    const lacksPasswordAccess = currentOrganizationRaw.password_policy_config?.enabled && currentOrganizationRaw.password_has_access === false
    if (lacks2FAAccess || lacksPasswordAccess || !stripeEnabledValue) {
      currentOrganizationFailed.value = false
    }
    else {
      currentOrganizationFailed.value = !(!!currentOrganizationRaw.paying || (currentOrganizationRaw.trial_left ?? 0) > 0 || !!currentOrganizationRaw.can_use_more)
    }
  })

  // Requests: when the selected organization, Stripe flag, or authenticated identity
  // changes (not when a settings save or a signed logo replaces the object).
  // The plan suggestion also follows the billing inputs that size it (a trial
  // that starts paying, a new cycle), so those reload the dashboard too.
  watch([() => currentOrganization.value?.gid, stripeEnabled, () => main.auth?.id, () => planFitBillingKey(currentOrganization.value)], async ([currentOrganizationId, , currentAuthId], [previousOrganizationId, , previousAuthId]) => {
    if (!currentOrganizationId) {
      if (previousOrganizationId) {
        useDashboardAppsStore().reset()
        localStorage.removeItem(STORAGE_KEY)
      }
      return
    }
    if (previousAuthId !== currentAuthId && !currentAuthId)
      return

    localStorage.setItem(STORAGE_KEY, currentOrganizationId)

    // Clear caches when org changes to prevent showing stale data from other orgs
    if (previousOrganizationId !== currentOrganizationId) {
      const displayStore = useDisplayStore()
      displayStore.clearCachesForOrg(currentOrganizationId)

      const dashboardAppsStore = useDashboardAppsStore()
      dashboardAppsStore.fetchApps()
    }

    // Always fetch last 30 UTC days of data and filter client-side for billing period
    const { start, end } = dashboardRange()
    const started = startedDashboard?.orgId === currentOrganizationId && startedDashboard.start === start && startedDashboard.end === end
      ? startedDashboard.promise
      : undefined
    try {
      await main.updateDashboard(currentOrganizationId, start, end, dashboardPlanFit(currentOrganization.value), started)
    }
    catch (error) {
      // Silently catch dashboard errors - they're logged elsewhere and shouldn't block UI
      console.error('Failed to update dashboard:', error)
    }
  })

  const loadOrganizationApps = async (selectableOrganizations: Organization[], loadImages: boolean) => {
    const orgIds = selectableOrganizations.map(org => org.gid)

    initialLoad.resetIfRejected()
    appsCatalogError.value = null

    if (orgIds.length === 0) {
      locallyUpsertedApps.clear()
      _organizationsByAppId.value = new Map()
      _appsByOrgId.value = new Map()
      _appsByAppId.value = new Map()
      appsCatalogLoading.value = false
      appsCatalogVersion.value += 1
      initialLoad.resolve(true)
      return
    }

    const catalogLoadRun = ++organizationAppCatalogLoadRun
    appsCatalogLoading.value = true
    // Paged: the API caps one request at CONSOLE_PAGE_ROWS rows.
    const { error, data } = await readAllConsoleRows<{
      app_id: string
      name: string | null
      owner_org: string
      need_onboarding: boolean
      icon_url: string | null
      onboarding: Exclude<OrganizationApp['onboarding'], undefined>
    }>((from, to) => capgo
      .from('apps')
      .select('app_id, name, owner_org, need_onboarding, icon_url, onboarding')
      .in('owner_org', orgIds)
      .order('app_id')
      .range(from, to)).catch(err => ({ data: null, error: err }))
    const allAppsByOwner = data ?? []

    if (error) {
      console.error('Cannot get app apps for org store', error)
      if (catalogLoadRun === organizationAppCatalogLoadRun) {
        appsCatalogError.value = error instanceof Error ? error.message : 'Failed to load organization apps'
        appsCatalogLoading.value = false
      }
      return
    }

    if (catalogLoadRun !== organizationAppCatalogLoadRun)
      return
    const appIconLoadRun = ++organizationAppIconLoadRun

    const requestedOrganizationsById = new Map(selectableOrganizations.map(org => [org.gid, org]))
    const activeOrganizations = selectableOrganizations.filter(org => _organizations.value.has(org.gid))
    const activeOrganizationsById = new Map(activeOrganizations.map(org => [org.gid, org]))

    const organizationsByAppId = new Map<string, Organization>()
    const appsByOrgId = new Map<string, OrganizationApp[]>()
    const appsByAppId = new Map<string, OrganizationApp>()

    for (const app of allAppsByOwner) {
      // For each app find the org_id that owns said app
      // This is needed for the "banner"
      if (!requestedOrganizationsById.has(app.owner_org)) {
        console.error(`Cannot find organization for app`, app)
        appsCatalogError.value = `Cannot find organization for app ${app.app_id}`
        appsCatalogLoading.value = false
        initialLoad.reject(`Cannot find organization for app ${app}`)
        return
      }
      const org = activeOrganizationsById.get(app.owner_org)
      if (!org)
        continue

      organizationsByAppId.set(app.app_id, org)

      const indexedApp = appWithImmediateIcon(app)
      appsByAppId.set(indexedApp.app_id, indexedApp)
      const orgApps = appsByOrgId.get(indexedApp.owner_org) ?? []
      orgApps.push(indexedApp)
      appsByOrgId.set(indexedApp.owner_org, orgApps)
    }

    const mergedLocalAppCountsByOrg = new Map<string, number>()
    for (const [appId, entry] of locallyUpsertedApps) {
      if (appsByAppId.has(appId) || entry.catalogLoadRun < catalogLoadRun) {
        locallyUpsertedApps.delete(appId)
        continue
      }
      if (!activeOrganizationsById.has(entry.app.owner_org))
        continue
      const liveOrg = _organizations.value.get(entry.app.owner_org)
      if (!liveOrg)
        continue
      const currentIndexed = _appsByAppId.value.get(appId)
      const mergedApp = currentIndexed?.owner_org === entry.app.owner_org ? currentIndexed : entry.app
      organizationsByAppId.set(appId, liveOrg)
      appsByAppId.set(appId, mergedApp)
      const orgApps = appsByOrgId.get(entry.app.owner_org) ?? []
      orgApps.push(mergedApp)
      appsByOrgId.set(entry.app.owner_org, orgApps)
      mergedLocalAppCountsByOrg.set(entry.app.owner_org, (mergedLocalAppCountsByOrg.get(entry.app.owner_org) ?? 0) + 1)
    }

    for (const apps of appsByOrgId.values()) {
      apps.sort((a, b) => (a.name || a.app_id).localeCompare(b.name || b.app_id))
    }

    _organizationsByAppId.value = organizationsByAppId
    _appsByOrgId.value = appsByOrgId
    _appsByAppId.value = appsByAppId
    appsCatalogOrgAppCounts = new Map(activeOrganizations.map(org => [
      org.gid,
      (org.app_count ?? 0) + (mergedLocalAppCountsByOrg.get(org.gid) ?? 0),
    ]))
    _appsCatalogLoadedAt.value = activeOrganizations.length > 0 ? Date.now() : 0
    appsCatalogError.value = null
    appsCatalogLoading.value = false
    appsCatalogVersion.value += 1
    if (loadImages)
      void loadOrganizationAppIcons(Array.from(appsByAppId.values()), appIconLoadRun)
    initialLoad.resolve(true)
  }

  /**
   * The organization's apps from the store, or undefined when the store cannot
   * vouch for them: catalog not loaded yet, older than maxAgeMs, or the
   * organization list now reports another app count than when the catalog was
   * loaded (an app was created or deleted elsewhere). Apps created in this
   * session are already indexed (upsertOrganizationApp). Callers fall back to
   * querying the API when this returns undefined.
   */
  const getFreshOrgApps = (orgId: string, maxAgeMs = Number.POSITIVE_INFINITY): OrganizationApp[] | undefined => {
    const loadedAt = _appsCatalogLoadedAt.value
    if (!loadedAt || Date.now() - loadedAt > maxAgeMs)
      return undefined
    const org = _organizations.value.get(orgId)
    if (!org)
      return undefined
    if (appsCatalogOrgAppCounts.get(orgId) !== (org.app_count ?? 0))
      return undefined
    return _appsByOrgId.value.get(orgId) ?? []
  }

  // The catalog is loaded once; reload it only when the refreshed organization
  // list says an organization's app count no longer matches (app created or
  // deleted), instead of every caller querying the apps table on its own.
  const isAppsCatalogOutOfDate = (selectableOrganizations: Organization[]) => {
    if (!_appsCatalogLoadedAt.value)
      return false
    return selectableOrganizations.some(org => appsCatalogOrgAppCounts.get(org.gid) !== (org.app_count ?? 0))
  }

  const getOrgByAppId = (appId: string) => {
    return _organizationsByAppId.value.get(appId)
  }

  const getAppByAppId = (appId: string) => {
    return _appsByAppId.value.get(appId)
  }

  const getAppsByOrgId = (orgId: string) => {
    return _appsByOrgId.value.get(orgId) ?? []
  }

  const awaitInitialLoad = () => {
    return initialLoad.awaitCurrent()
  }

  // Index an app created in this session so app-scoped UI (Getting started
  // nav, app lookups) sees it without refetching every organization.
  const upsertOrganizationApp = (app: Parameters<typeof appWithImmediateIcon>[0]) => {
    const org = organizations.value.find(organization => organization.gid === app.owner_org)
    if (!org)
      return

    const indexedApp = appWithImmediateIcon(app)
    const nextAppsByAppId = new Map(_appsByAppId.value)
    nextAppsByAppId.set(indexedApp.app_id, indexedApp)
    const nextOrganizationsByAppId = new Map(_organizationsByAppId.value)
    const nextAppsByOrgId = new Map(_appsByOrgId.value)
    const existingOrgApps = nextAppsByOrgId.get(indexedApp.owner_org) ?? []
    const isNewApp = !existingOrgApps.some(orgApp => orgApp.app_id === indexedApp.app_id)
    const orgApps = existingOrgApps.filter(orgApp => orgApp.app_id !== indexedApp.app_id)
    orgApps.push(indexedApp)
    orgApps.sort((a, b) => (a.name || a.app_id).localeCompare(b.name || b.app_id))
    nextAppsByOrgId.set(indexedApp.owner_org, orgApps)

    let targetOrg = org
    if (isNewApp) {
      const previousOrgCount = org.app_count ?? 0
      const nextAppCount = Math.max(previousOrgCount + 1, orgApps.length)
      targetOrg = { ...org, app_count: nextAppCount }
      const nextOrganizations = new Map(_organizations.value)
      nextOrganizations.set(org.gid, targetOrg)
      _organizations.value = nextOrganizations
      if (currentOrganization.value?.gid === org.gid)
        currentOrganization.value = targetOrg
      const catalogWasInSync = _appsCatalogLoadedAt.value > 0
        && !appsCatalogError.value
        && !appsCatalogLoading.value
        && appsCatalogOrgAppCounts.get(org.gid) === previousOrgCount
      if (catalogWasInSync)
        appsCatalogOrgAppCounts.set(org.gid, nextAppCount)
    }
    nextOrganizationsByAppId.set(indexedApp.app_id, targetOrg)

    locallyUpsertedApps.set(indexedApp.app_id, { app: indexedApp, catalogLoadRun: organizationAppCatalogLoadRun })
    _appsByAppId.value = nextAppsByAppId
    _organizationsByAppId.value = nextOrganizationsByAppId
    _appsByOrgId.value = nextAppsByOrgId
    appsCatalogVersion.value += 1
  }

  const appOnboardingWriteGen = new Map<string, number>()

  const writeAppFields = (appId: string, patch: Partial<OrganizationApp>) => {
    const existing = _appsByAppId.value.get(appId)
    if (!existing)
      return
    const next = shallowReactive({ ...existing, ...patch })
    const locallyUpserted = locallyUpsertedApps.get(appId)
    if (locallyUpserted)
      locallyUpsertedApps.set(appId, { ...locallyUpserted, app: next })
    const nextByAppId = new Map(_appsByAppId.value)
    nextByAppId.set(appId, next)
    _appsByAppId.value = nextByAppId

    const orgApps = _appsByOrgId.value.get(existing.owner_org)
    if (!orgApps)
      return
    const nextByOrgId = new Map(_appsByOrgId.value)
    nextByOrgId.set(existing.owner_org, orgApps.map(app => app.app_id === appId ? next : app))
    _appsByOrgId.value = nextByOrgId
  }

  const writeAppOnboarding = (appId: string, onboarding: OrganizationApp['onboarding']) => {
    writeAppFields(appId, { onboarding })
  }

  const updateAppOnboarding = (appId: string, onboarding: OrganizationApp['onboarding'] | null | undefined) => {
    if (!_appsByAppId.value.get(appId) || onboarding == null)
      return
    appOnboardingWriteGen.set(appId, (appOnboardingWriteGen.get(appId) ?? 0) + 1)
    writeAppOnboarding(appId, onboarding)
  }

  const updateAppNeedOnboarding = (appId: string, needOnboarding: boolean) => {
    if (!_appsByAppId.value.get(appId))
      return
    appOnboardingWriteGen.set(appId, (appOnboardingWriteGen.get(appId) ?? 0) + 1)
    writeAppFields(appId, { need_onboarding: needOnboarding })
  }

  let appsOnboardingRefreshGen = 0
  const appOnboardingRefreshGen = new Map<string, number>()

  const publishRefreshedOnboarding = (refreshedApps: Map<string, OrganizationApp>) => {
    if (!refreshedApps.size)
      return
    // Publish one catalog update per response, rather than copying the maps
    // and traversing an organization's app list once for every returned row.
    const nextByAppId = new Map(_appsByAppId.value)
    const affectedOrgs = new Set<string>()
    for (const [appId, app] of refreshedApps) {
      nextByAppId.set(appId, app)
      const locallyUpserted = locallyUpsertedApps.get(appId)
      if (locallyUpserted && locallyUpserted.app.owner_org === app.owner_org)
        locallyUpsertedApps.set(appId, { ...locallyUpserted, app })
      affectedOrgs.add(app.owner_org)
    }
    const nextByOrgId = new Map(_appsByOrgId.value)
    for (const id of affectedOrgs)
      nextByOrgId.set(id, (_appsByOrgId.value.get(id) ?? []).map(app => refreshedApps.get(app.app_id) ?? app))
    _appsByAppId.value = nextByAppId
    _appsByOrgId.value = nextByOrgId
  }

  const refreshAppsOnboarding = async (orgId?: string, options?: AppOnboardingRefreshOptions) => {
    const orgIds = orgId ? [orgId] : Array.from(_appsByOrgId.value.keys())
    if (orgIds.length === 0)
      return
    const appIds = options
      ? [...new Set(options.appIds)].filter(appId => orgIds.includes(_appsByAppId.value.get(appId)?.owner_org ?? ''))
      : orgIds.flatMap(id => (_appsByOrgId.value.get(id) ?? []).map(app => app.app_id))
    if (!appIds.length)
      return

    const refreshGen = ++appsOnboardingRefreshGen
    const writeGenSnapshot = new Map(appIds.map(appId => [appId, appOnboardingWriteGen.get(appId) ?? 0]))
    for (const appId of appIds)
      appOnboardingRefreshGen.set(appId, refreshGen)
    const query = capgo
      .from('apps')
      .select('app_id, onboarding, need_onboarding')
      .in('owner_org', orgIds)
    const { data, error } = await (options ? query.in('app_id', appIds) : query)

    if (error) {
      console.error('Cannot refresh app onboarding', error)
      return
    }
    const refreshedApps = new Map<string, OrganizationApp>()
    for (const row of data ?? []) {
      if (appOnboardingRefreshGen.get(row.app_id) !== refreshGen)
        continue
      if ((appOnboardingWriteGen.get(row.app_id) ?? 0) !== (writeGenSnapshot.get(row.app_id) ?? 0))
        continue
      const existing = _appsByAppId.value.get(row.app_id)
      if (!existing || (existing.need_onboarding === row.need_onboarding && JSON.stringify(existing.onboarding) === JSON.stringify(row.onboarding)))
        continue
      refreshedApps.set(row.app_id, shallowReactive({
        ...existing,
        onboarding: row.onboarding,
        need_onboarding: row.need_onboarding,
      }))
    }
    publishRefreshedOnboarding(refreshedApps)
  }

  const getCurrentRoleForApp = (appId: string) => {
    if (_organizationsByAppId.value.size < 1)
      throw new Error('Organizations by app_id map is empty')

    const org = getOrgByAppId(appId)
    if (!org)
      throw new Error(`Cannot find app ${appId} in the app_id -> org map`)

    return org.role as OrganizationRole
  }

  const setCurrentOrganization = (id: string, options: { explicit?: boolean } = {}) => {
    const organization = organizations.value.find(org => org.gid === id)
    if (!organization) {
      // The id isn't in the user's org list (e.g. an `?oid=` pointing at an org
      // they aren't a member of). Blindly assigning the `find()` result would
      // silently clear currentOrganization to undefined, which downstream pages
      // (notably the plans page) then treat as a hard error. Log loudly and keep
      // the current organization untouched instead of clobbering it.
      console.error(`setCurrentOrganization: no organization with id "${id}" in the user's org list; keeping the current organization`)
      return
    }
    if (options.explicit !== false && currentOrganization.value?.gid !== organization.gid) {
      selectionVersion.value += 1
      lastSelectedOrgId.value = organization.gid
    }
    currentOrganization.value = organization
  }

  const setCurrentOrganizationToMain = () => {
    const organization = organizations.value.find(org => isSelectableOrganization(org) && org.role === 'owner')
    if (!organization)
      throw new Error('User has no main organization')

    setCurrentOrganization(organization.gid, { explicit: false })
  }
  const setCurrentOrganizationToFirst = () => {
    const organization = organizations.value.find(org => isSelectableOrganization(org))
    if (!organization) {
      currentOrganization.value = undefined
      return
    }
    setCurrentOrganization(organization.gid, { explicit: false })
  }

  const getMembers = async (onSignedImages?: SignedMemberImageCallback): Promise<ExtendedOrganizationMembers> => {
    const currentOrgId = currentOrganization.value?.gid
    if (!currentOrgId)
      return []

    const { data, error } = await capgo
      .rpc('get_org_members', {
        guild_id: currentOrgId,
      })

    if (error || data === null) {
      return []
    }

    const memberImageSources = data.map(item => ({
      key: getMemberImageKey(item),
      imageUrl: item.image_url,
    }))
    const mappedMembers = data.map((item, id) => ({
      id,
      ...item,
      image_url: getImmediateImageUrl(item.image_url) || '',
    }))

    if (onSignedImages) {
      loadSignedMemberImages(memberImageSources, onSignedImages).catch((error) => {
        console.warn('Cannot load signed member images', error)
      })
    }

    return mappedMembers
  }

  const ensureSignOutListener = () => {
    if (_initialized.value)
      return

    const listener = capgo.auth.onAuthStateChange((event: AuthChangeEvent) => {
      if (event !== 'SIGNED_OUT')
        return

      listener.data.subscription.unsubscribe()
      clearSimulatorSessions()
      clearWebsitePaidUserCookie()
      invalidatePermissionCache()
      // Remove all from orgs
      _organizations.value = new Map()
      _organizationsByAppId.value = new Map()
      _appsByOrgId.value = new Map()
      _appsByAppId.value = new Map()
      _appsCatalogLoadedAt.value = 0
      appsCatalogError.value = null
      appsCatalogLoading.value = false
      appsCatalogVersion.value = 0
      appsCatalogOrgAppCounts = new Map()
      locallyUpsertedApps.clear()
      organizationAppCatalogLoadRun += 1
      organizationInvalidationVersion += 1
      lastAppliedOrganizationListFetchRun = organizationListFetchRun
      initialLoad.reset()
      currentOrganization.value = undefined
      currentRole.value = null
      lastSelectedOrgId.value = null
    })
    _initialized.value = true
  }

  const selectOrganizationFromList = (selectableOrganizations: Organization[]): Organization => {
    const currentId = currentOrganization.value?.gid
    const currentMatch = currentId
      ? selectableOrganizations.find(org => org.gid === currentId)
      : undefined
    if (currentMatch)
      return currentMatch

    const storedOrgId = localStorage.getItem(STORAGE_KEY)
    const storedMatch = storedOrgId
      ? selectableOrganizations.find(org => org.gid === storedOrgId)
      : undefined
    return storedMatch ?? selectableOrganizations[0]!
  }

  const computeOrganizationFailed = (org: Organization | undefined): boolean => {
    // Don't mark as failed if user lacks 2FA or password access - the data is redacted and unreliable
    const lacks2FAAccess = org?.enforcing_2fa === true && org?.['2fa_has_access'] === false
    const lacksPasswordAccess = Boolean(org?.password_policy_config?.enabled && org?.password_has_access === false)
    if (lacks2FAAccess || lacksPasswordAccess)
      return false
    return !(Boolean(org?.paying) || (org?.trial_left ?? 0) > 0 || Boolean(org?.can_use_more))
  }

  const fetchOrganizations = async (options: OrganizationFetchOptions = {}) => {
    const main = useMainStore()
    const loadImages = options.loadImages ?? true

    const userId = main.user?.id ?? main.auth?.id
    if (!userId)
      return

    main.invalidatePlatformAdminStatus()
    // Independent of the organization list: request it alongside get_orgs_v7, not after it.
    main.resolvePlatformAdminStatus(options.startedRequests?.platformAdmin)
      .catch((error) => {
        console.error('Failed to resolve platform admin status:', error)
      })

    ensureSignOutListener()

    const fetchRun = ++organizationListFetchRun
    const authGeneration = main.authGeneration
    const invalidationVersion = organizationInvalidationVersion

    const startedOrganizations = await options.startedRequests?.organizations
    const { data, error } = startedOrganizations ?? await listOrganizations()

    if (error) {
      console.error('Cannot get orgs!', error)
      if (invalidationVersion === organizationInvalidationVersion && fetchRun > lastAppliedOrganizationListFetchRun)
        clearWebsitePaidUserCookie()
      throw error
    }

    if (invalidationVersion !== organizationInvalidationVersion || fetchRun < lastAppliedOrganizationListFetchRun)
      return

    lastAppliedOrganizationListFetchRun = fetchRun

    const logoLoadRun = ++organizationLogoLoadRun
    const mappedData = data.map((item, id) => {
      const { normalized: logoStoragePath, shouldSign: shouldSignLogo } = resolveImagePath(item.logo)
      return {
        id,
        ...item,
        logo: getImmediateImageUrl(item.logo) || null,
        logo_storage_path: logoStoragePath || null,
        logo_is_loading: shouldSignLogo,
        password_policy_config: item.password_policy_config as PasswordPolicyConfig | null,
      } as Organization & { id: number }
    })

    syncWebsitePaidUserCookieFromOrganizations(mappedData)
    // A refreshed org list can carry new roles or bindings (invite accepted,
    // role changed): re-check permissions instead of serving cached results.
    invalidatePermissionCache()
    organizationListAuthGeneration = authGeneration
    _organizations.value = new Map(mappedData.map(item => [item.gid, item as Organization]))
    if (loadImages)
      void loadOrganizationLogos(mappedData, logoLoadRun)

    const selectableOrganizations = mappedData
      .filter(org => isSelectableOrganization(org))
      .sort((a, b) => b.app_count - a.app_count)

    if (_organizationsByAppId.value.size === 0 || isAppsCatalogOutOfDate(selectableOrganizations))
      void loadOrganizationApps(selectableOrganizations, loadImages)

    if (selectableOrganizations.length === 0) {
      // Keep invitation-only organizations available so invite deep links
      // can still open the accept-invite dialog before the user joins.
      currentOrganization.value = undefined
      currentRole.value = null
      currentOrganizationFailed.value = false
      locallyUpsertedApps.clear()
      _organizationsByAppId.value = new Map()
      _appsByOrgId.value = new Map()
      _appsByAppId.value = new Map()
      initialLoad.resolve(true)
      return
    }

    startedDashboard = startedOrganizations?.startedDashboard
    currentOrganization.value = selectOrganizationFromList(selectableOrganizations)
    // After the watcher, which is queued by the line above.
    void nextTick(() => {
      startedDashboard = undefined
    })
    currentOrganizationFailed.value = computeOrganizationFailed(currentOrganization.value)
  }

  const refreshOrganizationLogos = async (options: { forceRefresh?: boolean } = {}): Promise<boolean> => {
    if (_organizations.value.size === 0)
      return true

    const invalidationVersion = organizationInvalidationVersion
    const appliedFetchRun = lastAppliedOrganizationListFetchRun
    const candidates: Array<{ orgId: string, logoStoragePath: string, signInput: string, isRelative: boolean }> = []

    for (const [orgId, org] of _organizations.value.entries()) {
      const logoSource = org.logo_storage_path ?? org.logo
      if (!logoSource)
        continue

      const { normalized: logoStoragePath, shouldSign } = resolveImagePath(logoSource)
      candidates.push({
        orgId,
        logoStoragePath,
        signInput: logoStoragePath || org.logo || '',
        isRelative: shouldSign && !logoStoragePath.includes('://'),
      })
    }

    if (candidates.length === 0)
      return true

    let signedUrls: string[]
    let hasTokenTransientFailure = false
    let hasLegacyTransientFailure = false
    try {
      signedUrls = await signImagePathsBatch(
        candidates.map(candidate => candidate.signInput),
        {
          forceRefresh: options.forceRefresh ?? false,
          onStatus: (status) => {
            hasTokenTransientFailure = status.hasTokenTransientFailure
            hasLegacyTransientFailure = status.hasLegacyTransientFailure
          },
        },
      )
    }
    catch (error) {
      console.warn('Cannot refresh organization logos', { error })
      return false
    }

    if (invalidationVersion !== organizationInvalidationVersion || appliedFetchRun !== lastAppliedOrganizationListFetchRun)
      return false

    // Shared-token health governs global retry when relative logos exist so a
    // transient 502 on a single legacy URL never spams new shared tokens on focus.
    // On legacy-only org lists, permanent 400/403/404s stay non-transient while
    // genuine transient failures (5xx / network drop) return false to retry.
    const hasRelativeCandidates = candidates.some(candidate => candidate.isRelative)
    const refreshSucceeded = hasRelativeCandidates
      ? !hasTokenTransientFailure
      : !hasLegacyTransientFailure
    let nextOrganizations: Map<string, Organization> | null = null
    for (let index = 0; index < candidates.length; index++) {
      const { orgId, logoStoragePath } = candidates[index]!
      const liveOrg = _organizations.value.get(orgId)
      if (!liveOrg)
        continue

      const refreshedLogo = signedUrls[index]
      if (!refreshedLogo || (refreshedLogo === liveOrg.logo && !liveOrg.logo_is_loading))
        continue

      if (!nextOrganizations)
        nextOrganizations = new Map(_organizations.value)
      nextOrganizations.set(orgId, {
        ...liveOrg,
        logo: refreshedLogo,
        logo_storage_path: logoStoragePath || null,
        logo_is_loading: false,
      })
    }

    if (!nextOrganizations)
      return refreshSucceeded

    _organizations.value = nextOrganizations
    if (currentOrganization.value) {
      const refreshedCurrentOrganization = nextOrganizations.get(currentOrganization.value.gid)
      if (refreshedCurrentOrganization) {
        currentOrganization.value.logo = refreshedCurrentOrganization.logo
        currentOrganization.value.logo_storage_path = refreshedCurrentOrganization.logo_storage_path
        currentOrganization.value.logo_is_loading = refreshedCurrentOrganization.logo_is_loading
      }
    }
    return refreshSucceeded
  }

  const dedupFetchOrganizations = async (options: OrganizationFetchOptions = {}) => {
    const loadImages = options.loadImages ?? true

    if (_organizations.value.size === 0) {
      await fetchOrganizations(options)
    }
    else if (loadImages) {
      loadPendingOrganizationImages()
    }
  }

  const retryAppsCatalogLoad = async () => {
    const selectableOrganizations = organizations.value.filter(org => isSelectableOrganization(org))
    if (selectableOrganizations.length === 0) {
      await fetchOrganizations()
      return
    }
    await loadOrganizationApps(selectableOrganizations, true)
  }

  const getAllOrgs = () => {
    return _organizations.value
  }

  const hasPermissionsInRole = (
    minRight: OrgPermissionFloor,
    requiredRoles: string[] = [],
    orgId?: string,
    appId?: string,
  ) => {
    const orgFromApp = appId ? getOrgByAppId(appId) : undefined
    const org = orgId ? _organizations.value.get(orgId) : (orgFromApp ?? currentOrganization.value)
    const role = org?.role ?? currentRole.value
    if (!role)
      return false

    if (requiredRoles.length > 0) {
      if (requiredRoles.some(required => matchesRbacRole(role, required)))
        return true
    }

    return roleHasOrgRank(role, minRight === 'owner' ? 'org_super_admin' : minRight)
  }

  // Check password policy compliance for all org members in org admin previews.
  const checkPasswordPolicyImpact = async (orgId: string) => {
    const { data, error } = await capgo.rpc('check_org_members_password_policy', {
      org_id: orgId,
    })

    if (error) {
      console.error('Failed to check password policy impact:', error)
      return null
    }

    return {
      totalUsers: data.length,
      compliantUsers: data.filter(u => u.password_policy_compliant),
      nonCompliantUsers: data.filter(u => !u.password_policy_compliant),
    }
  }

  const canDeleteOrganization = (orgId?: string) => {
    return hasPermissionsInRole('org_super_admin', ['org_super_admin'], orgId)
  }

  const evictOrganization = (orgId: string) => {
    organizationInvalidationVersion += 1
    const nextOrganizations = new Map(_organizations.value)
    nextOrganizations.delete(orgId)
    _organizations.value = nextOrganizations

    const nextAppsByOrgId = new Map(_appsByOrgId.value)
    nextAppsByOrgId.delete(orgId)
    _appsByOrgId.value = nextAppsByOrgId

    const nextOrganizationsByAppId = new Map(_organizationsByAppId.value)
    for (const [appId, org] of nextOrganizationsByAppId) {
      if (org.gid === orgId)
        nextOrganizationsByAppId.delete(appId)
    }
    _organizationsByAppId.value = nextOrganizationsByAppId

    const nextAppsByAppId = new Map(_appsByAppId.value)
    for (const [appId, app] of nextAppsByAppId) {
      if (app.owner_org === orgId)
        nextAppsByAppId.delete(appId)
    }
    _appsByAppId.value = nextAppsByAppId

    for (const [appId, entry] of locallyUpsertedApps) {
      if (entry.app.owner_org === orgId)
        locallyUpsertedApps.delete(appId)
    }

    appsCatalogOrgAppCounts.delete(orgId)
    invalidatePermissionCache()

    if (currentOrganization.value?.gid !== orgId)
      return
    try {
      setCurrentOrganizationToMain()
    }
    catch {
      try {
        setCurrentOrganizationToFirst()
      }
      catch {
        currentOrganization.value = undefined
      }
    }
  }

  const deleteOrganization = async (orgId: string) => {
    // Validate input
    if (!orgId || typeof orgId !== 'string' || orgId.trim() === '') {
      return { data: null, error: new Error('Invalid organization ID') }
    }

    // Check if current user has permission to delete this organization
    const currentUserId = main.user?.id
    if (!currentUserId) {
      return { data: null, error: new Error('User not authenticated') }
    }

    // Verify user has org_super_admin or owner role for this organization
    const currentOrg = _organizations.value.get(orgId)
    if (!currentOrg || !canDeleteOrganization(orgId)) {
      console.error('Permission denied:', { role: currentOrg?.role, required: ['owner', 'org_super_admin'] })
      return { data: null, error: new Error('Insufficient permissions') }
    }

    const { data, error } = await capgo.from('orgs')
      .delete()
      .eq('id', orgId)
      .select('id')

    if (error) {
      console.error('Organization deletion failed:', error.message)
      return { data, error }
    }

    if (!data?.length) {
      const notDeletedError = new Error('Organization could not be deleted')
      console.error('Organization deletion affected zero rows:', orgId)
      return { data: null, error: notDeletedError }
    }

    evictOrganization(orgId)

    return { data, error: null }
  }

  return {
    organizations,
    hasMultipleCurrentMemberships,
    currentOrganization,
    currentOrganizationFailed,
    currentRole,
    selectionVersion,
    lastSelectedOrgId,
    setCurrentOrganization,
    setCurrentOrganizationToMain,
    setCurrentOrganizationToFirst,
    getMembers,
    getCurrentRoleForApp,
    getAllOrgs,
    hasPermissionsInRole,
    fetchOrganizations,
    refreshOrganizationLogos,
    dedupFetchOrganizations,
    getOrgByAppId,
    getAppByAppId,
    getAppsByOrgId,
    getFreshOrgApps,
    upsertOrganizationApp,
    awaitInitialLoad,
    appsCatalogError,
    appsCatalogLoading,
    appsCatalogVersion,
    retryAppsCatalogLoad,
    updateAppOnboarding,
    updateAppNeedOnboarding,
    refreshAppsOnboarding,
    deleteOrganization,
    evictOrganization,
    canDeleteOrganization,
    checkPasswordPolicyImpact,
    hasOrganizations,
  }
})
