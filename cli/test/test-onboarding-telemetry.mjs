#!/usr/bin/env node
import assert from 'node:assert/strict'
import { trackBuilderOnboardingAction, trackBuilderOnboardingAppSelection, trackBuilderOnboardingCancelled, trackBuilderOnboardingLogin, trackBuilderOnboardingStep } from '../src/build/onboarding/telemetry.ts'
import { describeOnboardingError } from '../src/build/onboarding/error-categories.ts'
import { saveImportDistributionAnswer, trackImportDistributionShown } from '../src/build/onboarding/ui/import-distribution-analytics.ts'


console.log('🧪 Testing onboarding telemetry...\n')

const originalFetch = globalThis.fetch

// Mock fetch so /private/config resolves (500 → silent fallback) and every
// /private/events POST is captured for assertions. Returns the captured
// requests so each case can find its own event payload.
function installFetchMock() {
  const requests = []
  globalThis.fetch = async (url, init) => {
    requests.push({ init, url: String(url) })
    if (String(url).endsWith('/private/config'))
      return new Response('', { status: 500 })
    return new Response('{}', {
      headers: { 'Content-Type': 'application/json' },
      status: 200,
    })
  }

  return requests
}

function findEventBody(requests) {
  const eventRequest = requests.find(request => request.url.endsWith('/private/events'))
  assert.ok(eventRequest, 'Expected a telemetry request to /private/events')
  assert.equal(eventRequest.init.method, 'POST')
  assert.equal(eventRequest.init.headers.capgkey, 'capgo-key')
  assert.equal(eventRequest.init.headers['Content-Type'], 'application/json')
  assert.equal(eventRequest.init.signal instanceof AbortSignal, true)
  const body = JSON.parse(eventRequest.init.body)
  // The shared global analytics props ride in nonPersonTags on every event.
  assert.equal(typeof body.nonPersonTags.os_release, 'string', 'global os_release tag present')
  assert.equal(typeof body.nonPersonTags.os_platform, 'string', 'global os_platform tag present')
  assert.equal(typeof body.nonPersonTags.os_arch, 'string', 'global os_arch tag present')
  assert.equal(typeof body.nonPersonTags.cli_version, 'string', 'global cli_version tag present')
  return body
}

try {
  // The new login event is sent only after the caller has a validated key.
  {
    const requests = installFetchMock()
    await trackBuilderOnboardingLogin({
      apikey: 'capgo-key',
      appId: 'com.example.app',
      journeyId: 'bj_login-1',
      method: 'paste',
      retryCount: 1,
      durationMs: 1234,
    })
    const body = findEventBody(requests)
    assert.equal(body.event, 'Builder Onboarding Login')
    assert.equal(body.channel, 'builder-onboarding')
    assert.equal(body.org_id, undefined)
    assert.deepEqual(body.tags, {
      app_id: 'com.example.app',
      journey_id: 'bj_login-1',
      method: 'paste',
      retry_count: 1,
      duration_ms: 1234,
    })
    assert.equal(JSON.stringify(body).includes('capgo-key'), false)
  }

  {
    const requests = installFetchMock()
    await trackBuilderOnboardingAppSelection({
      apikey: 'capgo-key',
      appId: 'com.example.app',
      journeyId: 'bj_app-selection-1',
      phase: 'resolved',
      result: 'selected',
      source: 'closest_list',
      visibleCount: 4,
    })
    const body = findEventBody(requests)
    assert.equal(body.event, 'Builder Onboarding App Selection')
    assert.deepEqual(body.tags, {
      app_id: 'com.example.app',
      journey_id: 'bj_app-selection-1',
      phase: 'resolved',
      result: 'selected',
      source: 'closest_list',
      visible_app_count: 4,
    })
    assert.equal(JSON.stringify(body).includes('capgo-key'), false)
  }

  // ── Env opt-out prevents direct onboarding telemetry sends ──────────────────
  {
    const requests = installFetchMock()
    const previousTelemetryOptOut = process.env.CAPGO_DISABLE_TELEMETRY
    process.env.CAPGO_DISABLE_TELEMETRY = 'true'
    try {
      await trackBuilderOnboardingLogin({
        apikey: 'capgo-key',
        appId: 'com.example.app',
        journeyId: 'bj_login-opt-out',
        method: 'browser',
        retryCount: 0,
        durationMs: 100,
      })
      await trackBuilderOnboardingAppSelection({
        apikey: 'capgo-key',
        appId: 'com.example.app',
        journeyId: 'bj_app-selection-opt-out',
        phase: 'shown',
        visibleCount: 1,
      })
      await trackBuilderOnboardingAction({
        action: 'android_sa_method_selected',
        apikey: 'capgo-key',
        appId: 'com.example.app',
        orgId: 'org-id',
        journeyId: 'bj_journey-opt-out',
        platform: 'android',
        step: 'service-account-method-select',
      })
    }
    finally {
      if (previousTelemetryOptOut === undefined)
        delete process.env.CAPGO_DISABLE_TELEMETRY
      else
        process.env.CAPGO_DISABLE_TELEMETRY = previousTelemetryOptOut
    }
    assert.equal(requests.length, 0, 'telemetry opt-out prevents config and event requests')
    console.log('✅ Env opt-out prevents builder onboarding telemetry')
  }

  // ── Action event carries the journey id ───────────────────────────────────
  {
    const requests = installFetchMock()
    await trackBuilderOnboardingAction({
      action: 'android_sa_method_selected',
      apikey: 'capgo-key',
      appId: 'com.example.app',
      orgId: 'org-id',
      journeyId: 'bj_journey-1',
      replaySessionId: 'build-onboarding-replay-1',
      platform: 'android',
      step: 'service-account-method-select',
      tags: {
        accepted: true,
        action: 'caller_action',
        app_id: 'caller_app',
        attempt: 1,
        method: 'existing',
        platform: 'ios',
        step: 'caller-step',
      },
    })

    const body = findEventBody(requests)
    assert.equal(body.event, 'Builder Onboarding Action')
    assert.equal(body.channel, 'builder-onboarding')
    assert.equal('icon' in body, false)
    assert.equal('notify' in body, false)
    assert.equal('parser' in body, false)
    assert.equal(body.org_id, 'org-id')
    assert.equal(body.tracking_version, 2)
    assert.deepEqual(body.tags, {
      accepted: 'true',
      action: 'android_sa_method_selected',
      app_id: 'com.example.app',
      attempt: '1',
      $session_id: 'build-onboarding-replay-1',
      journey_id: 'bj_journey-1',
      method: 'existing',
      platform: 'android',
      step: 'service-account-method-select',
    })
    console.log('✅ Action event carries journey_id')
  }

  // ── CLI setup start uses the shared action envelope ───────────────────────
  {
    const requests = installFetchMock()
    await trackBuilderOnboardingAction({
      action: 'start_setup',
      apikey: 'capgo-key',
      appId: 'com.example.app',
      orgId: 'org-id',
      journeyId: 'bj_start-setup',
      platform: 'ios',
      step: 'welcome',
      tags: { source: 'cli' },
    })

    const body = findEventBody(requests)
    assert.equal(body.event, 'Builder Onboarding Action')
    assert.equal(body.org_id, 'org-id')
    assert.deepEqual(body.tags, {
      action: 'start_setup',
      app_id: 'com.example.app',
      journey_id: 'bj_start-setup',
      platform: 'ios',
      source: 'cli',
      step: 'welcome',
    })
    console.log('✅ CLI setup start action payload')
  }

  // ── iOS setup question uses reusable action payloads ──────────────────────
  for (const [action, choice, reason] of [
    ['question_shown', undefined],
    ['question_answered', 'create-new'],
    ['question_answered', 'import-existing'],
    ['question_skipped', 'create-new', 'non_macos_auto_create_new'],
  ]) {
    const requests = installFetchMock()
    await trackBuilderOnboardingAction({
      action,
      apikey: 'capgo-key',
      appId: 'com.example.app',
      orgId: 'org-id',
      journeyId: 'bj_ios-setup',
      replaySessionId: 'build-onboarding-replay-ios',
      platform: 'ios',
      step: 'setup-method-select',
      tags: { attempt_id: 'bj_ios-setup', question_id: 'ios_setup_method', ...(choice && { choice }), ...(reason && { reason }) },
    })

    const body = findEventBody(requests)
    assert.equal(body.event, 'Builder Onboarding Action')
    assert.equal(body.org_id, 'org-id')
    assert.equal(body.tracking_version, 2)
    assert.deepEqual(body.tags, {
      $session_id: 'build-onboarding-replay-ios',
      action,
      app_id: 'com.example.app',
      attempt_id: 'bj_ios-setup',
      ...(choice && { choice }),
      journey_id: 'bj_ios-setup',
      platform: 'ios',
      question_id: 'ios_setup_method',
      ...(reason && { reason }),
      step: 'setup-method-select',
    })
  }
  console.log('✅ iOS setup question action payloads')

  // The TUI tracks the import fork on display and only after persistence.
  for (const [value, choice] of [
    ['app_store', 'app_store'],
    ['ad_hoc', 'ad_hoc'],
    ['__cancel__', 'switch_to_create_new'],
  ]) {
    const requests = installFetchMock()
    const sends = []
    const trackAction = (action, tags) => sends.push(trackBuilderOnboardingAction({
      action,
      apikey: 'capgo-key',
      appId: 'com.example.app',
      orgId: 'org-id',
      journeyId: 'bj_ios-import',
      replaySessionId: 'build-onboarding-replay-ios',
      platform: 'ios',
      step: 'import-distribution-mode',
      tags,
    }))
    trackImportDistributionShown('bj_ios-import', trackAction)
    let saved = false
    await saveImportDistributionAnswer(async () => { saved = true }, value, 'bj_ios-import', (action, tags) => {
      assert.equal(saved, true, 'answer is tracked after save')
      trackAction(action, tags)
    })
    await Promise.all(sends)
    const bodies = requests.filter(request => request.url.endsWith('/private/events')).map(request => JSON.parse(request.init.body))
    assert.equal(bodies.length, 2)
    for (const [index, action] of ['question_shown', 'question_answered'].entries()) {
      const body = bodies.find(body => body.tags.action === action)
      assert.equal(body.event, 'Builder Onboarding Action')
      assert.equal(body.org_id, 'org-id')
      assert.deepEqual(body.tags, {
        $session_id: 'build-onboarding-replay-ios',
        action,
        app_id: 'com.example.app',
        attempt_id: 'bj_ios-import',
        ...(index === 1 && { choice }),
        journey_id: 'bj_ios-import',
        platform: 'ios',
        question_id: 'ios_import_distribution',
        step: 'import-distribution-mode',
      })
    }
  }
  {
    const actions = []
    await assert.rejects(saveImportDistributionAnswer(async () => { throw new Error('save failed') }, 'ad_hoc', 'bj_ios-import', (...args) => actions.push(args)))
    assert.equal(actions.length, 0, 'failed save emits no answered event')
    await saveImportDistributionAnswer(async () => {}, '__cancel__', 'bj_ios-import', () => { throw new Error('telemetry failed') })
    assert.doesNotThrow(() => trackImportDistributionShown('bj_ios-import', () => { throw new Error('telemetry failed') }))
  }
  console.log('✅ iOS import distribution question actions and save ordering')

  // ── iOS credential actions carry checklist correlation without secrets ─────
  for (const { action, step, extraTags } of [
    { action: 'credential_verified', step: 'verifying-key', extraTags: {} },
    { action: 'credential_verification_failed', step: 'asc-key-generating', extraTags: { source: 'guided_helper' } },
    { action: 'credential_verification_failed', step: 'verifying-key', extraTags: { source: 'cli_verifier', error_category: 'apple_api_forbidden' } },
  ]) {
    const requests = installFetchMock()
    await trackBuilderOnboardingAction({
      action,
      apikey: 'capgo-key',
      appId: 'com.example.app',
      orgId: 'org-id',
      journeyId: 'bj_ios-credential',
      replaySessionId: 'build-onboarding-replay-credential',
      platform: 'ios',
      step,
      tags: {
        credential: 'ios_app_store_connect_api_key',
        attempt_id: 'bj_ios-credential',
        ...extraTags,
      },
    })

    const body = findEventBody(requests)
    assert.equal(body.event, 'Builder Onboarding Action')
    assert.equal(body.org_id, 'org-id')
    assert.deepEqual(body.tags, {
      $session_id: 'build-onboarding-replay-credential',
      action,
      app_id: 'com.example.app',
      attempt_id: 'bj_ios-credential',
      credential: 'ios_app_store_connect_api_key',
      journey_id: 'bj_ios-credential',
      platform: 'ios',
      step,
      ...extraTags,
    })
  }
  console.log('✅ iOS credential action correlation and safe tags')

  // ── iOS profile preparation carries the complete checklist envelope ───────
  {
    const requests = installFetchMock()
    await trackBuilderOnboardingAction({
      action: 'profile_prepared',
      apikey: 'capgo-key',
      appId: 'com.example.app',
      orgId: 'org-id',
      journeyId: 'bj_ios-profile',
      platform: 'ios',
      step: 'import-exporting',
      tags: {
        attempt_id: 'bj_ios-profile',
        source: 'imported',
      },
    })

    const body = findEventBody(requests)
    assert.equal(body.event, 'Builder Onboarding Action')
    assert.equal(body.org_id, 'org-id')
    assert.deepEqual(body.tags, {
      action: 'profile_prepared',
      app_id: 'com.example.app',
      attempt_id: 'bj_ios-profile',
      journey_id: 'bj_ios-profile',
      platform: 'ios',
      source: 'imported',
      step: 'import-exporting',
    })
  }
  console.log('✅ iOS profile preparation action payload')

  // ── Step event carries the journey id ─────────────────────────────────────
  {
    const requests = installFetchMock()
    await trackBuilderOnboardingStep({
      apikey: 'capgo-key',
      appId: 'com.example.app',
      orgId: 'org-id',
      journeyId: 'bj_journey-2',
      replaySessionId: 'build-onboarding-replay-2',
      platform: 'ios',
      step: 'api-key-instructions',
      durationMs: 1234,
      durationStep: 'welcome',
    })

    const body = findEventBody(requests)
    assert.equal(body.event, 'Builder Onboarding Step')
    assert.equal(body.channel, 'builder-onboarding')
    assert.deepEqual(body.tags, {
      $session_id: 'build-onboarding-replay-2',
      app_id: 'com.example.app',
      duration_ms: '1234',
      duration_step: 'welcome',
      journey_id: 'bj_journey-2',
      platform: 'ios',
      step: 'api-key-instructions',
    })
    console.log('✅ Step event carries journey_id')
  }

  // ── Quit event: full payload (platform + last step + duration) ─────────────
  {
    const requests = installFetchMock()
    await trackBuilderOnboardingCancelled({
      apikey: 'capgo-key',
      appId: 'com.example.app',
      orgId: 'org-id',
      journeyId: 'bj_journey-3',
      replaySessionId: 'build-onboarding-replay-3',
      platform: 'ios',
      lastStep: 'verifying-key',
      durationMs: 9876.4,
    })

    const body = findEventBody(requests)
    assert.equal(body.event, 'Builder Onboarding Quit')
    assert.equal(body.channel, 'builder-onboarding')
    assert.equal('icon' in body, false)
    assert.equal('notify' in body, false)
    assert.equal('parser' in body, false)
    assert.equal(body.org_id, 'org-id')
    assert.equal(body.tracking_version, 2)
    assert.deepEqual(body.tags, {
      $session_id: 'build-onboarding-replay-3',
      app_id: 'com.example.app',
      duration_ms: '9876', // rounded
      journey_id: 'bj_journey-3',
      last_step: 'verifying-key',
      platform: 'ios',
    })
    console.log('✅ Quit event carries journey_id, last_step, duration_ms, platform')
  }

  // ── Quit event: minimal payload (quit before choosing a platform) ──────────
  {
    const requests = installFetchMock()
    await trackBuilderOnboardingCancelled({
      apikey: 'capgo-key',
      appId: 'com.example.app',
      journeyId: 'bj_journey-4',
      // no platform, no lastStep, no orgId, no durationMs
    })

    const body = findEventBody(requests)
    assert.equal(body.event, 'Builder Onboarding Quit')
    assert.equal(body.org_id, undefined)
    // Only the always-present tags survive; the optional dimensions are omitted
    // rather than sent as empty/undefined strings.
    assert.deepEqual(body.tags, {
      app_id: 'com.example.app',
      journey_id: 'bj_journey-4',
    })
    console.log('✅ Quit event omits optional dimensions when quitting pre-platform')
  }

  console.log('\n✅ Onboarding telemetry tests passed')
}
finally {
  globalThis.fetch = originalFetch
}

// describeOnboardingError: only closed-set values, never the error text.
{
  const gcp = describeOnboardingError(
    new Error('Google API 401 at https://cloudresourcemanager.googleapis.com/v3/projects: UNAUTHENTICATED: Request had invalid credentials for someone@example.com'),
    'gcp-setup-running',
  )
  assert.deepEqual(gcp, { error_kind: 'unauthorized', retry_step: 'gcp-setup-running', error_code: 'UNAUTHENTICATED', error_status: '401' })

  const eperm = describeOnboardingError(
    Object.assign(new Error('EPERM: operation not permitted, rename \'C:\\Users\\someone\\a.tmp\' -> \'C:\\Users\\someone\\a.json\''), { code: 'EPERM' }),
    'keystore-new-password-method',
  )
  assert.deepEqual(eperm, { error_kind: 'unknown', retry_step: 'keystore-new-password-method', error_code: 'EPERM' })

  assert.deepEqual(describeOnboardingError('Google token exchange failed (400): invalid_grant'), { error_kind: 'validation_error', error_status: '400' })
  assert.deepEqual(describeOnboardingError({ status: 403 }, null), { error_kind: 'forbidden', error_status: '403' })
  assert.deepEqual(describeOnboardingError(new Error('Google API request to https://x timed out after 30000ms')), { error_kind: 'timeout' })
  assert.deepEqual(describeOnboardingError('File not found: /Users/someone/secret/release.jks'), { error_kind: 'unknown' })
  // User-supplied paths must not be read as a status or a code.
  assert.deepEqual(describeOnboardingError('File not found: /tmp/(401)/release.jks'), { error_kind: 'unknown' })
  assert.deepEqual(describeOnboardingError('File not found: /tmp/Google API 401 at /release.jks'), { error_kind: 'unknown' })
  assert.deepEqual(describeOnboardingError('File not found: /home/u/EPERM/key.p8'), { error_kind: 'unknown' })
  assert.deepEqual(describeOnboardingError('File not found: C:\\keys\\NOT_FOUND\\key.p8'), { error_kind: 'unknown' })
  assert.deepEqual(describeOnboardingError('File not found: /tmp/ EPERM /key.p8'), { error_kind: 'unknown' })
  assert.deepEqual(describeOnboardingError('Failed to save progress: EBUSY: resource busy or locked'), { error_kind: 'unknown', error_code: 'EBUSY' })
  assert.deepEqual(describeOnboardingError({ code: 'ENOSPC', message: 'disk full' }), { error_kind: 'unknown', error_code: 'ENOSPC' })
  assert.deepEqual(describeOnboardingError('Apple API error (403): Forbidden — Access denied (FORBIDDEN_ERROR)'), { error_kind: 'forbidden', error_status: '403' })
  assert.deepEqual(describeOnboardingError('Apple API error: HTTP 401 Unauthorized'), { error_kind: 'unauthorized', error_status: '401' })
  assert.deepEqual(describeOnboardingError('Play API 403 at https://x: PERMISSION_DENIED: nope'), { error_kind: 'forbidden', error_code: 'PERMISSION_DENIED', error_status: '403' })
  assert.deepEqual(describeOnboardingError('Capgo builder config fetch failed (503 from https://x): down'), { error_kind: 'server_error', error_status: '503' })
  for (const tags of [gcp, eperm]) {
    for (const value of Object.values(tags))
      assert.doesNotMatch(value, /someone|example\.com|googleapis|Users/, 'no error text in tags')
  }

  const requests = installFetchMock()
  await trackBuilderOnboardingStep({ apikey: 'capgo-key', appId: 'com.example.app', orgId: 'org', journeyId: 'j', platform: 'android', step: 'error', errorCategory: 'unknown', errorDetails: { ...gcp, step: 'spoofed' } })
  const body = findEventBody(requests)
  assert.equal(body.tags.retry_step, 'gcp-setup-running')
  assert.equal(body.tags.error_status, '401')
  assert.equal(body.tags.step, 'error', 'details cannot override core tags')
  globalThis.fetch = originalFetch
  console.log('✅ onboarding error details are closed-set tags')
}
