import { devices, type Page } from '@playwright/test'
import process from 'node:process'
import { APP_ONBOARDING_OTA_V1_STEP_IDS } from '../src/services/appOnboarding'
import { BUILDER_STEP_IDS } from '../src/services/builderOnboardingChecklist'
import { consoleQueryFromResponse, consoleQueryJson, consoleQueryMethod, consoleQueryPayload, consoleQueryRows, fetchConsoleQuery, forwardConsoleQuery, routeConsoleQuery } from './support/consoleQuery'


async function dismissRemindMeLater(page: Page) {
  const remindLater = page.getByRole('button', { name: 'Remind me later', exact: true })
  if (await remindLater.isVisible().catch(() => false))
    await remindLater.click()
}

async function prepareSecurityUpdatesNotificationsSection(page: Page, viewport: { width: number, height: number }) {
  await page.setViewportSize(viewport)
  await dismissRemindMeLater(page)
  const section = page.locator('#security-updates-email')
  if (process.env.VISUAL_DIFF_PHASE === 'after') {
    await section.waitFor({ state: 'visible', timeout: 120_000 })
    await section.scrollIntoViewIfNeeded()
  }
  else if (await section.isVisible().catch(() => false)) {
    await section.scrollIntoViewIfNeeded()
  }
}

async function prepareSecurityUpdatesObserveTab(page: Page, viewport: { width: number, height: number }) {
  await page.setViewportSize(viewport)
  await dismissRemindMeLater(page)
  const breadcrumbSubpageTrigger = page.locator('[data-test="breadcrumb-app-subpage"]')
  const legacyMobileSubNavTrigger = page.locator('[data-test="app-section-subnav"] [data-test="section-subnav-trigger"]')
  if (viewport.width < 1024 && await breadcrumbSubpageTrigger.isVisible().catch(() => false)) {
    await breadcrumbSubpageTrigger.click()
    await page.locator('[data-test="breadcrumb-dropdown-menu"]').waitFor({ state: 'visible', timeout: 15_000 })
  }
  else if (await legacyMobileSubNavTrigger.isVisible().catch(() => false)) {
    await legacyMobileSubNavTrigger.click()
    await page.locator('[data-test="section-subnav-menu"]').waitFor({ state: 'visible', timeout: 15_000 })
  }
  const securityTab = page.getByRole('menuitem', { name: /security updates/i }).or(page.getByRole('link', { name: /security updates/i })).or(page.getByRole('button', { name: /security updates/i })).first()
  if (await securityTab.isVisible().catch(() => false)) {
    await securityTab.scrollIntoViewIfNeeded()
    await securityTab.click()
    await page.locator('[data-testid="security-updates-feed"]').waitFor({ state: 'visible', timeout: 120_000 })
    await page.locator('[data-testid="security-advisory-match-card"]').first().waitFor({ state: 'visible', timeout: 120_000 })
  }
}

async function prepareSecurityUpdatesEmailPreferences(page: Page, viewport: { width: number, height: number }) {
  await page.setViewportSize(viewport)
  const section = page.locator('#security-updates-email-public')
  if (process.env.VISUAL_DIFF_PHASE === 'after') {
    await section.waitFor({ state: 'visible', timeout: 120_000 })
    await section.scrollIntoViewIfNeeded()
  }
  else if (await section.isVisible().catch(() => false)) {
    await section.scrollIntoViewIfNeeded()
  }
}

async function prepareIncompatibleAlertSection(page: Page, viewport: { width: number, height: number }) {
  await page.setViewportSize(viewport)
  await dismissRemindMeLater(page)
  const target = page.locator('#bundle-incompatible-alert')
  try {
    await target.waitFor({ state: 'visible', timeout: process.env.VISUAL_DIFF_PHASE === 'after' ? 120_000 : 15_000 })
    await target.evaluate(element => element.scrollIntoView({ block: 'center' }))
  }
  catch (error) {
    if (process.env.VISUAL_DIFF_PHASE === 'after' || !(error instanceof Error) || error.name !== 'TimeoutError')
      throw error
  }
}

export interface VisualDiffRoute {
  slug: string
  path: string
  /** When true, logs in as test@capgo.app before visiting the route. */
  auth?: boolean
  /** Override default visual-diff login credentials. */
  authCredentials?: { email: string, password: string }
  /**
   * Keep global console popups (the support usernames prompt and legacy channel_self notice)
   * eligible after login and never auto-dismiss them, for routes that assert no popup opens
   * on top of them.
   */
  keepSupportPrompt?: boolean
  /** Install deterministic fixtures before login or route navigation starts. */
  beforeNavigate?: (page: Page) => Promise<void>
  /** Optional deterministic UI setup before the screenshot is captured. */
  prepare?: (page: Page) => Promise<void>
  /**
   * Other pages the capture can end on through in-app navigation (router.replace in a
   * component), which scripts/visual-diff-plan.ts cannot see. The report job fails when a capture
   * ends on a page that is neither declared here nor reached through `path` or a goto call.
   */
  rendersPaths?: string[]
}

async function prepareOrgWebhooksMcpScreenshot(
  page: Page,
  viewport: { width: number, height: number },
  mobile = false,
) {
  await page.setViewportSize(viewport)
  if (mobile) {
    const iphone = devices['iPhone 13']
    await page.evaluate((ua) => {
      Object.defineProperty(navigator, 'userAgent', { get: () => ua })
    }, iphone.userAgent)
  }
  await page.goto('/settings/organization/webhooks/')
  await page.getByRole('heading', { name: 'Webhooks', exact: true }).waitFor({ timeout: 120_000 })
  await page.locator('.py-12 .w-8.h-8').waitFor({ state: 'detached', timeout: 120_000 }).catch(() => {})
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {})
  if (process.env.VISUAL_DIFF_PHASE === 'after') {
    await page.getByText('MCP', { exact: true }).first().waitFor({ state: 'visible', timeout: 120_000 })
  }
}

async function prepareProfileGoalScreenshot(page: Page, completed = false) {
  let profile: Record<string, unknown> | undefined
  await routeConsoleQuery(page, 'get_orgs_v7', route => route.fulfill(consoleQueryJson([])))
  await routeConsoleQuery(page, 'users', async (route, query) => {
    // Welcome persists a draft before opening About you. Keep those writes local
    // instead of returning an empty conditional-update result or altering seed data.
    const method = consoleQueryMethod(query)
    if (method === 'PATCH' && profile) {
      Object.assign(profile, consoleQueryPayload(query))
      return route.fulfill(consoleQueryJson(consoleQueryRows(query, [profile])))
    }
    if (method !== 'GET')
      return route.fulfill(consoleQueryJson(consoleQueryRows(query, [])))
    if (profile)
      return route.fulfill(consoleQueryJson(consoleQueryRows(query, [profile])))
    const response = await fetchConsoleQuery(route)
    const json = await response.json() as { data?: unknown }
    const row = Array.isArray(json.data) ? json.data[0] : json.data
    if (!row)
      throw new Error('The visual profile fixture requires an existing test user')
    profile = {
      ...row,
      first_name: completed ? 'Example' : '',
      last_name: completed ? 'User' : '',
      onboarding: {
        setup_mode: 'manual',
        version: 6,
        ...(completed ? { profile_completed_at: '2026-10-20T11:00:00.000Z', org_name: 'Example Company' } : {}),
      },
    }
    await route.fulfill(consoleQueryJson(consoleQueryRows(query, [profile])))
  })
  // The first load can redirect to an active getting-started flow from earlier routes, so open /onboarding/app again.
  await page.goto('/onboarding/app')
  const welcome = page.locator('[data-test="onboarding-welcome-continue"]')
  const goal = page.locator('[data-test="onboarding-intent-ota"]')
  const name = page.locator('[data-test="onboarding-name-step"]')
  await welcome.or(goal).or(name).waitFor()
  if (await name.isVisible())
    return
  if (await welcome.isVisible())
    await welcome.click()
  await name.or(goal).waitFor()
  if (await name.isVisible())
    return
  await goal.click()
}

async function prepareProfileResumeScreenshot(page: Page) {
  await prepareProfileGoalScreenshot(page)
  const firstName = page.locator('[data-test="onboarding-first-name"]')
  // The base branch can still show Your goal without a separate name page.
  if (!await firstName.isVisible())
    return
  const saved = page.waitForResponse((response) => {
    const query = consoleQueryFromResponse(response)
    return !!query && query.name === 'users' && consoleQueryMethod(query) === 'PATCH'
      && consoleQueryPayload(query)?.onboarding?.profile_draft?.first_name === 'Example'
  })
  await firstName.fill('Example')
  await saved
  await page.reload()
  await page.locator('[data-test="onboarding-name-step"]').or(page.locator('[data-test="onboarding-resume-continue"]')).waitFor()
}

async function prepareAiOnboardingScreenshot(page: Page, setupMode: 'ai' | 'invite' | null) {
  await routeConsoleQuery(page, 'users', async (route, query) => {
    if (consoleQueryMethod(query) !== 'GET')
      return route.fulfill(consoleQueryJson(consoleQueryRows(query, [])))
    const onboarding = { profile_completed_at: '2026-10-20T10:00:00.000Z', org_name: 'Example Company', ...(setupMode ? { setup_mode: setupMode } : {}) }
    await forwardConsoleQuery(route, (row: any) => ({ ...row, first_name: 'Example', last_name: 'User', onboarding }))
  })
  // The first load can redirect to an active getting-started flow from earlier routes, so open /onboarding/app again.
  await page.goto('/onboarding/app')
  await page.locator(setupMode ? '[data-test="onboarding-ai-plan"]' : '[data-test="onboarding-setup-mode"]').waitFor()
  if (setupMode) {
    await page.locator('[data-test="onboarding-ai-plan-option"]').nth(1).click()
    await page.locator('[data-test="onboarding-ai-org-name"]').or(page.locator('[data-test="onboarding-company-name-summary"]')).scrollIntoViewIfNeeded()
  }
}

const nativeObserveDays = ['2026-09-24', '2026-09-25', '2026-09-26', '2026-09-27', '2026-09-28', '2026-09-29', '2026-09-30']

const nativeObserveActionRows: Array<[string, number, number, number | null, number | null, number | null, boolean]> = [
  ['app_launch_ready', 18420, 5120, 820, 1650, 3100, false],
  ['webview_page_loaded', 18110, 5080, 540, 1180, 2400, false],
  ['webview_render_process_gone', 412, 301, null, null, null, true],
  ['webview_content_process_terminated', 268, 190, null, null, null, true],
  ['webview_javascript_error', 197, 88, null, null, null, true],
  ['app_memory_warning', 143, 120, null, null, null, true],
  ['webview_resource_error', 61, 40, null, null, null, true],
  ['app_killed_low_memory', 38, 35, null, null, null, true],
  ['app_crash', 9, 7, null, null, null, true],
  ['app_launch_timeout', 4, 4, null, null, null, true],
]

async function mockNativeObserveStats(page: Page) {
  const emptySeries = nativeObserveDays.map(() => null)
  await page.route('**/private/update_delivery_stats', route => route.fulfill({
    json: {
      scope: 'app',
      labels: nativeObserveDays,
      period: { requested_days: 7, actual_days: 7, start: '2026-09-24T00:00:00.000Z', end: '2026-09-30T23:59:59.999Z' },
      overview: { samples: 0, devices: null, p50_ms: null, p75_ms: null, p95_ms: null, p99_ms: null },
      daily: { samples: nativeObserveDays.map(() => 0), p50_ms: emptySeries, p75_ms: emptySeries, p95_ms: emptySeries, p99_ms: emptySeries },
    },
  }))
  await page.route('**/private/native_observe_stats', route => route.fulfill({
    json: {
      labels: nativeObserveDays,
      period: { requested_days: 7, actual_days: 7, start: '2026-09-24T00:00:00.000Z', end: '2026-09-30T23:59:59.999Z' },
      overview: {
        total_events: 37662,
        total_devices: 5230,
        issue_count: 1132,
        affected_devices: 612,
        issue_free_rate: 88.3,
        launch_timeout_count: 4,
        launch_p50_ms: 820,
        launch_p90_ms: 1650,
        webview_load_p50_ms: 540,
        webview_load_p90_ms: 1180,
      },
      daily: {
        total_events: [5200, 5310, 5402, 5388, 5290, 5460, 5612],
        issue_events: [150, 162, 171, 158, 149, 166, 176],
        launches: [2540, 2600, 2650, 2630, 2590, 2680, 2730],
        webview_loads: [2500, 2570, 2610, 2590, 2560, 2620, 2660],
        launch_p50_ms: [810, 830, 820, 800, 815, 825, 840],
        launch_p90_ms: [1600, 1680, 1640, 1620, 1650, 1670, 1690],
        webview_load_p50_ms: [530, 540, 550, 535, 545, 540, 548],
        webview_load_p90_ms: [1150, 1190, 1170, 1160, 1185, 1180, 1200],
      },
      actionBreakdown: nativeObserveActionRows.map(([action, events, devices, p50, p90, p99, isIssue]) => ({
        action,
        events,
        devices,
        p50_ms: p50,
        p90_ms: p90,
        p99_ms: p99,
        is_issue: isIssue,
      })),
      version_group: 'version',
      versions: [
        { version_name: '2.4.1', platform: null, channel_name: null, events: 21400, devices: 3100, issue_count: 610, affected_devices: 340, issue_free_rate: 89, launch_p90_ms: 1620, webview_load_p90_ms: 1150 },
        { version_name: '2.4.0', platform: null, channel_name: null, events: 16262, devices: 2130, issue_count: 522, affected_devices: 272, issue_free_rate: 87.2, launch_p90_ms: 1690, webview_load_p90_ms: 1210 },
      ],
      releaseMarkers: [
        { version_name: '2.4.1', channel_name: 'production', deployed_at: '2026-09-27T10:00:00.000Z' },
      ],
    },
  }))
}

const updaterInsightDays = ['2026-09-24', '2026-09-25', '2026-09-26', '2026-09-27', '2026-09-28', '2026-09-29', '2026-09-30']

// Mix of updater failures and native signals. The mock honours the `actions`
// filter in the request, like the real endpoint does.
const updaterInsightActionRows: Array<[string, number, number, number]> = [
  ['webview_render_process_gone', 412, 301, 3],
  ['download_fail', 286, 204, 4],
  ['webview_javascript_error', 197, 88, 2],
  ['app_killed_low_memory', 38, 35, 2],
  ['update_fail', 24, 21, 2],
  ['unzip_fail', 17, 15, 2],
  ['insufficient_disk_space', 11, 9, 2],
  ['checksum_fail', 6, 5, 1],
  ['app_crash', 9, 7, 1],
]

async function mockUpdaterInsights(page: Page) {
  await page.route('**/private/stats/insights', async (route) => {
    const body = route.request().postDataJSON() as { actions?: string[] } | null
    const allowed = body?.actions?.length ? new Set(body.actions) : null
    const rows = updaterInsightActionRows.filter(([action]) => !allowed || allowed.has(action))
    const total = rows.reduce((sum, [, events]) => sum + events, 0)
    const devices = rows.reduce((sum, [, , deviceCount]) => sum + deviceCount, 0)
    const weights = [0.12, 0.13, 0.14, 0.18, 0.15, 0.14, 0.14]
    await route.fulfill({
      json: {
        summary: { total, device_count: devices, action_count: rows.length },
        actions: rows.map(([action, events, deviceCount, versionCount]) => ({
          action,
          total: events,
          device_count: deviceCount,
          version_count: versionCount,
          first_seen: '2026-09-24T08:12:00.000Z',
          last_seen: '2026-09-30T17:40:00.000Z',
          latest_version_name: '2.4.1',
          latest_device_id: '00000000-0000-4000-8000-000000000001',
        })),
        daily: rows.flatMap(([action, events]) => updaterInsightDays.map((date, index) => ({
          date,
          action,
          total: Math.round(events * weights[index]),
        }))),
        versions: rows.slice(0, 6).map(([action, events, deviceCount], index) => ({
          action,
          version_name: index % 2 ? '2.4.0' : '2.4.1',
          total: Math.round(events * 0.6),
          device_count: Math.round(deviceCount * 0.6),
          last_seen: '2026-09-30T17:40:00.000Z',
        })),
        devices: rows.slice(0, 5).map(([action, events], index) => ({
          action,
          device_id: `00000000-0000-4000-8000-00000000000${index + 1}`,
          total: Math.max(1, Math.round(events / 40)),
          version_name: '2.4.1',
          last_seen: '2026-09-30T17:40:00.000Z',
        })),
        period: {
          requested_days: 7,
          start: '2026-09-24T00:00:00.000Z',
          end: '2026-09-30T23:59:59.999Z',
          labels: updaterInsightDays,
        },
      },
    })
  })
}

// Shaped like a real production rollout: a normal trickle of download
// failures next to a healthy success rate.
const releaseLiveInstalls = [340, 550, 660, 630, 650, 660, 570, 560, 560, 530, 480, 520, 490, 740, 660, 610, 540, 500, 460, 460, 410, 390, 365, 360, 335, 365, 305, 305, 238, 245, 190, 170, 148, 146, 98, 98, 104, 88, 106, 110, 98, 164, 205, 270, 318, 318, 330, 375, 455, 475, 465, 520, 190]

const legacyCheckFailures = { excluded: 48242, plugin_versions: ['8.48.0', '8.51.16'], fixed_in: '8.53.0' }

async function mockReleaseLive(page: Page, legacy = false) {
  const bucketMs = 30 * 60_000
  const start = Date.parse('2026-10-01T13:30:00.000Z')
  const series = releaseLiveInstalls.map((install, index) => {
    const fail = Math.round(install * 0.03)
    return { ts: new Date(start + index * bucketMs).toISOString(), get: install + fail + 20, install, fail }
  })
  const install = series.reduce((sum, bucket) => sum + bucket.install, 0)
  const fail = series.reduce((sum, bucket) => sum + bucket.fail, 0)
  const get = series.reduce((sum, bucket) => sum + bucket.get, 0)
  const deployedAt = new Date(start).toISOString()
  const production = { id: 1, name: 'production', is_default: true }
  await page.route('**/private/release_live', route => route.fulfill({
    json: {
      release: { bundle_id: 1, version_name: '10.33.2', channel_id: 1, channel_name: 'production', deployed_at: deployedAt },
      window: { start: deployedAt, end: new Date(start + series.length * bucketMs).toISOString(), bucket_minutes: 30, truncated: false },
      totals: { get, install, fail, success_rate: Math.round((install / (install + fail)) * 1000) / 10 },
      adoption: { devices_on_release: 20001, total_devices: 189574, percent: 10.6 },
      failures: [
        { action: 'download_fail', count: Math.round(fail * 0.88) },
        { action: 'update_fail', count: fail - Math.round(fail * 0.88) },
      ],
      failed_devices: { total: 484, recovered: 15, stuck: 469 },
      series,
      channel: production,
      channels: [production, { id: 2, name: 'beta', is_default: false }],
      recent_deployments: [{ version_name: '10.33.2', channel_id: 1, channel_name: 'production', deployed_at: deployedAt }],
      legacy_check_failures: legacy ? legacyCheckFailures : null,
      generated_at: new Date().toISOString(),
    },
  }))
  if (!legacy)
    return
  const bundle = { version_name: '10.33.2', install, fail, success_rate: Math.round((install / (install + fail)) * 1000) / 10, timing: { samples: 0, p50_ms: null, p70_ms: null, p90_ms: null, p95_ms: null } }
  await page.route('**/private/bundle_install_stats', route => route.fulfill({
    json: {
      period: { requested_days: 7, actual_days: 7, start: deployedAt, end: new Date(start + series.length * bucketMs).toISOString() },
      bundles: [bundle],
      totals: { install, fail, success_rate: bundle.success_rate },
      legacy_check_failures: legacyCheckFailures,
      legacy_check_failures_by_bundle: [{ version_name: '10.33.2', excluded: legacyCheckFailures.excluded, plugin_versions: legacyCheckFailures.plugin_versions }],
    },
  }))
}

/**
 * Console pages captured for before/after visual diffs.
 * Add routes here when a PR touches a new screen reviewers should compare.
 */
function visualTrialPlan(scheduled: boolean) {
  return {
    planName: 'Solo',
    productId: 'prod_LQIregjtNduh4q',
    amount: 1400,
    currency: 'usd',
    interval: 'month',
    startsAt: '2026-10-30T00:00:00.000Z',
    scheduled,
  }
}

function visualTrialPlanOptions() {
  return [
    { productId: 'prod_LQIregjtNduh4q', planName: 'Solo', amount: 1400, currency: 'usd' },
    { productId: 'prod_LQIs1Yucml9ChU', planName: 'Maker', amount: 3900, currency: 'usd' },
    { productId: 'prod_LQIugvJcPrxhda', planName: 'Team', amount: 9900, currency: 'usd' },
  ]
}

async function prepareOrganizationCredits(page: Page) {
  await page.setViewportSize({ width: 1280, height: 1400 })
  await page.route('**/private/config', route => route.fulfill({ json: { stripeEnabled: true } }))
  await page.route('**/private/credits/quote', route => route.fulfill({ json: { currency: 'eur', unitAmount: 92, unitPrice: 0.92 } }))
  await page.route('**/private/credits/auto-top-up', route => route.fulfill({ json: {
    enabled: false, threshold: 10, monthlyLimit: 0, monthlyTotal: 0, hasPaymentMethod: true,
  } }))
  await page.reload()
  if (process.env.VISUAL_DIFF_PHASE === 'after')
    await page.getByText('Billed in EUR', { exact: false }).waitFor()
  await page.locator('[data-test="credits-add-button"], [data-test="credits-top-up-submit"]').first().waitFor()
}

/**
 * Centers the first of `texts` that renders. The after phase lists the new copy first and the
 * before phase falls back to the neighbouring section, so both captures show the same area.
 */
async function scrollToFirstText(page: Page, texts: Array<string | RegExp>) {
  for (const text of texts) {
    const target = (typeof text === 'string' ? page.getByText(text, { exact: true }) : page.getByText(text)).first()
    try {
      await target.waitFor({ state: 'visible', timeout: process.env.VISUAL_DIFF_PHASE === 'after' ? 60_000 : 15_000 })
    }
    catch {
      continue
    }
    await target.evaluate(element => element.scrollIntoView({ block: 'center' }))
    return
  }
}

async function prepareServingRegions(page: Page, width: number) {
  await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 })
  await dismissRemindMeLater(page)
  const controls = page.locator('[data-test="serving-regions"]')
  const target = process.env.VISUAL_DIFF_PHASE === 'after' || await controls.isVisible()
    ? controls
    : page.locator('input[name="block_provider_infra_requests"]')
  await target.waitFor({ state: 'visible', timeout: 120_000 })
  await target.evaluate(element => element.scrollIntoView({ block: 'center' }))
}

// Builds page with one succeeded iOS build (saved .ipa), one running and one failed build.
const BUILD_FIXTURES = [
  { id: '7c0d1b1e-0000-4000-8000-000000000003', app_id: 'com.demo.app', platform: 'android', build_mode: 'release', status: 'running', builder_job_id: 'job_running', last_error: null, created_at: '2026-11-17T09:40:00Z', updated_at: '2026-11-17T09:41:00Z', started_at: '2026-11-17T09:40:30Z', completed_at: null },
  { id: '7c0d1b1e-0000-4000-8000-000000000002', app_id: 'com.demo.app', platform: 'ios', build_mode: 'release', status: 'succeeded', builder_job_id: 'job_succeeded', last_error: null, created_at: '2026-11-17T09:00:00Z', updated_at: '2026-11-17T09:07:12Z', started_at: '2026-11-17T09:00:20Z', completed_at: '2026-11-17T09:07:12Z' },
  { id: '7c0d1b1e-0000-4000-8000-000000000001', app_id: 'com.demo.app', platform: 'android', build_mode: 'debug', status: 'failed', builder_job_id: 'job_failed', last_error: 'Gradle task assembleRelease failed: missing keystore password', created_at: '2026-11-16T15:00:00Z', updated_at: '2026-11-16T15:04:00Z', started_at: '2026-11-16T15:00:20Z', completed_at: '2026-11-16T15:04:00Z' },
]

// The build history table moved from the Builds overview to Builds > History.
// Builds > History holds the build table since the Builds overview shipped (#4425);
// /builds now lands on the overview. A base older than that (explicit --base or
// VISUAL_DIFF_BASE_REF) has no History route: it renders the catch-all 404 page
// there and keeps the table on /builds. Wait for either outcome instead of timing
// out, so a slow table on a newer revision never sends us to the overview.
async function openBuildHistory(page: Page) {
  await page.goto('/app/com.demo.app/builds/history')
  const table = page.locator('tr', { hasText: 'succeeded' }).first()
  const notFound = page.locator('img[alt="404"]')
  await table.or(notFound).first().waitFor({ state: 'visible', timeout: 120_000 })
  if (await notFound.isVisible())
    await page.goto('/app/com.demo.app/builds')
}

async function prepareBuildsWithResults(page: Page, open: 'table' | 'detail' | 'next-steps', width = 1440) {
  await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 })
  await routeConsoleQuery(page, 'build_requests', async (route, query) => {
    const byId = query.operations.find(op => op.method === 'eq' && op.args[0] === 'id')
    if (byId)
      return route.fulfill(consoleQueryJson(BUILD_FIXTURES.find(build => build.id === byId.args[1]) ?? null))
    return route.fulfill(consoleQueryJson(BUILD_FIXTURES, BUILD_FIXTURES.length))
  })
  await routeConsoleQuery(page, 'build_logs', route => route.fulfill(consoleQueryJson([{ build_id: 'job_succeeded', build_time_unit: 432 }, { build_id: 'job_failed', build_time_unit: 220 }])))
  await page.route('**/app/com.demo.app/onboarding/builder', route => route.fulfill({ json: { canEnable: true } }))
  await page.route('**/private/simulator/outputs**', route => route.fulfill({ json: { outputs: { job_succeeded: { url: 'https://example.com/app.ipa', kind: 'ios_ipa', expires_at: '2999-01-01T00:00:00Z' } } } }))
  await page.route('**/private/simulator/?app_id=**', route => route.fulfill({ json: { data: [], idle_minutes: 5, max_minutes: 40, configured: true } }))
  await page.route('**/build/logs_token/**', route => route.fulfill({ status: 404, json: { error: 'not_found' } }))
  await openBuildHistory(page)
  await dismissRemindMeLater(page)
  const succeededRow = page.locator('tr', { hasText: 'succeeded' }).first()
  await succeededRow.waitFor({ state: 'visible', timeout: 120_000 })
  if (open === 'detail') {
    await succeededRow.locator('td').first().click()
    if (process.env.VISUAL_DIFF_PHASE === 'after')
      await page.locator('[data-test="build-live-success"]').waitFor({ state: 'visible' })
    await page.waitForTimeout(500)
    return
  }
  const target = open === 'next-steps' && process.env.VISUAL_DIFF_PHASE === 'after'
    ? page.locator('[data-test="build-next-steps"]')
    : succeededRow
  await target.scrollIntoViewIfNeeded()
}

async function mockNoLegacyChannelSelf(page: Page) {
  await page.route('**/private/legacy_channel_self', route => route.fulfill({ json: { apps: [] } }))
}

async function mockCodeSyncConfigured(page: Page) {
  await page.route('**/build/code-sync?app_id=**', route => route.fulfill({ json: {
    app_id: 'com.demo.app',
    configured: true,
    provider: 'github',
    repository: 'demo-org/demo-app',
    repository_url: 'https://github.com/demo-org/demo-app',
    branch: 'main',
    account_login: 'demo-user',
    updated_at: '2026-12-01T00:00:00.000Z',
    setup_url: 'https://console.capgo.app/app/com.demo.app/builds/credentials#code-sync',
  } }))
}

async function prepareBuildsCodeSync(page: Page, width = 1440) {
  await page.setViewportSize({ width, height: 900 })
  await mockCodeSyncConfigured(page)
  await page.route('**/app/com.demo.app/ota-key-vault*', route => route.fulfill({
    json: { app_id: 'com.demo.app', configured: false, revision: 0, public_key_sha256: null, updated_at: null, envelope_access: true },
  }))
  await page.reload()
  await page.locator('[data-test="signing-credentials"]').waitFor({ state: 'visible', timeout: 120_000 })
  const section = page.locator('#code-sync')
  if (process.env.VISUAL_DIFF_PHASE === 'after') {
    await section.waitFor({ state: 'visible', timeout: 120_000 })
    await section.locator('[data-test="code-sync-status"]').waitFor({ state: 'visible', timeout: 120_000 })
    await section.scrollIntoViewIfNeeded()
  }
}

async function prepareBuildsSigningCredentials(
  page: Page,
  options: { width?: number, openModal?: 'ios' | 'android' } = {},
) {
  await page.setViewportSize({ width: options.width ?? 1440, height: 900 })
  await page.route('**/build/credentials/session?app_id=**', route => route.fulfill({
    json: {
      platforms: [
        { platform: 'ios', configured: false },
        { platform: 'android', configured: false },
      ],
    },
  }))
  await mockCodeSyncConfigured(page)
  await page.route('**/app/com.demo.app/ota-key-vault*', route => route.fulfill({
    json: { app_id: 'com.demo.app', configured: false, revision: 0, public_key_sha256: null, updated_at: null, envelope_access: true },
  }))
  await page.reload()
  const section = page.locator('[data-test="signing-credentials"]')
  await section.waitFor({ state: 'visible', timeout: 120_000 })
  if (process.env.VISUAL_DIFF_PHASE === 'after')
    await section.locator('[data-test="signing-credentials-guide"]').waitFor({ state: 'visible', timeout: 120_000 })
  if (!options.openModal) {
    await section.scrollIntoViewIfNeeded()
    return
  }
  const addButton = section.locator('[data-test="signing-add"]')
  await addButton.waitFor({ state: 'visible', timeout: 120_000 })
  await addButton.click()
  const modalForm = page.locator('[data-test="signing-add-form"]')
  await modalForm.waitFor({ state: 'visible', timeout: 120_000 })
  if (options.openModal === 'android') {
    await modalForm.locator('select').selectOption('android')
    if (process.env.VISUAL_DIFF_PHASE === 'after')
      await modalForm.locator('[data-test="signing-android-notice"]').waitFor({ state: 'visible', timeout: 120_000 })
  }
  else if (process.env.VISUAL_DIFF_PHASE === 'after') {
    await modalForm.locator('[data-test="signing-ios-notice"]').waitFor({ state: 'visible', timeout: 120_000 })
  }
}

async function mockAvailableServingRegions(page: Page) {
  await page.route('**/serving_policy/**', route => route.fulfill({
    json: {
      app_id: 'com.demo.app',
      active: true,
      policy: { regions: ['EU', 'NA', 'SA', 'OC', 'AS_INDIA', 'AS_JAPAN', 'HK', 'AF', 'ME'], mode: 'route' },
    },
  }))
}

// Sign-in and authorization pages must stay free of popups. The seeded user has no
// support usernames, which used to open the "support usernames" prompt over these pages.
async function prepareAuthFlowWithoutPopups(page: Page, ready: (page: Page) => Promise<void>) {
  await ready(page)
  // The support usernames prompt opens 2.5 s after the page settles: wait past it.
  await page.waitForTimeout(4_000)
  if (process.env.VISUAL_DIFF_PHASE === 'after') {
    const popups = page.locator('[data-test="support-usernames-prompt"], [data-test="legacy-channel-self-modal"], dialog[open]')
    if (await popups.count() > 0)
      throw new Error('A popup opened on top of a sign-in or authorization page')
  }
}

async function withoutSupportUsernames(page: Page) {
  await routeConsoleQuery(page, 'users', async (route, query) => {
    if (consoleQueryMethod(query) !== 'GET')
      return route.fallback()
    await forwardConsoleQuery(route, (row: any) => ({ ...row, discord_username: null, github_username: null }))
  })
}

const MCP_OAUTH_VISUAL_REQUEST = '5b1f6c2e-8f0a-4d2b-9c41-6a7e3d2f1b90'

export const visualDiffRoutes: VisualDiffRoute[] = [
  { slug: 'serving-regions-desktop', path: '/app/com.demo.app/settings', auth: true, beforeNavigate: mockAvailableServingRegions, prepare: page => prepareServingRegions(page, 1280) },
  { slug: 'serving-regions-mobile', path: '/app/com.demo.app/settings', auth: true, beforeNavigate: mockAvailableServingRegions, prepare: page => prepareServingRegions(page, 390) },
  { slug: 'builds-table', path: '/app/com.demo.app/builds', auth: true, rendersPaths: ['/app/com.demo.app/builds/history'], prepare: page => prepareBuildsWithResults(page, 'table') },
  { slug: 'builds-detail', path: '/app/com.demo.app/builds', auth: true, rendersPaths: ['/app/com.demo.app/builds/history'], prepare: page => prepareBuildsWithResults(page, 'detail') },
  { slug: 'builds-next-steps', path: '/app/com.demo.app/builds', auth: true, rendersPaths: ['/app/com.demo.app/builds/history'], prepare: page => prepareBuildsWithResults(page, 'next-steps') },
  { slug: 'builds-table-mobile', path: '/app/com.demo.app/builds', auth: true, rendersPaths: ['/app/com.demo.app/builds/history'], prepare: page => prepareBuildsWithResults(page, 'table', 390) },
  // Code sync (GitHub) section on Builds > Credentials (#code-sync).
  { slug: 'builds-code-sync', path: '/app/com.demo.app/builds/credentials#code-sync', auth: true, beforeNavigate: mockNoLegacyChannelSelf, prepare: page => prepareBuildsCodeSync(page) },
  { slug: 'builds-code-sync-mobile', path: '/app/com.demo.app/builds/credentials#code-sync', auth: true, beforeNavigate: mockNoLegacyChannelSelf, prepare: page => prepareBuildsCodeSync(page, 390) },
  // Build signing credentials guide and modal on Builds > Credentials (#signing-credentials).
  { slug: 'builds-signing-credentials', path: '/app/com.demo.app/builds/credentials#signing-credentials', auth: true, beforeNavigate: mockNoLegacyChannelSelf, prepare: page => prepareBuildsSigningCredentials(page) },
  { slug: 'builds-signing-credentials-modal-ios', path: '/app/com.demo.app/builds/credentials#signing-credentials', auth: true, beforeNavigate: mockNoLegacyChannelSelf, prepare: page => prepareBuildsSigningCredentials(page, { openModal: 'ios' }) },
  { slug: 'builds-signing-credentials-modal-ios-mobile', path: '/app/com.demo.app/builds/credentials#signing-credentials', auth: true, beforeNavigate: mockNoLegacyChannelSelf, prepare: page => prepareBuildsSigningCredentials(page, { width: 390, openModal: 'ios' }) },
  { slug: 'builds-signing-credentials-modal-android', path: '/app/com.demo.app/builds/credentials#signing-credentials', auth: true, beforeNavigate: mockNoLegacyChannelSelf, prepare: page => prepareBuildsSigningCredentials(page, { openModal: 'android' }) },
  { slug: 'builds-detail-mobile', path: '/app/com.demo.app/builds', auth: true, rendersPaths: ['/app/com.demo.app/builds/history'], prepare: page => prepareBuildsWithResults(page, 'detail', 390) },
  { slug: 'builds-next-steps-mobile', path: '/app/com.demo.app/builds', auth: true, rendersPaths: ['/app/com.demo.app/builds/history'], prepare: page => prepareBuildsWithResults(page, 'next-steps', 390) },
  {
    // A saved iOS build opened in the simulator: the base stays on the build history,
    // the head opens Builds > Simulators with the running session.
    slug: 'builds-open-saved-simulator',
    path: '/app/com.demo.app/builds',
    auth: true,
    rendersPaths: ['/app/com.demo.app/builds/history', '/app/com.demo.app/builds/simulators'],
    prepare: async (page) => {
      // Fixed times keep the captured dates identical between runs; expiries stay far in the future.
      const now = Date.parse('2026-11-24T12:00:00.000Z')
      const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString()
      const future = '2099-01-01T00:00:00.000Z'
      const build = {
        id: '00000000-0000-4000-8000-000000004221', ai_analyzed: false, app_id: 'com.demo.app', build_config: null, build_mode: 'release',
        builder_job_id: 'job-visual-ios', completed_at: iso(-50 * 60_000), created_at: iso(-60 * 60_000), ios_dependency_manager: null,
        last_error: null, owner_org: '046a36ac-e03c-4590-9257-bd6c9dba9ee8', platform: 'ios', queue_priority: null,
        requested_by: '6aa76066-55ef-4238-ade6-0b32334a4097', runner_wait_seconds: 12, started_at: iso(-59 * 60_000), status: 'succeeded',
        updated_at: iso(-50 * 60_000), upload_expires_at: future, upload_path: 'visual.zip', upload_session_key: 'visual',
        upload_url: 'https://builder.example.com/upload/visual', uses_stored_credentials: true, xcode_version: null,
      }
      let started = false
      await routeConsoleQuery(page, 'build_requests', (route, query) => route.fulfill(consoleQueryJson(consoleQueryRows(query, [build]), 1)))
      await page.route('**/private/simulator/outputs**', route => route.fulfill({ json: { outputs: {
        'job-visual-ios': { url: 'https://builder.example.com/output/app.ipa', kind: 'ios_ipa', expires_at: future },
      } } }))
      await page.route('**/private/simulator/**', async (route) => {
        const request = route.request()
        if (request.url().includes('/outputs'))
          return route.fallback()
        if (request.method() === 'POST') {
          started = true
          return route.fulfill({ json: { data: { id: 'sim-visual', url: 'https://ios-emulator.capgo.app/s/sim-visual/', install_error: null } } })
        }
        if (request.url().includes('/sim-visual'))
          return route.fulfill({ json: { data: { status: 'in-progress' } } })
        return route.fulfill({ json: { data: started ? [{ id: 'sim-visual', platform: 'ios', status: 'in-progress', started_at: iso(0), build_time_seconds: null, billable_seconds: null }] : [], idle_minutes: 5, max_minutes: 40 } })
      })
      await openBuildHistory(page)
      const open = page.getByRole('button', { name: 'Open in simulator' }).first()
      await open.waitFor({ state: 'visible' })
      // The base opened a blank tab; close it so only the build history is captured.
      page.context().on('page', popup => void popup.close().catch(() => {}))
      await open.click()
      if (process.env.VISUAL_DIFF_PHASE === 'after') {
        await page.waitForURL('**/app/com.demo.app/builds/simulators**')
        await page.getByRole('button', { name: 'Open simulator' }).first().waitFor({ state: 'visible' })
      }
      else {
        await page.getByRole('link', { name: 'Open simulator' }).first().waitFor({ state: 'visible' }).catch(() => {})
      }
      await page.waitForTimeout(800)
    },
  },
  {
    slug: 'builds-empty',
    path: '/app/com.demo.app/builds',
    auth: true,
    prepare: async (page) => {
      await routeConsoleQuery(page, 'build_requests', route => route.fulfill(consoleQueryJson([], 0)))
      await page.route('**/app/com.demo.app/onboarding/builder', route => route.fulfill({ json: { canEnable: true } }))
      await page.reload()
      const introduction = page.locator('[data-test="builder-introduction"]')
      if (process.env.VISUAL_DIFF_PHASE === 'after') {
        // Signing credentials moved to the Builds > Credentials sub-tab.
        await introduction.waitFor({ state: 'visible' })
        return
      }
      // The base can already include the introduction after the Builder PR merges.
      await page.getByRole('heading', { name: 'Start a native build', exact: true })
        .or(introduction).waitFor({ state: 'visible' })
    },
  },
  {
    // Signing credentials and the OTA key vault, reached through the Builds > Credentials sub-tab.
    slug: 'builds-credentials',
    path: '/app/com.demo.app/builds',
    auth: true,
    beforeNavigate: mockNoLegacyChannelSelf,
    rendersPaths: ['/app/com.demo.app/builds/credentials'],
    prepare: async (page) => {
      await mockCodeSyncConfigured(page)
      await routeConsoleQuery(page, 'build_requests', route => route.fulfill(consoleQueryJson([], 0)))
      await page.route('**/app/com.demo.app/onboarding/builder', route => route.fulfill({ json: { canEnable: true } }))
      // Fictional stored credentials so the stored-credentials table renders rows (ignored by bases without it).
      await page.route('**/build/credentials/session*', route => route.request().method() === 'GET'
        ? route.fulfill({ json: { app_id: 'com.demo.app', platforms: [
            { platform: 'ios', configured: true, updated_at: '2026-11-28T12:00:00.000Z', summary: { platform: 'ios', keys: ['BUILD_CERTIFICATE_BASE64', 'P12_PASSWORD', 'CAPGO_IOS_PROVISIONING_MAP', 'APP_STORE_CONNECT_TEAM_ID'], missing: [], ios_distribution: 'app_store', app_store_connect_team_id: 'DEMO123456', ios_upload_auth: 'none', provisioning_profiles: [{ bundle_id: 'com.demo.app', name: 'Demo App Store', expires_at: '2030-01-01T00:00:00.000Z' }], play_store_upload: false, custom_build_env_keys: [] } },
            { platform: 'android', configured: false, updated_at: null, summary: null },
          ] } })
        : route.fallback())
      await page.route('**/app/com.demo.app/ota-key-vault*', route => route.fulfill({
        json: { app_id: 'com.demo.app', configured: true, revision: 42, public_key_sha256: '3f1c9a7e5b2d4c6f8a0e1b3d5f7a9c2e4b6d8f0a1c3e5b7d9f2a4c6e8b0d1f3a', updated_at: '2026-11-28T12:00:00.000Z', envelope_access: true },
      }))
      await page.reload()
      const introduction = page.locator('[data-test="builder-introduction"]')
      await introduction.waitFor({ state: 'visible' })
      const credentialsTab = page.getByRole('link', { name: 'Credentials', exact: true }).or(page.getByRole('button', { name: 'Credentials', exact: true })).first()
      const legacySigningSummary = page.locator('summary').filter({ hasText: 'Build signing credentials' })
      await credentialsTab.or(legacySigningSummary).waitFor({ state: 'visible' })
      if (await credentialsTab.isVisible()) {
        await credentialsTab.click()
        await page.waitForURL('**/app/com.demo.app/builds/credentials')
      }
      else {
        // Older bases before Builds > Credentials show both as collapsed cards above the build history.
        for (const name of ['Build signing credentials', 'OTA encryption key vault'])
          await page.locator('summary').filter({ hasText: name }).click()
      }
      // Older bases show the add form inline; newer ones list stored credentials in a table first.
      await page.getByLabel('Distribution certificate (.p12)').or(page.locator('[data-test="signing-keys"]')).first().waitFor({ state: 'visible' })
      await page.locator('[data-test="ota-key-vault"]').getByText('Stored (revision 42)').waitFor({ state: 'visible' })
      if (process.env.VISUAL_DIFF_PHASE === 'after')
        await page.locator('[data-test="code-sync-status"]').waitFor({ state: 'visible' })
    },
  },
  ...[
    { slug: 'onboarding-dual-goals', progress: null },
    { slug: 'onboarding-dual-live-updates', progress: 'ota' },
    { slug: 'onboarding-dual-builder', progress: 'builder' },
  ].map(({ slug, progress }): VisualDiffRoute => ({
    slug,
    path: '/apps',
    auth: true,
    prepare: async (page) => {
      const onboarding = { setup: {
        todo_list_version: 4,
        ota_todo_list_version: '1',
        builder_todo_list_version: '1',
        paths: ['ota', 'builder'],
        selected_path: 'builder',
        selected_builder_platform: progress === 'builder' ? 'android' : null,
        source: 'manual',
        outcome: 'in_progress',
        steps: {
          ota: Object.fromEntries(APP_ONBOARDING_OTA_V1_STEP_IDS.map(id => [id, { status: progress === 'ota' && id === 'login_cli_mcp' ? 'done' : 'pending' }])),
          builder: Object.fromEntries((['ios', 'android'] as const).map(platform => [platform, Object.fromEntries(BUILDER_STEP_IDS[platform].map(id => [id, { status: progress === 'builder' && platform === 'android' && id === 'start_setup' ? 'done' : 'pending' }]))])),
        },
      } }
      // The production preview excludes development-only component fixtures.
      // Override read responses so base and head render the same assigned app.
      await routeConsoleQuery(page, 'apps', async (route, query) => {
        const matchesApp = query.operations.some(op => op.method === 'eq' && op.args[0] === 'app_id' && op.args[1] === 'com.demo.app')
        await forwardConsoleQuery(route, (row: any) => row?.app_id === 'com.demo.app' || (matchesApp && row?.onboarding !== undefined)
          ? { ...row, need_onboarding: true, onboarding }
          : row)
      })
      await routeConsoleQuery(page, 'verify_getting_started', route => route.fulfill(consoleQueryJson(onboarding)))
      await page.route('**/private/onboarding_progress', route => route.fulfill({ json: { onboarding, hasChannel: false, checkErrors: [] } }))
      await page.goto('/app/com.demo.app/getting-started')
      await page.locator('[data-test="dual-onboarding-checklists"], [data-test="builder-checklist"]').first().waitFor()
      if (progress === 'builder')
        await page.locator('[data-test="builder-step-start_setup"][data-status="done"]').waitFor({ state: 'attached' })
    },
  })),
  // Builder-only setup at desktop size: before any platform starts, then with iOS started.
  ...[
    { slug: 'onboarding-builder-method-waiting', started: null },
    { slug: 'onboarding-builder-method-ios-progress', started: 'ios' as const },
  ].map(({ slug, started }): VisualDiffRoute => ({
    slug,
    path: '/apps',
    auth: true,
    prepare: async (page) => {
      const onboarding = { setup: {
        todo_list_version: 4,
        builder_todo_list_version: '1',
        paths: ['builder'],
        selected_path: 'builder',
        // The base only lists steps for a selected platform.
        selected_builder_platform: started,
        source: 'manual',
        outcome: 'in_progress',
        steps: { builder: Object.fromEntries((['ios', 'android'] as const).map(platform => [platform, Object.fromEntries(BUILDER_STEP_IDS[platform].map(id => [id, { status: platform === started && id === 'start_setup' ? 'done' : 'pending' }]))])) },
      } }
      await routeConsoleQuery(page, 'apps', async (route, query) => {
        const matchesApp = query.operations.some(op => op.method === 'eq' && op.args[0] === 'app_id' && op.args[1] === 'com.demo.app')
        await forwardConsoleQuery(route, (row: any) => row?.app_id === 'com.demo.app' || (matchesApp && row?.onboarding !== undefined)
          ? { ...row, need_onboarding: true, onboarding }
          : row)
      })
      await routeConsoleQuery(page, 'verify_getting_started', route => route.fulfill(consoleQueryJson(onboarding)))
      await page.route('**/private/onboarding_progress', route => route.fulfill({ json: { onboarding, hasChannel: false, checkErrors: [] } }))
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto('/app/com.demo.app/getting-started')
      await page.locator('[data-test="builder-checklist"]').waitFor()
      if (started)
        await page.locator('[data-test="builder-step-start_setup"][data-status="done"]').waitFor({ state: 'attached' })
    },
  })),
  // Out-of-order setup: a later step is done while an earlier one is still open.
  ...[
    { slug: 'onboarding-ota-passed-over-step', path: 'ota' as const },
    { slug: 'onboarding-builder-passed-over-step', path: 'builder' as const },
  ].map(({ slug, path }): VisualDiffRoute => ({
    slug,
    path: '/apps',
    auth: true,
    prepare: async (page) => {
      const onboarding = { setup: {
        todo_list_version: 4,
        ...(path === 'ota' ? { ota_todo_list_version: '1' } : { builder_todo_list_version: '1', selected_builder_platform: 'android' }),
        paths: [path],
        selected_path: path,
        source: 'manual',
        outcome: 'in_progress',
        steps: path === 'ota'
          ? { ota: Object.fromEntries(APP_ONBOARDING_OTA_V1_STEP_IDS.map(id => [id, { status: id === 'add_channel' ? 'done' : 'pending' }])) }
          : { builder: Object.fromEntries((['ios', 'android'] as const).map(platform => [platform, Object.fromEntries(BUILDER_STEP_IDS[platform].map(id => [id, { status: platform === 'android' && id === 'prepare_keystore' ? 'done' : 'pending' }]))])) },
      } }
      await routeConsoleQuery(page, 'apps', async (route, query) => {
        const matchesApp = query.operations.some(op => op.method === 'eq' && op.args[0] === 'app_id' && op.args[1] === 'com.demo.app')
        await forwardConsoleQuery(route, (row: any) => row?.app_id === 'com.demo.app' || (matchesApp && row?.onboarding !== undefined)
          ? { ...row, need_onboarding: true, onboarding }
          : row)
      })
      await routeConsoleQuery(page, 'verify_getting_started', route => route.fulfill(consoleQueryJson(onboarding)))
      await page.route('**/private/onboarding_progress', route => route.fulfill({ json: { onboarding, hasChannel: path === 'ota', checkErrors: [] } }))
      // Tall viewport so the passed-over banner + task panel + Skip button fit in one frame.
      await page.setViewportSize({ width: 1280, height: 1500 })
      await page.goto('/app/com.demo.app/getting-started')
      await page.locator(path === 'ota' ? '[data-test="onboarding-setup-cli"]' : '[data-test="builder-step-prepare_keystore"][data-status="done"]').first().waitFor({ state: 'attached' })
    },
  })),
  { slug: 'login', path: '/login/', auth: false },
  { slug: 'register', path: '/register/', auth: false },
  {
    slug: 'register-mobile',
    path: '/register/',
    auth: false,
    prepare: page => page.setViewportSize({ width: 390, height: 844 }),
  },
  {
    slug: 'onboarding-profile-goal',
    path: '/onboarding/app',
    // AppOnboardingFlow redirects a profile without a name to the name step.
    rendersPaths: ['/onboarding/name'],
    auth: true,
    prepare: page => prepareProfileGoalScreenshot(page),
  },
  {
    slug: 'onboarding-profile-goal-mobile',
    path: '/onboarding/app',
    // AppOnboardingFlow redirects a profile without a name to the name step.
    rendersPaths: ['/onboarding/name'],
    auth: true,
    prepare: async (page) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await prepareProfileGoalScreenshot(page)
    },
  },
  {
    slug: 'onboarding-profile-resume',
    path: '/onboarding/app',
    // AppOnboardingFlow redirects a profile without a name to the name step.
    rendersPaths: ['/onboarding/name'],
    auth: true,
    prepare: prepareProfileResumeScreenshot,
  },
  {
    slug: 'onboarding-profile-resume-mobile',
    path: '/onboarding/app',
    // AppOnboardingFlow redirects a profile without a name to the name step.
    rendersPaths: ['/onboarding/name'],
    auth: true,
    prepare: async (page) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await prepareProfileResumeScreenshot(page)
    },
  },
  {
    slug: 'onboarding-setup-mode',
    path: '/onboarding/app',
    auth: true,
    prepare: page => prepareAiOnboardingScreenshot(page, null),
  },
  {
    slug: 'onboarding-ai-plan',
    path: '/onboarding/app',
    auth: true,
    prepare: page => prepareAiOnboardingScreenshot(page, 'ai'),
  },
  {
    // Same goal and plan form, worded for the teammate who will finish the setup.
    slug: 'onboarding-invite-plan',
    path: '/onboarding/app',
    auth: true,
    prepare: page => prepareAiOnboardingScreenshot(page, 'invite'),
  },
  {
    slug: 'onboarding-ai-prompt',
    path: '/onboarding/ai',
    auth: true,
    prepare: async (page) => {
      // Show the waiting state: the seeded org already owns apps.
      // Match only the prompt page's app projection; other app reads keep their data.
      await routeConsoleQuery(page, 'apps', (route, query) => query.operations.some(op => op.method === 'select' && /^app_id,\s*name$/.test(op.args[0] ?? ''))
        ? route.fulfill(consoleQueryJson([]))
        : route.fallback())
      // The first load may already have found the seeded app and moved on, so open the page again.
      await page.goto('/onboarding/ai')
      if (process.env.VISUAL_DIFF_PHASE === 'after')
        await page.locator('[data-test="onboarding-ai-waiting"]').waitFor()
    },
  },
  {
    slug: 'onboarding-profile-intent',
    path: '/onboarding/app',
    auth: true,
    prepare: page => prepareProfileGoalScreenshot(page, true),
  },
  {
    slug: 'onboarding-profile-intent-mobile',
    path: '/onboarding/app',
    auth: true,
    prepare: async (page) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await prepareProfileGoalScreenshot(page, true)
    },
  },
  {
    slug: 'onboarding-organization-profile-legacy',
    path: '/onboarding/organization?source=org-switcher',
    auth: true,
    prepare: async (page) => {
      await routeConsoleQuery(page, 'users', route => forwardConsoleQuery(route, (row: any) => ({ ...row, first_name: '', last_name: '', onboarding: { ...row.onboarding, version: 6 } })))
      await page.reload()
      await page.locator('[data-test="onboarding-intent-ota"]').click()
      await page.locator('[data-test="onboarding-mode-name"]').click()
      await page.locator('[data-test="onboarding-org-name"]').scrollIntoViewIfNeeded()
    },
  },
  {
    slug: 'onboarding-organization-profile',
    path: '/onboarding/app',
    auth: true,
    prepare: async (page) => {
      await routeConsoleQuery(page, 'users', async (route, query) => {
        if (consoleQueryMethod(query) !== 'GET')
          return route.fulfill(consoleQueryJson(consoleQueryRows(query, [])))
        await forwardConsoleQuery(route, (row: any) => ({ ...row, first_name: 'Example', last_name: 'User', onboarding: { profile_completed_at: '2026-10-20T10:00:00.000Z', org_name: 'Example Company', setup_mode: 'manual' } }))
      })
      // The first load can redirect to an active getting-started flow from earlier routes, so open /onboarding/app again.
      await page.goto('/onboarding/app')
      // Base captures predate the required name step and still open on the legacy welcome canvas.
      const welcome = page.locator('[data-test="onboarding-welcome-continue"]')
      const otaIntent = page.locator('[data-test="onboarding-intent-ota"]')
      await welcome.or(otaIntent).waitFor()
      if (await welcome.isVisible())
        await welcome.click()
      await otaIntent.click()
      await page.locator('[data-test="app-onboarding-continue-intent"]').click()
      const assistant = page.locator('[data-test="onboarding-development-environment-ai_assistant"]')
      const appName = page.locator('[data-test="app-onboarding-name"]')
      await assistant.or(appName).waitFor()
      if (await assistant.isVisible()) {
        await assistant.click()
        await page.locator('[data-test="app-onboarding-continue-development-environment"]').click()
      }
      await appName.fill('Example App')
      await page.locator('[data-test="app-onboarding-continue"]').click()
      await page.locator('[data-test="app-onboarding-continue"]').click()
      await page.locator('[data-test="onboarding-org-name"]').or(page.locator('[data-test="onboarding-company-name-summary"]')).waitFor()
    },
  },
  { slug: 'dashboard', path: '/dashboard', auth: true },
  {
    slug: 'dashboard-trial-card-prompt',
    path: '/dashboard',
    auth: true,
    prepare: async (page) => {
      // Trial org whose first device just installed an update, with no card on file yet.
      await page.route('**/private/config', route => route.fulfill({ json: { stripeEnabled: true } }))
      await routeConsoleQuery(page, 'get_orgs_v7', route => forwardConsoleQuery(route, (org: any) => ({ ...org, paying: false, trial_left: 9 })))
      await routeConsoleQuery(page, 'apps', route => forwardConsoleQuery(route, (row: any) => row?.app_id === 'com.demo.app' && row?.onboarding !== undefined
        ? { ...row, onboarding: { ...row.onboarding, features: { ...row.onboarding?.features, ota: { started_at: '2026-10-20T09:00:00.000Z', succeeded_at: '2026-10-20T10:00:00.000Z' } } } }
        : row))
      let promptRequested = false
      await page.route('**/private/stripe_billing/trial-plan', (route) => {
        promptRequested = true
        return route.fulfill({ json: { card: null, plan: visualTrialPlan(false), plans: visualTrialPlanOptions() } })
      })
      await page.reload()
      const prompt = page.locator('[data-test="trial-card-prompt-add"]')
      // The base branch has no prompt: capture the plain dashboard there. The head (after)
      // capture, or any build that asked for the trial plan, must render it or fail.
      if (process.env.VISUAL_DIFF_PHASE === 'after') {
        await prompt.waitFor({ timeout: 15_000 })
        return
      }
      await prompt.waitFor({ timeout: 15_000 }).catch(() => {})
      if (promptRequested)
        await prompt.waitFor({ timeout: 5_000 })
    },
  },
  {
    slug: 'org-billing-details',
    path: '/settings/organization/billing',
    auth: true,
    prepare: async (page) => {
      await page.setViewportSize({ width: 1280, height: 1400 })
      await page.route('**/private/config', route => route.fulfill({ json: { stripeEnabled: true } }))
      await page.route('**/private/sso/check-enforcement', route => route.fulfill({ json: { allowed: true } }))
      await page.route('**/private/stripe_past_due', route => route.fulfill({ json: { past_due: false, invoice: null } }))
      await page.route('**/private/stripe_billing/overview', route => route.fulfill({ json: {
        publishableKey: '',
        card: { id: 'pm_visual', brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 },
        backupCard: null,
        subscription: { status: 'active', cancelAtPeriodEnd: false, cancelAt: null, currentPeriodEnd: '2030-01-01T00:00:00Z' },
        invoices: [],
        openInvoice: null,
        trialPlan: null,
      } }))
      await page.route('**/private/stripe_billing/profile', route => route.fulfill({ json: {
        name: 'Example Company', email: 'billing@example.com', phone: '',
        address: { line1: '123 Example Street', line2: '', city: 'Berlin', state: '', postal_code: '10115', country: 'DE' },
        taxIds: [{ id: 'txi_visual', type: 'eu_vat', value: 'DE123456789', status: 'verified' }],
      } }))
      await page.route('**/private/stripe_billing/currency', route => route.fulfill({ json: {
        currency: 'eur', currencies: ['eur', 'usd'], subscriptionId: 'sub_visual',
        endsAt: '2030-01-01T00:00:00Z', pendingCurrency: null, regionalDiscountEligible: false,
      } }))
      await page.route('**/private/stripe_billing/discounts', route => route.fulfill({ json: {
        discounts: [{ name: 'Example offer', code: 'EXAMPLE10', percentOff: 10, amountOff: null, currency: null, endsAt: null }],
      } }))
      await page.reload()
      await page.locator('[data-test="billing-subscription"]').waitFor()
      if (process.env.VISUAL_DIFF_PHASE === 'after') {
        await page.locator('[data-test="billing-profile-details"]').waitFor()
        await page.locator('[data-test="billing-subscription"] [data-test="billing-discounts"]').waitFor()
        await page.locator('[data-test="billing-currency"]').getByText('EUR', { exact: true }).waitFor()
      }
    },
  },
  {
    slug: 'org-billing-trial-plan-offer',
    path: '/settings/organization/billing',
    auth: true,
    prepare: async (page) => {
      await page.route('**/private/stripe_billing/overview', route => route.fulfill({ json: {
        publishableKey: '',
        card: { id: 'pm_visual', brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 },
        subscription: null,
        invoices: [],
        openInvoice: null,
        trialPlan: visualTrialPlan(false),
      } }))
      await page.reload()
      await page.locator('[data-test="billing-subscription"]').waitFor()
    },
  },
  {
    slug: 'org-billing-trial-plan-scheduled',
    path: '/settings/organization/billing',
    auth: true,
    prepare: async (page) => {
      await page.route('**/private/stripe_billing/overview', route => route.fulfill({ json: {
        publishableKey: '',
        card: { id: 'pm_visual', brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 },
        subscription: null,
        invoices: [],
        openInvoice: null,
        trialPlan: visualTrialPlan(true),
      } }))
      await page.reload()
      await page.locator('[data-test="billing-subscription"]').waitFor()
    },
  },
  {
    slug: 'org-billing-trial-plan-start-now',
    path: '/settings/organization/billing',
    auth: true,
    prepare: async (page) => {
      await page.route('**/private/stripe_billing/overview', route => route.fulfill({ json: {
        publishableKey: '',
        card: { id: 'pm_visual', brand: 'visa', last4: '4242', expMonth: 12, expYear: 2030 },
        subscription: null,
        invoices: [],
        openInvoice: null,
        trialPlan: visualTrialPlan(true),
      } }))
      await page.reload()
      // The base revision has no Start now button: capture Billing there instead.
      if (process.env.VISUAL_DIFF_PHASE === 'after') {
        await page.locator('[data-test="billing-trial-plan-start-now"]').click()
        await page.locator('[data-test="trial-plan-start-now-confirm"]').waitFor()
      }
      else {
        await page.locator('[data-test="billing-subscription"]').waitFor()
      }
    },
  },
  {
    slug: 'org-billing-cancel-reason',
    path: '/settings/organization/billing',
    auth: true,
    prepare: async (page) => {
      await page.route('**/private/sso/check-enforcement', route => route.fulfill({ json: { allowed: true } }))
      await page.route('**/private/stripe_past_due', route => route.fulfill({ json: { past_due: false, invoice: null } }))
      await page.route('**/private/stripe_billing/overview', route => route.fulfill({ json: {
        publishableKey: '',
        card: { id: 'pm_visual', brand: 'visa', last4: '4242', expMonth: 4, expYear: 2030 },
        backupCard: null,
        subscription: { status: 'active', cancelAtPeriodEnd: false, cancelAt: null, currentPeriodEnd: new Date(Date.now() + 18 * 86400000).toISOString() },
        invoices: [],
        openInvoice: null,
        trialPlan: null,
      } }))
      await page.goto('/settings/organization/billing')
      await page.locator('[data-test="billing-cancel"]').click()
      await page.locator('[data-test="cancel-reason-too_expensive"]').click()
      await page.locator('[data-test="cancel-plan-form"]').waitFor()
    },
  },
  {
    slug: 'org-billing-cancel-loss',
    path: '/settings/organization/billing',
    auth: true,
    prepare: async (page) => {
      await page.route('**/private/sso/check-enforcement', route => route.fulfill({ json: { allowed: true } }))
      await page.route('**/private/stripe_past_due', route => route.fulfill({ json: { past_due: false, invoice: null } }))
      await page.route('**/private/stripe_billing/overview', route => route.fulfill({ json: {
        publishableKey: '',
        card: { id: 'pm_visual', brand: 'visa', last4: '4242', expMonth: 4, expYear: 2030 },
        backupCard: null,
        subscription: { status: 'active', cancelAtPeriodEnd: false, cancelAt: null, currentPeriodEnd: new Date(Date.now() + 18 * 86400000).toISOString() },
        invoices: [],
        openInvoice: null,
        trialPlan: null,
      } }))
      await page.route('**/private/stripe_billing/cancel-offer', route => route.fulfill({ json: {
        offer: { id: '00000000-0000-4000-8000-000000000001', type: 'discount', percentOff: 50, durationMonths: 3, monthlyAmount: 2900, discountedAmount: 1450, currency: 'usd' },
      } }))
      await page.goto('/settings/organization/billing')
      await page.locator('[data-test="billing-cancel"]').click()
      await page.locator('[data-test="cancel-reason-too_expensive"]').click()
      await page.locator('[data-test="cancel-plan-confirm"]').click()
      if (process.env.VISUAL_DIFF_PHASE === 'after')
        await page.locator('[data-test="cancel-loss-reminder"]').waitFor()
      else
        await page.locator('[data-test="cancel-loss-reminder"]').or(page.locator('[data-test="cancel-save-offer"]')).first().waitFor()
    },
  },
  {
    slug: 'org-billing-cancel-offer',
    path: '/settings/organization/billing',
    auth: true,
    prepare: async (page) => {
      await page.route('**/private/sso/check-enforcement', route => route.fulfill({ json: { allowed: true } }))
      await page.route('**/private/stripe_past_due', route => route.fulfill({ json: { past_due: false, invoice: null } }))
      await page.route('**/private/stripe_billing/overview', route => route.fulfill({ json: {
        publishableKey: '',
        card: { id: 'pm_visual', brand: 'visa', last4: '4242', expMonth: 4, expYear: 2030 },
        backupCard: null,
        subscription: { status: 'active', cancelAtPeriodEnd: false, cancelAt: null, currentPeriodEnd: new Date(Date.now() + 18 * 86400000).toISOString() },
        invoices: [],
        openInvoice: null,
        trialPlan: null,
      } }))
      await page.route('**/private/stripe_billing/cancel-offer', route => route.fulfill({ json: {
        offer: { id: '00000000-0000-4000-8000-000000000001', type: 'discount', percentOff: 50, durationMonths: 3, monthlyAmount: 2900, discountedAmount: 1450, currency: 'usd' },
      } }))
      await page.goto('/settings/organization/billing')
      await page.locator('[data-test="billing-cancel"]').click()
      await page.locator('[data-test="cancel-reason-too_expensive"]').click()
      await page.locator('[data-test="cancel-plan-confirm"]').click()
      await page.locator('[data-test="cancel-loss-reminder"]')
        .or(page.locator('[data-test="cancel-save-offer"]'))
        .first()
        .waitFor()
      if (await page.locator('[data-test="cancel-loss-reminder"]').isVisible())
        await page.locator('[data-test="cancel-loss-continue"]').click()
      await page.locator('[data-test="cancel-save-offer"]').waitFor()
    },
  },
  {
    slug: 'org-billing-cancel-credits',
    path: '/settings/organization/billing',
    auth: true,
    prepare: async (page) => {
      await page.route('**/private/sso/check-enforcement', route => route.fulfill({ json: { allowed: true } }))
      await page.route('**/private/stripe_past_due', route => route.fulfill({ json: { past_due: false, invoice: null } }))
      await page.route('**/private/stripe_billing/overview', route => route.fulfill({ json: {
        publishableKey: '',
        card: { id: 'pm_visual', brand: 'visa', last4: '4242', expMonth: 4, expYear: 2030 },
        backupCard: null,
        subscription: { status: 'active', cancelAtPeriodEnd: false, cancelAt: null, currentPeriodEnd: new Date(Date.now() + 18 * 86400000).toISOString() },
        invoices: [],
        openInvoice: null,
        trialPlan: null,
      } }))
      // A customer who barely uses the plan: before this change they got the same
      // discount as everyone, now they are offered credits instead of the plan.
      await page.route('**/private/stripe_billing/cancel-offer', route => route.fulfill({ json: {
        offer: process.env.VISUAL_DIFF_PHASE === 'before'
          ? { id: '00000000-0000-4000-8000-000000000001', percentOff: 50, durationMonths: 3, monthlyAmount: 2900, discountedAmount: 1450, currency: 'usd' }
          : { id: '00000000-0000-4000-8000-000000000002', type: 'credits', credits: 29, monthlyAmount: 2900, currency: 'usd' },
      } }))
      await page.goto('/settings/organization/billing')
      await page.locator('[data-test="billing-cancel"]').click()
      await page.locator('[data-test="cancel-reason-unused"]').click()
      await page.locator('[data-test="cancel-plan-confirm"]').click()
      await page.locator('[data-test="cancel-loss-reminder"]')
        .or(page.locator('[data-test="cancel-save-offer"]'))
        .first()
        .waitFor()
      if (await page.locator('[data-test="cancel-loss-reminder"]').isVisible())
        await page.locator('[data-test="cancel-loss-continue"]').click()
      await page.locator('[data-test="cancel-save-offer"]').waitFor()
    },
  },
  {
    slug: 'org-billing-cancel-founder',
    path: '/settings/organization/billing',
    auth: true,
    prepare: async (page) => {
      await page.route('**/private/sso/check-enforcement', route => route.fulfill({ json: { allowed: true } }))
      await page.route('**/private/stripe_past_due', route => route.fulfill({ json: { past_due: false, invoice: null } }))
      await page.route('**/private/stripe_billing/overview', route => route.fulfill({ json: {
        publishableKey: '',
        card: { id: 'pm_visual', brand: 'visa', last4: '4242', expMonth: 4, expYear: 2030 },
        backupCard: null,
        subscription: { status: 'active', cancelAtPeriodEnd: false, cancelAt: null, currentPeriodEnd: new Date(Date.now() + 18 * 86400000).toISOString() },
        invoices: [],
        openInvoice: null,
        trialPlan: null,
      } }))
      // A customer missing a feature: the discount stays, and a call with the founder is offered next to it.
      await page.route('**/private/stripe_billing/cancel-offer', route => route.fulfill({ json: {
        offer: { id: '00000000-0000-4000-8000-000000000003', type: 'discount', percentOff: 50, durationMonths: 3, monthlyAmount: 2900, discountedAmount: 1450, currency: 'usd' },
        founderCall: true,
        attemptId: '00000000-0000-4000-8000-000000000004',
      } }))
      await page.goto('/settings/organization/billing')
      await page.locator('[data-test="billing-cancel"]').click()
      await page.locator('[data-test="cancel-reason-missing_features"]').click()
      await page.locator('[data-test="cancel-plan-confirm"]').click()
      await page.locator('[data-test="cancel-loss-reminder"]')
        .or(page.locator('[data-test="cancel-save-offer"]'))
        .first()
        .waitFor()
      if (await page.locator('[data-test="cancel-loss-reminder"]').isVisible())
        await page.locator('[data-test="cancel-loss-continue"]').click()
      await page.locator('[data-test="cancel-save-offer"]').waitFor()
    },
  },
  { slug: 'account-settings', path: '/settings/account', auth: true },
  { slug: 'account-notifications', path: '/settings/account/notifications', auth: true },
  {
    slug: 'security-updates-notifications-desktop',
    path: '/settings/account/notifications',
    auth: true,
    prepare: async (page) => {
      await prepareSecurityUpdatesNotificationsSection(page, { width: 1440, height: 900 })
    },
  },
  {
    slug: 'security-updates-notifications-mobile',
    path: '/settings/account/notifications',
    auth: true,
    prepare: async (page) => {
      await prepareSecurityUpdatesNotificationsSection(page, { width: 390, height: 844 })
    },
  },
  {
    slug: 'security-updates-observe-desktop',
    path: '/app/com.demo.app/observe/errors',
    // The security updates tab is its own route.
    rendersPaths: ['/app/com.demo.app/observe/security'],
    auth: true,
    prepare: async (page) => {
      await prepareSecurityUpdatesObserveTab(page, { width: 1440, height: 900 })
    },
  },
  {
    slug: 'security-updates-email-preferences-desktop',
    path: '/email-preferences',
    prepare: async (page) => {
      await prepareSecurityUpdatesEmailPreferences(page, { width: 1440, height: 900 })
    },
  },
  {
    slug: 'security-updates-email-preferences-mobile',
    path: '/email-preferences',
    prepare: async (page) => {
      await prepareSecurityUpdatesEmailPreferences(page, { width: 390, height: 844 })
    },
  },
  {
    slug: 'security-updates-observe-mobile',
    path: '/app/com.demo.app/observe/errors',
    // The security updates tab is its own route.
    rendersPaths: ['/app/com.demo.app/observe/security'],
    auth: true,
    prepare: async (page) => {
      await prepareSecurityUpdatesObserveTab(page, { width: 390, height: 844 })
    },
  },
  {
    slug: 'email-verification-send',
    path: '/resend_email',
    auth: true,
    prepare: async (page) => {
      await routeConsoleQuery(page, 'user_security', route => route.fulfill(consoleQueryJson({ email_otp_verified_at: null })))
      await page.goto('/resend_email?reason=email_not_verified&return_to=/settings/account')
      await page.getByRole('button', { name: 'Send verification code', exact: true }).waitFor()
    },
  },
  {
    slug: 'email-verification-code',
    path: '/resend_email',
    auth: true,
    prepare: async (page) => {
      // Keep screenshots deterministic and never send a real verification email.
      await routeConsoleQuery(page, 'user_security', route => route.fulfill(consoleQueryJson({ email_otp_verified_at: null })))
      await page.route('**/private/console/auth/otp', route => route.fulfill({ json: { user: null, session: null } }))
      await page.goto('/resend_email?reason=email_not_verified&return_to=/settings/account')
      await page.getByRole('button', { name: 'Send verification code', exact: true }).click()
      await page.getByLabel('Enter the verification code', { exact: true }).waitFor()
    },
  },
  {
    slug: 'organization-credits',
    path: '/settings/organization/credits',
    auth: true,
    prepare: prepareOrganizationCredits,
  },
  {
    slug: 'organization-credits-terminal',
    path: '/settings/organization/credits',
    auth: true,
    prepare: async (page) => {
      await prepareOrganizationCredits(page)
      // The per-metric prices live in the collapsed "credit pricing" details block.
      const pricing = page.locator('#credit-pricing')
      await pricing.waitFor({ state: 'visible' })
      if (!(await pricing.evaluate(element => (element as HTMLDetailsElement).open)))
        await pricing.locator('summary').click()
      await scrollToFirstText(page, ['Cloud terminal (minutes)', 'Build time (minutes)'])
    },
  },

  { slug: 'apps', path: '/apps', auth: true },
  {
    slug: 'apps-sidebar-collapsed',
    path: '/apps',
    auth: true,
    prepare: async (page) => {
      const toggle = page.locator('[data-test="sidebar-collapse-toggle"]')
      if (!(await toggle.count()))
        return
      const sidebar = page.locator('#sidebar')
      if (await sidebar.isVisible()) {
        await toggle.click()
        // Base may fully hide the sidebar (width 0). Head keeps a ~48px icon rail.
        await page.waitForFunction(() => {
          const el = document.querySelector('#sidebar')
          return !!el && el.getBoundingClientRect().width < 56
        })
      }
    },
  },
  { slug: 'app-overview', path: '/app/com.demo.app', auth: true },
  {
    slug: 'apps-mobile',
    path: '/apps',
    auth: true,
    prepare: async (page) => {
      await page.setViewportSize({ width: 390, height: 844 })
    },
  },
  {
    slug: 'apps-empty',
    path: '/apps',
    auth: true,
    prepare: async (page) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await routeConsoleQuery(page, 'get_org_apps_with_last_upload', route => route.fulfill(consoleQueryJson([])))
      await page.reload()
      await page.getByRole('link', { name: 'Start onboarding' }).or(page.getByRole('button', { name: 'Start onboarding' })).first().waitFor({ state: 'visible' })
    },
  },
  {
    // First load of the apps list: the page shape while the list query is still in flight.
    slug: 'apps-loading',
    path: '/apps',
    auth: true,
    prepare: async (page) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await routeConsoleQuery(page, 'get_org_apps_with_last_upload', () => new Promise(() => {}))
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.waitForTimeout(3000)
    },
  },
  {
    slug: 'bundles',
    path: '/app/com.demo.app/bundles',
    auth: true,
  },
  {
    slug: 'bundles-empty',
    path: '/app/com.demo.app/bundles',
    auth: true,
    prepare: async (page) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await routeConsoleQuery(page, 'app_versions', route => route.fulfill(consoleQueryJson([], 0)))
      await page.reload()
      await page.getByRole('heading', { name: 'No bundles yet' }).waitFor({ state: 'visible' })
    },
  },
  { slug: 'app-settings-usage', path: '/app/com.demo.app/settings/usage', auth: true },
  { slug: 'app-dashboard-native', path: '/app/com.demo.app/native', auth: true },
  { slug: 'app-dashboard-installs', path: '/app/com.demo.app/installs', auth: true },
  { slug: 'app-dashboard-active-bundle', path: '/app/com.demo.app/active-bundle', auth: true },
  {
    slug: 'app-dashboard-live-release',
    path: '/app/com.demo.app/live',
    auth: true,
    prepare: async (page) => {
      // Seed data has no recent rollout, so fixture the live release stats.
      await mockReleaseLive(page)
      await page.goto('/app/com.demo.app/live')
      await page.getByText('10.33.2', { exact: true }).waitFor()
    },
  },
  {
    slug: 'app-dashboard-live-release-legacy-plugin',
    path: '/app/com.demo.app/live',
    auth: true,
    prepare: async (page) => {
      // Devices on plugins older than 8.53.0 get a notice about ignored update-check failures.
      await mockReleaseLive(page, true)
      await page.goto('/app/com.demo.app/live')
      await page.getByText('10.33.2', { exact: true }).first().waitFor()
      if (process.env.VISUAL_DIFF_PHASE === 'after')
        await page.locator('[data-testid="release-live-legacy-plugin"]').waitFor()
    },
  },
  {
    slug: 'onboarding-setup-v3',
    path: '/apps',
    auth: true,
    prepare: async (page) => {
      // Read-only response fixtures let both base and head render the same app.
      // The base ignores version 3; the head shows the experiment treatment.
      const onboarding = { setup: { todo_list_version: 3, source: 'manual', outcome: 'in_progress', steps: {} } }
      await routeConsoleQuery(page, 'apps', route => forwardConsoleQuery(route, (row: any) => row?.app_id === 'com.demo.app' ? { ...row, need_onboarding: true, onboarding } : row))
      await routeConsoleQuery(page, 'verify_getting_started', route => route.fulfill(consoleQueryJson(onboarding)))
      await page.route('**/private/onboarding_progress', route => route.fulfill({ json: { onboarding, hasChannel: false, checkErrors: [] } }))
      await page.goto('/app/com.demo.app/getting-started')
      await page.getByRole('heading', { name: /Start guided setup|Finish setup in your app/ }).waitFor()
    },
  },
  // With the seeded demo data, this capture ends on the app overview (seen by the final-page check).
  { slug: 'app-getting-started', path: '/app/com.demo.app/getting-started', rendersPaths: ['/app/com.demo.app'], auth: true },
  {
    slug: 'app-settings',
    path: '/app/com.demo.app/settings',
    auth: true,
    prepare: async (page) => {
      const fieldset = page.locator('[data-test="device-data-collection"]')
      try {
        await fieldset.waitFor({ state: 'visible', timeout: 5000 })
        await fieldset.scrollIntoViewIfNeeded()
      }
      catch (error) {
        if (error instanceof Error && error.name === 'TimeoutError')
          return
        throw error
      }
    },
  },
  {
    slug: 'app-settings-device-data-collection',
    path: '/app/com.demo.app/settings',
    auth: true,
    prepare: async (page) => {
      const fieldset = page.locator('[data-test="device-data-collection"]')
      try {
        await fieldset.waitFor({ state: 'visible', timeout: 5000 })
        await fieldset.locator('summary').click()
        await fieldset.scrollIntoViewIfNeeded()
      }
      catch (error) {
        if (error instanceof Error && error.name === 'TimeoutError')
          return
        throw error
      }
    },
  },
  {
    slug: 'app-settings-incompatible-alert-desktop',
    path: '/app/com.demo.app/settings',
    auth: true,
    prepare: async (page) => {
      await prepareIncompatibleAlertSection(page, { width: 1440, height: 900 })
    },
  },
  {
    slug: 'app-settings-incompatible-alert-mobile',
    path: '/app/com.demo.app/settings',
    auth: true,
    prepare: async (page) => {
      await prepareIncompatibleAlertSection(page, { width: 390, height: 844 })
    },
  },
  {
    slug: 'channel-incompatible-alert',
    path: '/app/com.demo.app/channel/1',
    auth: true,
    prepare: async (page) => {
      await dismissRemindMeLater(page)
      const target = process.env.VISUAL_DIFF_PHASE === 'after'
        ? page.getByRole('combobox', { name: 'Incompatible bundle alerts' })
        : page.getByText('Disable auto downgrade under native', { exact: true })
      await target.evaluate(element => element.scrollIntoView({ block: 'center' }))
    },
  },
  { slug: 'app-settings-access', path: '/app/com.demo.app/settings/access', auth: true },
  { slug: 'org-settings', path: '/settings/organization', auth: true },
  { slug: 'org-settings-team', path: '/settings/organization/members', auth: true },
  {
    slug: 'org-settings-team-mobile',
    path: '/settings/organization/members',
    auth: true,
    prepare: async (page) => {
      await page.setViewportSize({ width: 390, height: 844 })
    },
  },
  {
    slug: 'org-settings-team-mobile-open',
    path: '/settings/organization/members',
    auth: true,
    prepare: async (page) => {
      await page.setViewportSize({ width: 390, height: 844 })
      if (process.env.VISUAL_DIFF_PHASE === 'after') {
        const trigger = page.locator('[data-test="breadcrumb-settings-page"]')
        await trigger.waitFor({ state: 'visible' })
        await trigger.click()
        await page.locator('[data-test="breadcrumb-dropdown-menu"]').waitFor({ state: 'visible' })
      }
    },
  },
  { slug: 'org-settings-billing', path: '/settings/organization/plans', auth: true },
  {
    slug: 'org-settings-plans-terminal',
    path: '/settings/organization/plans',
    auth: true,
    prepare: page => scrollToFirstText(page, [/cloud terminal minutes, \d+ at a time/, /concurrent native builds/]),
  },
  {
    slug: 'org-settings-usage-terminal',
    path: '/settings/organization/usage',
    auth: true,
    prepare: page => scrollToFirstText(page, ['Cloud terminal', 'Build time']),
  },
  { slug: 'channels', path: '/app/com.demo.app/channels', auth: true },
  {
    // The create dialog offers the AI agent prompt under the name field.
    slug: 'channels-create-dialog',
    path: '/app/com.demo.app/channels',
    auth: true,
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Add', exact: true }).first().click()
      await page.locator('#dialog-v2-content input[type="text"]').waitFor()
      if (process.env.VISUAL_DIFF_PHASE === 'after')
        await page.locator('[data-test="ai-task-create-channel"]').waitFor()
    },
  },
  {
    // Bundle upload steps, with the AI agent card above the teammate invite.
    slug: 'bundles-new',
    path: '/app/com.demo.app/bundles/new',
    auth: true,
    prepare: async (page) => {
      if (process.env.VISUAL_DIFF_PHASE === 'after')
        await page.locator('[data-test="ai-task-upload-bundle"]').waitFor()
    },
  },
  {
    // Add app asks for the AI agent or the manual wizard first.
    slug: 'add-app-setup-mode',
    path: '/app/new',
    auth: true,
    prepare: async (page) => {
      if (process.env.VISUAL_DIFF_PHASE === 'after')
        await page.locator('[data-test="add-app-setup-mode"]').waitFor()
    },
  },
  {
    slug: 'add-app-ai',
    path: '/app/new',
    auth: true,
    prepare: async (page) => {
      if (process.env.VISUAL_DIFF_PHASE !== 'after')
        return
      await page.locator('[data-test="add-app-setup-mode-ai"]').click()
      await page.locator('[data-test="ai-task-add-app"]').waitFor()
    },
  },
  {
    slug: 'channels-empty',
    path: '/app/com.demo.app/channels',
    auth: true,
    prepare: async (page) => {
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await routeConsoleQuery(page, 'channels', route => route.fulfill(consoleQueryJson([], 0)))
      await page.reload()
      const introduction = page.locator('[data-test="channel-introduction"]')
      if (process.env.VISUAL_DIFF_PHASE === 'after') {
        await introduction.waitFor({ state: 'visible' })
        return
      }
      // The base can leave the loaded empty table visible while create permission resolves.
      await introduction
        .or(page.getByRole('cell', { name: 'No elements found', exact: true })).waitFor({ state: 'visible' })
    },
  },
  {
    slug: 'devices',
    path: '/app/com.demo.app/devices',
    auth: true,
    prepare: async (page) => {
      // Open Filters so reviewers see platform/bundle controls on head.
      // Base still uses the legacy dropdown, so fall back only when modal is absent.
      await page.getByRole('button', { name: /filters/i }).click()
      const modal = page.locator('[data-test="data-table-filters-modal"]')
      try {
        await modal.waitFor({ state: 'visible', timeout: 3000 })
      }
      catch {
        await page.getByText('Override', { exact: true }).waitFor({ state: 'visible' })
        return
      }
      await page.locator('[data-test="device-platform-filter"]').waitFor({ state: 'visible' })
      // Head has OS range filters; base from #2792 only has platform/bundle.
      const osFilter = page.locator('[data-test="device-os-version-filter"]')
      try {
        await osFilter.waitFor({ state: 'visible', timeout: 3000 })
      }
      catch {
        // Keep the platform/bundle modal screenshot on older bases.
      }
    },
  },
  { slug: 'observe', path: '/app/com.demo.app/observe/updater', auth: true },
  {
    slug: 'observe-updater-failures',
    path: '/app/com.demo.app/observe/updater',
    auth: true,
    prepare: async (page) => {
      // Seed data has no updater failures, so fixture the insights to show the populated layout.
      await mockUpdaterInsights(page)
      await page.goto('/app/com.demo.app/observe/updater?days=7')
      await page.getByRole('heading', { name: /Error categories|Failure types/ }).waitFor()
    },
  },
  {
    slug: 'observe-updater-failures-details',
    path: '/app/com.demo.app/observe/updater',
    auth: true,
    prepare: async (page) => {
      await mockUpdaterInsights(page)
      await page.goto('/app/com.demo.app/observe/updater?days=7')
      const heading = page.getByRole('heading', { name: /Error categories|Failure types/ })
      await heading.waitFor()
      await heading.evaluate(el => el.scrollIntoView({ block: 'start' }))
    },
  },
  {
    slug: 'observe-logs',
    path: '/app/com.demo.app/observe/logs',
    auth: true,
    prepare: async (page) => {
      // Open Actions so reviewers see the filter modal on head.
      // Base still uses the legacy dropdown, so fall back when modal is absent.
      const openButton = page.locator('[data-test="log-table-filters-open"]')
      if (await openButton.count()) {
        await openButton.click()
        await page.locator('[data-test="log-table-filters-modal"]').waitFor({ state: 'visible' })
        return
      }
      await page.getByRole('button', { name: /actions/i }).click()
      await page.getByText('All failures', { exact: true }).waitFor({ state: 'visible' })
    },
  },
  {
    slug: 'observe-native',
    path: '/app/com.demo.app/observe/native',
    auth: true,
    prepare: async (page) => {
      // Seed data has no native observe events, so fixture the stats to show the populated layout.
      await mockNativeObserveStats(page)
      await page.goto('/app/com.demo.app/observe/native')
      // Base renders "Action breakdown" as a heading, head as a detail tab.
      await page.getByRole('heading', { name: 'Action breakdown' }).or(page.getByRole('link', { name: 'Action breakdown', exact: true })).or(page.getByRole('button', { name: 'Action breakdown', exact: true })).first().waitFor()
    },
  },
  {
    slug: 'observe-native-actions',
    path: '/app/com.demo.app/observe/native',
    auth: true,
    prepare: async (page) => {
      await mockNativeObserveStats(page)
      await page.goto('/app/com.demo.app/observe/native')
      const heading = page.getByRole('heading', { name: 'Action breakdown' })
      const tab = page.getByRole('link', { name: 'Action breakdown', exact: true }).or(page.getByRole('button', { name: 'Action breakdown', exact: true })).first()
      await heading.or(tab).first().waitFor()
      // Head shows one detail table at a time behind third-level tabs; base stacks them.
      if (await tab.isVisible())
        await tab.click()
      else
        await heading.evaluate(el => el.scrollIntoView({ block: 'start' }))
    },
  },
  { slug: 'observe-compatibility', path: '/app/com.demo.app/observe/compatibility', auth: true },
  {
    slug: 'observe-compatibility-mobile',
    path: '/app/com.demo.app/observe/compatibility',
    auth: true,
    prepare: async (page) => {
      await page.setViewportSize({ width: 390, height: 844 })
    },
  },
  { slug: 'observe-plugins', path: '/app/com.demo.app/observe/plugins', auth: true },
  {
    slug: 'channel-statistics',
    path: '/app/com.demo.app/channel/1/statistics',
    auth: true,
  },
  {
    slug: 'api-keys-app-preview',
    path: '/apikeys',
    auth: true,
    prepare: async (page) => {
      const createKey = page.locator('[data-test="create-key"]')
      await createKey.waitFor({ state: 'visible', timeout: 30_000 })
      await createKey.click()
      const appOnlyScope = page.locator('[data-test="create-key-app-only-scope"]')
      if (await appOnlyScope.count())
        await appOnlyScope.check()
    },
  },
  {
    slug: 'api-keys-secure-column',
    path: '/apikeys',
    auth: true,
    prepare: async (page) => {
      const createKey = page.locator('[data-test="create-key"]')
      await createKey.waitFor({ state: 'visible', timeout: 30_000 })
      // Seed includes hashed + plain keys for test@capgo.app — wait for the table body.
      await page.locator('table tbody tr').first().waitFor({ state: 'visible', timeout: 30_000 })
      const hashed = page.getByLabel('Secure key (hidden)').or(page.getByText('Secure key (hidden)'))
      await hashed.first().waitFor({ state: 'visible', timeout: 30_000 })
    },
  },
  {
    slug: 'org-webhooks-mcp-desktop',
    path: '/settings/organization/webhooks/',
    auth: true,
    prepare: async (page) => {
      await prepareOrgWebhooksMcpScreenshot(page, { width: 1440, height: 900 })
    },
  },
  {
    slug: 'org-webhooks-mcp-mobile',
    path: '/settings/organization/webhooks/',
    auth: true,
    prepare: async (page) => {
      await prepareOrgWebhooksMcpScreenshot(page, { width: 390, height: 844 }, true)
    },
  },
  {
    slug: 'mcp-connect',
    path: '/mcp',
    auth: true,
    prepare: async (page) => {
      // /mcp does not exist on the base commit yet: the "before" capture shows the 404 page.
      if (process.env.VISUAL_DIFF_PHASE !== 'after')
        return
      await page.locator('[data-test="mcp-connect-card"]').waitFor({ state: 'visible', timeout: 30_000 })
    },
  },
  {
    // A paid org over its plan with no credits: updates stop, so the navbar status is red.
    slug: 'org-billing-limit-reached',
    path: '/dashboard',
    auth: true,
    prepare: async (page) => {
      await page.route('**/private/config', route => route.fulfill({ json: { stripeEnabled: true } }))
      await routeConsoleQuery(page, 'get_orgs_v7', route => forwardConsoleQuery(route, (org: any) => ({ ...org, paying: true, trial_left: 0, can_use_more: false, credit_available: 0 })))
      await page.reload()
      await page.locator('[data-test="org-billing-status"]').first().waitFor({ state: 'visible', timeout: 30_000 })
    },
  },
  {
    // The first channel tab holds the channel settings.
    slug: 'channel-settings-tab',
    path: '/app/com.demo.app/channel/1',
    auth: true,
    prepare: async (page) => {
      await dismissRemindMeLater(page)
      await page.getByText('Disable auto downgrade under native', { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
    },
  },
  {
    slug: 'org-webhook-create-form',
    path: '/settings/organization/webhooks',
    auth: true,
    prepare: async (page) => {
      await dismissRemindMeLater(page)
      await page.getByRole('button', { name: 'Add webhook' }).first().click()
      await page.locator('dialog[open]').first().waitFor({ state: 'visible', timeout: 30_000 })
    },
  },
  {
    // The delete organization dialog names its destructive action.
    slug: 'org-delete-dialog',
    path: '/settings/organization',
    auth: true,
    prepare: async (page) => {
      await dismissRemindMeLater(page)
      await page.getByRole('button', { name: 'Delete organization', exact: true }).last().click()
      await page.locator('[data-test="confirm-button"]').waitFor({ state: 'visible', timeout: 30_000 })
    },
  },
  {
    // The set-password submit button uses a specific password action label.
    slug: 'onboarding-set-password',
    path: '/onboarding/set_password#refresh_token=visual-diff-token',
    auth: false,
    beforeNavigate: async (page) => {
      await page.route('**/private/console/auth/token**', route => route.fulfill({
        status: 200,
        json: {
          access_token: 'visual-diff',
          refresh_token: 'visual-diff-token',
          expires_in: 3600,
          token_type: 'bearer',
          user: { id: '00000000-0000-0000-0000-000000000000' },
        },
      }))
    },
    prepare: async (page) => {
      await page.locator('#set-password').waitFor({ state: 'visible', timeout: 30_000 })
    },
  },
  {
    slug: 'mcp-oauth-authorize-no-popups',
    keepSupportPrompt: true,
    path: `/oauth/authorize?request=${MCP_OAUTH_VISUAL_REQUEST}`,
    auth: true,
    beforeNavigate: async (page) => {
      await withoutSupportUsernames(page)
      await page.route('**/private/mcp_oauth?**', route => route.fulfill({
        json: {
          request: MCP_OAUTH_VISUAL_REQUEST,
          client_id: 'visual-client',
          client_name: 'Claude',
          redirect_host: 'claude.ai',
          expires_at: '2999-01-01T00:00:00Z',
        },
      }))
    },
    prepare: page => prepareAuthFlowWithoutPopups(page, async (page) => {
      await page.getByText('Claude').first().waitFor({ state: 'visible', timeout: 30_000 })
    }),
  },
  {
    slug: 'connect-no-popups',
    keepSupportPrompt: true,
    path: '/connect',
    auth: true,
    beforeNavigate: withoutSupportUsernames,
    prepare: page => prepareAuthFlowWithoutPopups(page, async (page) => {
      await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {})
    }),
  },
  {
    slug: 'organization-group-edit',
    path: '/settings/organization/groups',
    auth: true,
    prepare: async (page) => {
      // No group is seeded: create one with fictional data through the UI unless an
      // earlier capture on the same backend already did, then open that group.
      const groupName = 'Visual Diff Group'
      const groupRow = page.locator('#custom_table tbody tr').filter({ has: page.getByText(groupName, { exact: true }) })
      const waitForGroupList = async () => {
        await page.locator('#custom_table').waitFor({ state: 'visible', timeout: 120_000 })
        await page.locator('#custom_table .animate-pulse').first().waitFor({ state: 'detached', timeout: 120_000 }).catch(() => {})
        await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {})
      }
      await waitForGroupList()
      if (await groupRow.count() === 0) {
        await page.goto('/settings/organization/groups/new')
        await page.locator('#group-edit-name').fill(groupName)
        await page.locator('#group-edit-description').fill('Fictional group used for visual diffs')
        await page.getByRole('button', { name: 'Create', exact: true }).click()
        await page.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 120_000 })
        await waitForGroupList()
      }
      await groupRow.first().waitFor({ state: 'visible', timeout: 120_000 })
      await groupRow.first().locator('a[href^="/settings/organization/groups/"]').or(groupRow.first().getByTitle('Manage', { exact: true })).first().click()
      await page.waitForFunction(
        name => (document.querySelector('#group-edit-name') as HTMLInputElement | null)?.value === name,
        groupName,
        { timeout: 120_000 },
      )
    },
  },
]

export const visualDiffViewport = {
  width: 1280,
  height: 720,
} as const
