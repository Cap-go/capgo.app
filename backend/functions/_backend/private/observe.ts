import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { ObservePeriodDays, ObserveSort, ObserveView } from '../utils/observeQuery.ts'
import { Hono } from 'hono/tiny'
import { z } from 'zod'
import { Constants } from '../utils/supabase.types.ts'
import { explainDiagnostic } from '../utils/diagnostics.ts'
import { issueActions, nativeObserveActions, readNativeObserveStats } from './native_observe_stats.ts'
import { parseBody, simpleError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_middleware.ts'
import { cloudlog } from '../utils/logging.ts'
import {
  buildObserveFindings,
  buildObserveHandoffPrompt,
  describeObserveSampleScan,
  extractRoute,
  groupObserveRoutes,
  isObserveView,
  normalizeObserveDays,
  normalizeObserveLimit,
  normalizeObserveSort,
  OBSERVE_AGENT_INSTRUCTIONS,
  OBSERVE_NAV_CONTRACT,
  OBSERVE_SAMPLE_SCAN_LIMIT,
  sortObserveSamples,
  toObserveSample,
} from '../utils/observeQuery.ts'
import { appIdSchema, deviceIdSchema, hasUnsafeQueryText, safeQueryTextSchema, statsActionSchema } from '../utils/privateAnalyticsValidation.ts'
import { checkPermission } from '../utils/rbac.ts'
import { safeParseSchema } from '../utils/schema_validation.ts'
import { getRollingStatsPeriod } from '../utils/statsPeriod.ts'
import { readStats, readStatsInsights } from '../utils/stats.ts'

import { readReleaseLive } from './release_live.ts'
import { defaultInsightActions } from './stats.ts'
import { orgBillingGate } from '../utils/org_billing_gate.ts'

const observeBodySchema = z.object({
  appId: appIdSchema.optional(),
  app_id: appIdSchema.optional(),
  view: z.string().optional(),
  source: z.enum(['native', 'updater', 'all']).optional(),
  channelId: z.number().int().positive().optional(),
  days: z.number().optional(),
  action: statsActionSchema.optional(),
  deviceId: deviceIdSchema.optional(),
  versionName: safeQueryTextSchema.optional(),
  sort: z.string().optional(),
  limit: z.number().optional(),
})

const defaultMetricActions = [
  'app_launch_ready',
  'app_launch_timeout',
  'webview_page_loaded',
  'webview_dom_content_loaded',
  'app_nav',
] as const

function resolveAppId(body: { appId?: string, app_id?: string }) {
  return body.appId || body.app_id || ''
}

function periodForDays(days: number) {
  const period = getRollingStatsPeriod(days)
  return {
    requested_days: days,
    start: period.start,
    end: period.endInclusive,
    end_exclusive: period.endExclusive,
    labels: period.labels,
  }
}

async function loadSamples(
  c: Context<MiddlewareKeyVariables>,
  input: {
    appId: string
    start: string
    endExclusive: string
    actions?: string[]
    deviceId?: string
    versionName?: string
    sort: ObserveSort
    limit: number
  },
) {
  const scanLimit = input.sort === 'slowest' || input.sort === 'fastest'
    ? OBSERVE_SAMPLE_SCAN_LIMIT
    : Math.min(OBSERVE_SAMPLE_SCAN_LIMIT, Math.max(input.limit * 10, 100))
  const rows = await readStats(c, {
    app_id: input.appId,
    start_date: input.start,
    end_date: input.endExclusive,
    actions: input.actions,
    deviceIds: input.deviceId ? [input.deviceId] : undefined,
    version_name: input.versionName,
    order: [{ key: 'created_at', sortable: input.sort === 'oldest' ? 'asc' : 'desc' }],
    limit: scanLimit,
  }) as Array<{
    device_id?: string
    action?: string
    version_name?: string
    created_at?: string
    metadata?: Record<string, string> | string | null
  }>

  const samples = sortObserveSamples(rows.map(toObserveSample), input.sort)
  return {
    samples: samples.slice(0, input.limit),
    sample_scan: describeObserveSampleScan(rows.length, scanLimit, input.sort),
  }
}

function sampleActionsForView(view: ObserveView, action?: string, source?: 'native' | 'updater' | 'all') {
  if (action)
    return [action]
  if (view === 'errors') {
    const updaterIssues = [...new Set([...defaultInsightActions, ...Constants.public.Enums.stats_action.filter(action => !nativeObserveActions.some(native => native === action) && explainDiagnostic(action).classification === 'error')])]
    return source === 'native' ? [...issueActions] : source === 'updater' ? updaterIssues : [...issueActions, ...updaterIssues]
  }
  if (view === 'logs' || view === 'device')
    return source === 'native' ? [...nativeObserveActions] : source === 'updater' ? Constants.public.Enums.stats_action.filter(action => !nativeObserveActions.some(native => native === action)) : undefined
  if (view === 'routes')
    return ['app_nav', 'webview_page_loaded', 'webview_dom_content_loaded']
  return [...defaultMetricActions]
}

function deviceTimelineNext(deviceId?: string) {
  return deviceId
    ? { view: 'device' as const, deviceId }
    : { view: 'summary' as const }
}

async function respondSummaryOrVersions(
  c: Context<MiddlewareKeyVariables>,
  input: { appId: string, days: ObservePeriodDays, view: 'summary' | 'versions' },
) {
  const stats = await readNativeObserveStats(c, input.appId, input.days, 'version')
  if (input.view === 'versions') {
    return c.json({
      view: input.view,
      app_id: input.appId,
      period: stats.period,
      versions: stats.versions,
      releaseMarkers: stats.releaseMarkers,
      agent_instructions: OBSERVE_AGENT_INSTRUCTIONS,
    })
  }

  const findings = buildObserveFindings({
    overview: stats.overview,
    actionBreakdown: stats.actionBreakdown,
    versions: stats.versions,
  })
  return c.json({
    view: input.view,
    app_id: input.appId,
    period: stats.period,
    overview: stats.overview,
    actionBreakdown: stats.actionBreakdown.slice(0, 15),
    versions: stats.versions.slice(0, 12),
    releaseMarkers: stats.releaseMarkers,
    findings,
    handoff_prompt: buildObserveHandoffPrompt({
      appId: input.appId,
      days: input.days,
      overview: stats.overview,
      findings,
    }),
    agent_instructions: OBSERVE_AGENT_INSTRUCTIONS,
    nav_contract: OBSERVE_NAV_CONTRACT,
  })
}

async function respondEvents(
  c: Context<MiddlewareKeyVariables>,
  input: { appId: string, period: ReturnType<typeof periodForDays>, action?: string, versionName?: string },
) {
  const actions = input.action ? [input.action] : [...nativeObserveActions]
  const insights = await readStatsInsights(c, {
    app_id: input.appId,
    start_date: input.period.start,
    end_date: input.period.end_exclusive,
    actions,
    version_name: input.versionName,
  })
  return c.json({
    view: 'events' as const,
    app_id: input.appId,
    period: input.period,
    ...insights,
    diagnostics: insights.actions.map(row => ({ action: row.action, ...explainDiagnostic(row.action) })),
    agent_instructions: OBSERVE_AGENT_INSTRUCTIONS,
    next: deviceTimelineNext(insights.actions[0]?.latest_device_id),
  })
}

async function respondSampleView(
  c: Context<MiddlewareKeyVariables>,
  input: {
    appId: string
    view: ObserveView
    source?: 'native' | 'updater' | 'all'
    period: ReturnType<typeof periodForDays>
    action?: string
    deviceId?: string
    versionName?: string
    sort: ObserveSort
    limit: number
  },
) {
  const loaded = await loadSamples(c, {
    appId: input.appId,
    start: input.period.start,
    endExclusive: input.period.end_exclusive,
    actions: sampleActionsForView(input.view, input.action, input.source),
    deviceId: input.deviceId,
    versionName: input.versionName,
    sort: input.view === 'device' ? 'oldest' : input.sort,
    limit: input.view === 'device' ? Math.min(200, Math.max(input.limit, 50)) : input.limit,
  })
  const { sample_scan } = loaded
  const samples = loaded.samples.map(sample => ({ ...sample, diagnostic: explainDiagnostic(sample.action, sample.metadata) }))

  if (input.view === 'errors') {
    const insights = await readStatsInsights(c, {
      app_id: input.appId, start_date: input.period.start, end_date: input.period.end_exclusive,
      actions: sampleActionsForView('errors', input.action, input.source),
      version_name: input.versionName,
    })
    return c.json({
      view: input.view, app_id: input.appId, period: input.period, ...insights, samples, sample_scan,
      aggregate_scope: { app_id: input.appId, version_name: input.versionName ?? null, device_filter_applied: false, metadata_policy_filter_applied: false },
      aggregate_caveat: 'Totals are grouped by action. backend_refusal can include policy-coded metadata; inspect sample diagnostics before treating these totals as confirmed failures.',
      diagnostics: insights.actions.map(row => ({ action: row.action, ...explainDiagnostic(row.action) })),
      agent_instructions: OBSERVE_AGENT_INSTRUCTIONS,
    })
  }

  if (input.view === 'routes') {
    return c.json({
      view: input.view,
      app_id: input.appId,
      period: input.period,
      routes: groupObserveRoutes(samples),
      samples: samples.filter(sample => extractRoute(sample.metadata)).slice(0, input.limit),
      sample_scan,
      nav_contract: OBSERVE_NAV_CONTRACT,
      agent_instructions: OBSERVE_AGENT_INSTRUCTIONS,
    })
  }

  if (input.view === 'device') {
    return c.json({
      view: input.view,
      app_id: input.appId,
      device_id: input.deviceId,
      period: input.period,
      events: samples,
      sample_scan,
      agent_instructions: 'This device timeline is the session substitute. Read events in created_at order to see launch, WebView, crashes, and navigations.',
    })
  }

  return c.json({
    view: input.view,
    app_id: input.appId,
    period: input.period,
    samples,
    sample_scan,
    agent_instructions: OBSERVE_AGENT_INSTRUCTIONS,
    next: deviceTimelineNext(samples[0]?.device_id),
  })
}

// Mounted under createHono('private') in private/index.ts. Do not wrap this
// sub-app with createHono: that would double middleware.
export const app = new Hono<MiddlewareKeyVariables>()

// Paywall (no-op without Stripe).
const billingGate = orgBillingGate({ fields: { appKeys: ['appId', 'app_id'] } })

app.use('*', useCors)

app.post('/', middlewareAuth(), billingGate, async (c) => {
  const bodyRaw = await parseBody<Record<string, unknown>>(c)
  const parsed = safeParseSchema(observeBodySchema, bodyRaw)
  if (!parsed.success)
    throw simpleError('invalid_body', 'Invalid body', { error: parsed.error })

  const body = parsed.data
  const appId = resolveAppId(body)
  if (!appId || hasUnsafeQueryText(appId) || hasUnsafeQueryText(body.versionName))
    throw simpleError('missing_params', 'appId is required')

  const viewValue = body.view ?? 'summary'
  if (!isObserveView(viewValue))
    throw simpleError('invalid_view', 'view must be summary, metrics, events, device, versions, routes, logs, errors, or release')
  const view: ObserveView = viewValue

  const days = normalizeObserveDays(body.days)
  if (!days)
    throw simpleError('invalid_days', 'days must be one of 1, 3, 7, or 30')

  const sort = normalizeObserveSort(body.sort)
  const limit = normalizeObserveLimit(body.limit)
  const action = body.action
  const deviceId = body.deviceId
  const versionName = body.versionName?.trim() || undefined

  if (view === 'device' && !deviceId)
    throw simpleError('missing_params', 'deviceId is required for view=device')

  // Agents often send every optional field on every view. Drop the ones this view does not use
  // instead of failing the call, and say so in ignored_params so the agent can correct itself.
  const ignored: string[] = []
  if ((view === 'summary' || view === 'versions') && versionName)
    ignored.push('versionName')
  if (view !== 'release' && body.channelId !== undefined)
    ignored.push('channelId')
  if (body.source && !['logs', 'errors', 'device'].includes(view))
    ignored.push('source')
  if (view === 'release' && body.days !== undefined)
    ignored.push('days')
  if (['release', 'summary', 'versions'].includes(view) && body.action !== undefined)
    ignored.push('action')
  if (['release', 'summary', 'versions', 'events'].includes(view) && deviceId !== undefined)
    ignored.push('deviceId')
  const source = ignored.includes('source') ? undefined : body.source
  const withIgnored = async (res: Response) => ignored.length
    ? c.json({ ...(await res.json() as Record<string, unknown>), ignored_params: ignored })
    : res

  if (!(await checkPermission(c, 'app.read', { appId })))
    throw simpleError('app_access_denied', 'You can\'t access this app', { app_id: appId })

  cloudlog({ requestId: c.get('requestId'), message: 'post private/observe body', body: { appId, view, days, action, deviceId, versionName, sort, limit, ignored } })

  if (!['summary', 'events', 'versions', 'release'].includes(view) && !(await checkPermission(c, 'app.read_logs', { appId })))
    throw simpleError('app_access_denied', 'You cannot read logs for this app')

  if (view === 'release') {
    const release = await readReleaseLive(c, appId, body.channelId, versionName)
    return withIgnored(c.json({ view, app_id: appId, ...release, poll_after_seconds: 60,
      agent_instructions: 'Activity can lag by about a minute; adoption is cached for five minutes. Null rates mean no data, not success. Compare rollout reach with its target and fallback before suggesting a rollback.',
      diagnostics: 'failures' in release ? release.failures.map(row => ({ ...row, ...explainDiagnostic(row.action) })) : [],
    }))
  }

  const period = periodForDays(days)
  if (view === 'summary' || view === 'versions')
    return withIgnored(await respondSummaryOrVersions(c, { appId, days, view }))
  if (view === 'events')
    return withIgnored(await respondEvents(c, { appId, period, action, versionName }))
  return withIgnored(await respondSampleView(c, { appId, view, period, action, deviceId, versionName, sort: body.sort ? sort : (view === 'logs' || view === 'errors') ? 'newest' : sort, limit, source }))
})
