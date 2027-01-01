import type { AppUsageByApp, AppUsageGlobal, Plan } from './../services/console'
import type { User } from '~/services/consoleClient'
import type { Database } from '~/types/database.types'
import { acceptHMRUpdate, defineStore } from 'pinia'
import { ref, shallowRef, watch } from 'vue'
import { clearOrgProblemOccurrencesCache } from '~/services/compatibilityEvents'
import {
  clearSpoof,
  findBestPlan,
  getAllDashboard,
  getCurrentPlanNameOrg,
  getLocalConfig,
  getPlans,
  isPlatformAdmin,
  normalizeDashboardDateRange,
  useConsole,
} from '~/services/console'
import { getDaysBetweenDates } from '~/services/conversion'
import { normalizeToUtcStartOfDay } from '~/services/date'
import { getOrgExtraMau } from '~/services/enterpriseScale'
import { clearImageCache } from '~/services/imageCache'
import { reset } from '~/services/posthog'
import { clearSimulatorSessions } from '~/services/simulatorSessions'
import { billableStorageBytes } from '~/services/storageUsage'
import { setWebsitePaidUserCookie } from '~/services/websiteAuthCookie'
import { atCyclePace } from '../../backend/functions/shared/plan-usage-pace'
import { createResettableDeferred } from '../utils/promise'

interface TotalStats {
  mau: number
  storage: number
  bandwidth: number
  build_time_seconds: number
}

interface DashboardPlanFit {
  /** Start of the org's billing cycle; usage before it does not count toward plan fit. */
  cycleStart?: string | null
  /** Pace factor for MAU and build time (1 = usage so far). */
  paceFactor?: number
}

/** MAU and build time of the days from the cycle start (all days when it is unknown). */
export function planUsageInCycle(days: readonly Pick<AppUsageGlobal, 'date' | 'mau' | 'build_time_seconds'>[], cycleStart?: string | null) {
  const startMs = cycleStart ? Date.parse(cycleStart) : Number.NaN
  const startDate = Number.isFinite(startMs) ? new Date(startMs).toISOString().slice(0, 10) : null
  return days.reduce((acc, day) => {
    if (startDate && day.date.slice(0, 10) < startDate)
      return acc
    acc.mau += day.mau
    acc.build_time_seconds += day.build_time_seconds
    return acc
  }, { mau: 0, build_time_seconds: 0 })
}

export const useMainStore = defineStore('main', () => {
  const auth = ref<User | undefined>()
  const authGeneration = ref(0)
  const path = ref('')
  const user = ref<Database['public']['Tables']['users']['Row']>()
  const plans = ref<Plan[]>([])
  const pendingPlans = shallowRef<{ promise: Promise<Plan[]>, background: boolean, retryOnEmpty?: boolean }>()
  const totalStats = ref<TotalStats>({
    mau: 0,
    storage: 0,
    bandwidth: 0,
    build_time_seconds: 0,
  })
  const bestPlan = ref<string>('')
  const statsTime = ref<{ next_run: string, last_run: string }>({
    next_run: '',
    last_run: '',
  })
  const isAdmin = ref<boolean>(false)
  let platformAdminStatusGeneration = -1
  let platformAdminStatusEpoch = 0
  let platformAdminStatusRequest: { epoch: number, generation: number, promise: Promise<boolean> } | undefined
  const dashboard = ref<AppUsageGlobal[]>([])
  const dashboardOrgId = ref<string | null>(null)
  const dashboardPlanOrgId = ref<string | null>(null)
  // Replace the whole snapshot on refresh so the app table doesn't track each daily row.
  const dashboardByapp = shallowRef<readonly Readonly<AppUsageByApp>[]>([])
  const totalDevices = ref<number>(0)
  const dashboardFetched = ref<boolean>(false)
  const initialLoad = createResettableDeferred<boolean>()
  let dashboardLoadId = 0
  let dashboardRequest: { orgId: string, start: string, end: string, planFitKey: string, generation: number, promise: Promise<void> } | undefined

  const totalDownload = ref<number>(0)

  const invalidatePlatformAdminStatus = () => {
    platformAdminStatusEpoch += 1
    platformAdminStatusGeneration = -1
    platformAdminStatusRequest = undefined
    isAdmin.value = false
  }

  const resolvePlatformAdminStatus = async (startedRequest?: Promise<boolean>) => {
    const generation = authGeneration.value
    const epoch = platformAdminStatusEpoch
    if (platformAdminStatusGeneration === generation)
      return isAdmin.value
    if (platformAdminStatusRequest?.generation === generation && platformAdminStatusRequest.epoch === epoch)
      return platformAdminStatusRequest.promise

    const promise: Promise<boolean> = (startedRequest ?? isPlatformAdmin())
      .then((status) => {
        if (authGeneration.value === generation && platformAdminStatusEpoch === epoch) {
          isAdmin.value = status
          platformAdminStatusGeneration = generation
          if (status)
            setWebsitePaidUserCookie(true)
        }
        return status
      })
      .finally(() => {
        if (platformAdminStatusRequest?.promise === promise)
          platformAdminStatusRequest = undefined
      })

    platformAdminStatusRequest = { epoch, generation, promise }
    return promise
  }

  const refreshPlatformAdminStatus = () => {
    invalidatePlatformAdminStatus()
    return resolvePlatformAdminStatus()
  }

  watch(auth, (next, previous) => {
    authGeneration.value += 1
    pendingPlans.value = undefined
    if (previous?.id !== next?.id) {
      plans.value = []
      clearOrgProblemOccurrencesCache()
      clearSimulatorSessions()
      dashboardFetched.value = false
      initialLoad.reset()
    }
    dashboardOrgId.value = null
    dashboardPlanOrgId.value = null
    bestPlan.value = ''
    invalidatePlatformAdminStatus()
  }, { flush: 'sync' })

  const logout = async () => {
    const capgo = useConsole()
    const config = getLocalConfig()
    const { error } = await capgo.auth.signOut()
    auth.value = undefined
    user.value = undefined
    isAdmin.value = false
    dashboardFetched.value = false
    initialLoad.reset()
    reset(config.apiHost)
    clearSpoof()
    clearImageCache()
    clearOrgProblemOccurrencesCache()
    if (error)
      console.error('Failed to log out', error)
  }

  const getTotalStats: () => TotalStats = () => {
    return dashboard.value.reduce((acc: TotalStats, cur: AppUsageGlobal) => {
      acc.mau += cur.mau
      acc.bandwidth += cur.bandwidth
      acc.build_time_seconds += cur.build_time_seconds
      return acc
    }, {
      mau: 0,
      bandwidth: 0,
      storage: 0,
      build_time_seconds: 0,
    })
  }

  const calculateMonthDay = (subscriptionStart: string | undefined) => {
    // Parse dates consistently using UTC day boundaries (dashboard stats are UTC-bucketed)
    const startDate = normalizeToUtcStartOfDay(subscriptionStart ? new Date(subscriptionStart) : new Date())
    const currentDate = normalizeToUtcStartOfDay()

    const daysInMonth = new Date(Date.UTC(currentDate.getUTCFullYear(), currentDate.getUTCMonth() + 1, 0)).getUTCDate()
    return (getDaysBetweenDates(startDate, currentDate) % daysInMonth || daysInMonth) - 1
  }

  /**
   * MAU (with extra MAU, like the backend) and build time limits of the org's
   * current plan; none when they cannot be loaded (usage is then not projected).
   */
  const currentPlanLimits = async (orgId: string) => {
    try {
      // Trial projections need an independent read if Apps pricing stalls or fails.
      const [planName, allPlans, extraMau] = await Promise.all([
        getCurrentPlanNameOrg(orgId),
        plans.value.length ? plans.value : getPlans(),
        getOrgExtraMau(orgId),
      ])
      const plan = allPlans.find(candidate => candidate.name === planName)
      return plan ? { mau: plan.mau + extraMau, build_time_unit: plan.build_time_unit } : undefined
    }
    catch {
      return undefined
    }
  }

  /**
   * `planFit` sizes the plan suggestion (see dashboardPlanFit): MAU and build time
   * count only the days from `cycleStart` (the range also covers the previous
   * cycle), then scale by `paceFactor` so a trial is sized for its whole cycle.
   *
   * `started` is an early request for this same org and range; if it failed, it is sent again.
   */
  const updateDashboard = async (currentOrgId: string, rangeStart?: string, rangeEnd?: string, planFit: DashboardPlanFit = {}, started?: ReturnType<typeof getAllDashboard>) => {
    const { start, end } = normalizeDashboardDateRange(rangeStart, rangeEnd)
    const generation = authGeneration.value
    // A request sized for other billing inputs (a trial that just started paying) is not reused.
    const planFitKey = `${planFit.cycleStart ?? ''}|${planFit.paceFactor ?? 1}`
    if (dashboardRequest?.orgId === currentOrgId && dashboardRequest.start === start && dashboardRequest.end === end && dashboardRequest.planFitKey === planFitKey && dashboardRequest.generation === generation)
      return dashboardRequest.promise

    initialLoad.resetIfRejected()

    if (dashboardOrgId.value !== currentOrgId)
      bestPlan.value = ''
    dashboardPlanOrgId.value = null
    const loadId = ++dashboardLoadId
    const isCurrent = () => loadId === dashboardLoadId && generation === authGeneration.value
    const request = (async () => {
      try {
        const startedRes = started && await started.catch(() => undefined)
        if (!isCurrent())
          return
        const dashboardRes = startedRes ?? await getAllDashboard(currentOrgId, start, end)
        if (!isCurrent())
          return
        dashboardOrgId.value = currentOrgId
        dashboard.value = dashboardRes.global
        dashboardByapp.value = dashboardRes.byApp

        const monthDay = calculateMonthDay(start)
        totalDevices.value = dashboard.value[monthDay]?.mau ?? 0
        totalDownload.value = dashboard.value[monthDay]?.get ?? 0

        // Storage is billed in GB-hours: plan fit uses the average stored over the range
        // (byte-hours / hours), like get_total_metrics does for the billing cycle.
        const storageByteHours = dashboard.value.reduce((acc, cur) => acc + (cur.storage_byte_hours ?? 0), 0)
        totalStats.value = { ...getTotalStats(), storage: billableStorageBytes(storageByteHours, start, end) }

        const cycleUsage = planUsageInCycle(dashboard.value, planFit.cycleStart)
        const paceFactor = planFit.paceFactor ?? 1
        // Only metrics near or over the current plan's limit are projected (see atCyclePace).
        const limits = paceFactor > 1 ? await currentPlanLimits(currentOrgId) : undefined
        if (!isCurrent())
          return
        const plan = await findBestPlan({
          mau: atCyclePace(cycleUsage.mau, paceFactor, limits?.mau),
          storage: totalStats.value.storage,
          build_time_unit: atCyclePace(cycleUsage.build_time_seconds, paceFactor, limits?.build_time_unit),
        })
        if (!isCurrent())
          return
        bestPlan.value = plan
        dashboardPlanOrgId.value = currentOrgId
        dashboardFetched.value = true
        initialLoad.resolve(true)
      }
      catch (error) {
        if (!isCurrent())
          return
        initialLoad.reject(error)
        throw error
      }
    })().finally(() => {
      if (dashboardRequest?.promise === request)
        dashboardRequest = undefined
    })

    dashboardRequest = { orgId: currentOrgId, start, end, planFitKey, generation, promise: request }
    return request
  }

  const filterDashboard = (appId: string) => {
    return dashboardByapp.value.filter(d => d.app_id === appId)
  }

  const getTotalStatsByApp = async (appId: string, subscriptionStart?: string) => {
    const monthDay = calculateMonthDay(subscriptionStart)
    const appData = dashboardByapp.value.filter(d => d.app_id === appId)
    return appData[monthDay]?.get ?? 0
  }
  const getTotalMauByApp = async (appId: string, subscriptionStart?: string) => {
    // Get the app's dashboard data
    const appData = dashboardByapp.value.filter(d => d.app_id === appId)

    // Calculate how many days into the billing cycle we are
    const startDate = normalizeToUtcStartOfDay(subscriptionStart ? new Date(subscriptionStart) : new Date())
    const currentDate = normalizeToUtcStartOfDay()

    // Calculate days in billing cycle
    const daysInBillingCycle = Math.floor((currentDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24)) + 1

    // Accumulate only the MAU values within the current billing cycle
    let totalMau = 0
    const dataLength = Math.min(daysInBillingCycle, appData.length)
    for (let i = 0; i < dataLength; i++) {
      if (appData[i]?.mau !== undefined) {
        totalMau += appData[i].mau
      }
    }
    return totalMau
  }

  const awaitInitialLoad = () => {
    return initialLoad.awaitCurrent()
  }

  return {
    auth,
    authGeneration,
    statsTime,
    plans,
    pendingPlans,
    isAdmin,
    invalidatePlatformAdminStatus,
    refreshPlatformAdminStatus,
    resolvePlatformAdminStatus,
    totalStats,
    bestPlan,
    totalDevices,
    totalDownload,
    dashboardFetched,
    updateDashboard,
    filterDashboard,
    dashboard,
    dashboardOrgId,
    dashboardPlanOrgId,
    awaitInitialLoad,
    dashboardByapp,
    getTotalMauByApp,
    getTotalStatsByApp,
    user,
    path,
    logout,
  }
})

if (import.meta.hot)
  import.meta.hot.accept(acceptHMRUpdate(useMainStore, import.meta.hot))
