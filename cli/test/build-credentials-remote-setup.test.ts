import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RemoteCredentialsStatus } from '../src/build/credentials-remote'
import { afterEach, describe, expect, it } from 'bun:test'
import React from 'react'
import {
  detectProjectIosSignableBundleIds,
  fetchRemoteIosApps,
  inspectRemoteIosCredentials,
  lookupRemoteIosCredentials,
  needsRemoteProfileSetup,
  parseRemoteIosDistribution,
  setupRemoteAndroidSigning,
  setupRemoteIosSigning,
} from '../src/build/credentials-remote'
import { iosViewForStep, runIosEffect } from '../src/build/onboarding/ios/flow'
import { getPhaseLabel, STEP_PROGRESS } from '../src/build/onboarding/types'
import { routeFreshIosEntryStep } from '../src/build/onboarding/ui/setup-method-route'
import { RemoteCredentialsSelectStep, SettingUpRemoteSigningStep } from '../src/build/onboarding/ui/steps/ios-credentials'
import { BODY_BUDGET_ROWS, frameRows, renderFrameText } from './helpers/frame-fit.mjs'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('inspectRemoteIosCredentials', () => {
  it('detects a saved App Store Connect API key with missing certificate and profile', () => {
    const status: RemoteCredentialsStatus = {
      app_id: 'com.example.app',
      platforms: [
        {
          platform: 'ios',
          configured: true,
          updated_at: '2026-12-10T14:24:00.000Z',
          summary: {
            platform: 'ios',
            keys: ['APPLE_KEY_ID', 'APPLE_ISSUER_ID', 'APPLE_KEY_CONTENT', 'P12_PASSWORD'],
            missing: ['BUILD_CERTIFICATE_BASE64', 'CAPGO_IOS_PROVISIONING_MAP', 'APP_STORE_CONNECT_TEAM_ID'],
            ios_upload_auth: 'app_store_connect_api_key',
          },
        },
        { platform: 'android', configured: false },
      ],
    }

    const info = inspectRemoteIosCredentials(status)
    expect(info.configured).toBe(true)
    expect(info.hasAscApiKey).toBe(true)
    expect(info.ready).toBe(false)
    expect(info.missing).toEqual(['BUILD_CERTIFICATE_BASE64', 'CAPGO_IOS_PROVISIONING_MAP', 'APP_STORE_CONNECT_TEAM_ID'])
    expect(info.updatedAt).toBe('2026-12-10T14:24:00.000Z')
  })

  it('detects ASC API key from key names even if ios_upload_auth is omitted', () => {
    const status: RemoteCredentialsStatus = {
      app_id: 'com.example.app',
      platforms: [
        {
          platform: 'ios',
          configured: true,
          summary: {
            platform: 'ios',
            keys: ['APPLE_KEY_ID', 'APPLE_ISSUER_ID', 'APPLE_KEY_CONTENT'],
            missing: ['BUILD_CERTIFICATE_BASE64'],
          },
        },
      ],
    }

    const info = inspectRemoteIosCredentials(status)
    expect(info.hasAscApiKey).toBe(true)
    expect(info.ready).toBe(false)
  })

  it('marks stored credentials ready when missing is empty', () => {
    const status: RemoteCredentialsStatus = {
      app_id: 'com.example.app',
      platforms: [
        {
          platform: 'ios',
          configured: true,
          summary: {
            platform: 'ios',
            keys: ['APPLE_KEY_ID', 'APPLE_ISSUER_ID', 'APPLE_KEY_CONTENT', 'BUILD_CERTIFICATE_BASE64', 'P12_PASSWORD', 'CAPGO_IOS_PROVISIONING_MAP', 'APP_STORE_CONNECT_TEAM_ID'],
            missing: [],
            app_store_connect_team_id: 'TEAM123456',
          },
        },
      ],
    }

    const info = inspectRemoteIosCredentials(status)
    expect(info.configured).toBe(true)
    expect(info.hasAscApiKey).toBe(true)
    expect(info.ready).toBe(true)
    expect(info.teamId).toBe('TEAM123456')
  })

  it('returns unconfigured when ios is absent or incomplete without ASC key', () => {
    const unconfigured = inspectRemoteIosCredentials({
      app_id: 'com.example.app',
      platforms: [{ platform: 'ios', configured: false }],
    })
    expect(unconfigured).toEqual({ configured: false, hasAscApiKey: false, ready: false, keys: [], missing: [], provisioningBundleIds: [] })

    const partial = inspectRemoteIosCredentials({
      app_id: 'com.example.app',
      platforms: [{
        platform: 'ios',
        configured: true,
        summary: {
          platform: 'ios',
          keys: ['APPLE_KEY_ID', 'APPLE_ISSUER_ID'],
          missing: ['APPLE_KEY_CONTENT', 'BUILD_CERTIFICATE_BASE64'],
        },
      }],
    })
    expect(partial.configured).toBe(true)
    expect(partial.hasAscApiKey).toBe(false)
    expect(partial.ready).toBe(false)
  })

  it('requires remote signing setup when stored profiles do not cover the target Release bundle ID', () => {
    const status: RemoteCredentialsStatus = {
      app_id: 'com.example.app',
      platforms: [
        {
          platform: 'ios',
          configured: true,
          summary: {
            platform: 'ios',
            keys: ['APPLE_KEY_ID', 'APPLE_ISSUER_ID', 'APPLE_KEY_CONTENT', 'BUILD_CERTIFICATE_BASE64', 'P12_PASSWORD', 'CAPGO_IOS_PROVISIONING_MAP', 'APP_STORE_CONNECT_TEAM_ID'],
            missing: [],
            ios_upload_auth: 'app_store_connect_api_key',
            provisioning_profiles: [{ bundle_id: 'com.example.old', name: 'Capgo com.example.old AppStore', expires_at: null }],
          },
        },
      ],
    }

    const covered = inspectRemoteIosCredentials(status, 'com.example.old')
    expect(covered.ready).toBe(true)
    expect(covered.provisioningBundleIds).toEqual(['com.example.old'])
    expect(needsRemoteProfileSetup(covered, 'com.example.old')).toBe(false)
    expect(needsRemoteProfileSetup(covered, 'com.example.new')).toBe(true)

    const uncovered = inspectRemoteIosCredentials(status, 'com.example.new')
    expect(uncovered.ready).toBe(false)
    expect(uncovered.hasAscApiKey).toBe(true)
    expect(uncovered.missing).toContain('CAPGO_IOS_PROVISIONING_MAP')
    expect(needsRemoteProfileSetup(uncovered, 'com.example.new')).toBe(true)

    // Multi-target coverage: extension target missing from provisioning_profiles requires setup.
    const multiTarget = inspectRemoteIosCredentials(status, ['com.example.old', 'com.example.old.NotificationService'])
    expect(multiTarget.ready).toBe(false)
    expect(needsRemoteProfileSetup(covered, ['com.example.old', 'com.example.old.NotificationService'])).toBe(true)
  })

  it('excludes known-expired provisioning profiles from readiness and preserves iosDistribution', () => {
    const nowMs = Date.parse('2026-12-10T12:00:00.000Z')
    const expiredStatus: RemoteCredentialsStatus = {
      app_id: 'com.example.app',
      platforms: [
        {
          platform: 'ios',
          configured: true,
          summary: {
            platform: 'ios',
            keys: ['APPLE_KEY_ID', 'APPLE_ISSUER_ID', 'APPLE_KEY_CONTENT', 'BUILD_CERTIFICATE_BASE64', 'P12_PASSWORD', 'CAPGO_IOS_PROVISIONING_MAP', 'APP_STORE_CONNECT_TEAM_ID'],
            missing: [],
            ios_distribution: 'ad_hoc',
            ios_upload_auth: 'app_store_connect_api_key',
            provisioning_profiles: [{ bundle_id: 'com.example.app', name: 'Capgo com.example.app AdHoc', expires_at: '2026-12-01T00:00:00.000Z' }],
          },
        },
      ],
    }

    const expiredInfo = inspectRemoteIosCredentials(expiredStatus, 'com.example.app', nowMs)
    expect(expiredInfo.ready).toBe(false)
    expect(expiredInfo.provisioningBundleIds).toEqual([])
    expect(expiredInfo.iosDistribution).toBe('ad_hoc')
    expect(needsRemoteProfileSetup(expiredInfo, 'com.example.app')).toBe(true)

    expiredStatus.platforms[0].summary!.provisioning_profiles![0].expires_at = '2027-12-01T00:00:00.000Z'
    const validInfo = inspectRemoteIosCredentials(expiredStatus, 'com.example.app', nowMs)
    expect(validInfo.ready).toBe(true)
    expect(validInfo.provisioningBundleIds).toEqual(['com.example.app'])
    expect(validInfo.iosDistribution).toBe('ad_hoc')
    expect(needsRemoteProfileSetup(validInfo, 'com.example.app')).toBe(false)
  })
})

describe('lookupRemoteIosCredentials and setupRemote*Signing', () => {
  it('lookupRemoteIosCredentials queries GET /build/credentials and returns usable ASC key info', async () => {
    const calls: Array<{ url: string, method: string, auth: string | null }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      calls.push({ url: String(input), method: init?.method ?? 'GET', auth: headers.get('authorization') })
      return new Response(JSON.stringify({
        app_id: 'com.example.app',
        platforms: [{
          platform: 'ios',
          configured: true,
          summary: {
            platform: 'ios',
            keys: ['APPLE_KEY_ID', 'APPLE_ISSUER_ID', 'APPLE_KEY_CONTENT'],
            missing: ['BUILD_CERTIFICATE_BASE64', 'CAPGO_IOS_PROVISIONING_MAP'],
            ios_upload_auth: 'app_store_connect_api_key',
          },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch

    const info = await lookupRemoteIosCredentials('com.example.app', {
      apikey: 'test-api-key',
      apiHost: 'https://api.example.test',
    })
    expect(info?.hasAscApiKey).toBe(true)
    expect(info?.ready).toBe(false)
    const credCall = calls.find(c => c.url.includes('/build/credentials'))
    expect(credCall?.url).toBe('https://api.example.test/build/credentials?app_id=com.example.app')
    expect(credCall?.method).toBe('GET')
    expect(credCall?.auth).toBe('test-api-key')
  })

  it('lookupRemoteIosCredentials returns null on API error instead of throwing', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'app_not_found', message: 'App not found' }), { status: 404 })) as typeof fetch

    const info = await lookupRemoteIosCredentials('com.example.missing', {
      apikey: 'test-api-key',
      apiHost: 'https://api.example.test',
    })
    expect(info).toBeNull()
  })

  it('setupRemoteIosSigning posts to /build/ios/signing with app_store distribution and bundle_id', async () => {
    let capturedBody: Record<string, unknown> | undefined
    let capturedUrl = ''
    let capturedMethod = ''
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input)
      capturedMethod = init?.method ?? 'GET'
      capturedBody = JSON.parse(String(init?.body ?? '{}'))
      return new Response(JSON.stringify({
        app_id: 'com.example.app',
        distribution: 'app_store',
        team_id: 'TEAM123456',
        certificate: { id: 'CERT1', created: true, expires_at: '2027-12-10T00:00:00.000Z' },
        profiles: [{
          bundle_id: 'com.example.native',
          name: 'Capgo com.example.native AppStore',
          type: 'IOS_APP_STORE',
          expires_at: '2027-12-10T00:00:00.000Z',
          device_count: 0,
        }],
        registered_devices: 0,
        failed_devices: [],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch

    const result = await setupRemoteIosSigning('com.example.app', {
      apikey: 'test-api-key',
      apiHost: 'https://api.example.test',
      distribution: 'app_store',
      bundleId: 'com.example.native',
    })
    expect(capturedUrl).toBe('https://api.example.test/build/ios/signing')
    expect(capturedMethod).toBe('POST')
    expect(capturedBody).toEqual({
      app_id: 'com.example.app',
      distribution: 'app_store',
      bundle_id: 'com.example.native',
    })
    expect(result.team_id).toBe('TEAM123456')
    expect(result.certificate.created).toBe(true)
    expect(result.profiles[0]?.bundle_id).toBe('com.example.native')
  })

  it('setupRemoteIosSigning surfaces API errors clearly', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      error: 'app_store_connect_unauthorized',
      message: 'App Store Connect rejected the saved API key.',
    }), { status: 403 })) as typeof fetch

    await expect(setupRemoteIosSigning('com.example.app', {
      apikey: 'test-api-key',
      apiHost: 'https://api.example.test',
    })).rejects.toThrow(/403 app_store_connect_unauthorized: App Store Connect rejected the saved API key\./)
  })

  it('setupRemoteAndroidSigning posts to /build/android/signing', async () => {
    let capturedUrl = ''
    let capturedBody: Record<string, unknown> | undefined
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(input)
      capturedBody = JSON.parse(String(init?.body ?? '{}'))
      return new Response(JSON.stringify({
        app_id: 'com.example.app',
        created: true,
        alias: 'capgo',
        sha256: 'AA:BB:CC',
      }), { status: 200 })
    }) as typeof fetch

    const result = await setupRemoteAndroidSigning('com.example.app', {
      apikey: 'test-api-key',
      apiHost: 'https://api.example.test',
    })
    expect(capturedUrl).toBe('https://api.example.test/build/android/signing')
    expect(capturedBody).toEqual({ app_id: 'com.example.app' })
    expect(result.created).toBe(true)
    expect(result.alias).toBe('capgo')
  })

  it('validates --distribution values', () => {
    expect(parseRemoteIosDistribution(undefined)).toBe('app_store')
    expect(parseRemoteIosDistribution('app_store')).toBe('app_store')
    expect(parseRemoteIosDistribution('ad_hoc')).toBe('ad_hoc')
    expect(() => parseRemoteIosDistribution('unsigned')).toThrow(/--distribution must be app_store or ad_hoc/)
  })

  it('fetchRemoteIosApps queries GET /build/ios/apps with encoded app_id', async () => {
    let capturedUrl = ''
    let capturedMethod = ''
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/build/ios/apps')) {
        capturedUrl = url
        capturedMethod = init?.method ?? 'GET'
        return new Response(JSON.stringify({
          app_id: 'com.example.app',
          apps: [{ id: 'A1', name: 'Example', bundleId: 'com.example.app', sku: 'SKU1' }],
          bundle_ids: ['com.example.app'],
        }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    }) as typeof fetch

    const res = await fetchRemoteIosApps('com.example.app', {
      apikey: 'test-api-key',
      apiHost: 'https://api.example.test',
    })
    expect(capturedMethod).toBe('GET')
    expect(capturedUrl).toBe('https://api.example.test/build/ios/apps?app_id=com.example.app')
    expect(res.apps).toEqual([{ id: 'A1', name: 'Example', bundleId: 'com.example.app', sku: 'SKU1' }])
    expect(res.bundle_ids).toEqual(['com.example.app'])
  })

  it('lookupRemoteIosCredentials propagates minimum-CLI-version refusals instead of returning null', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/private/config')) {
        return new Response(JSON.stringify({
          minCliVersion: '99.0.0',
          minCliVersionReason: 'Security update required',
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    }) as typeof fetch

    await expect(lookupRemoteIosCredentials('com.example.app', {
      apikey: 'test-api-key',
      apiHost: 'https://minver.example.test',
    })).rejects.toThrow(/requires @capgo\/cli@99\.0\.0/)
  })

  it('setupRemoteIosSigning sends bundle_ids for extensions and falls back per target on legacy servers', async () => {
    const bodies: Array<Record<string, unknown>> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/build/ios/signing')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        bodies.push(body)
        // Simulate an older server that only honors single bundle_id on the first call.
        const id = String(body.bundle_id)
        return new Response(JSON.stringify({
          app_id: 'com.example.app',
          distribution: 'app_store',
          team_id: 'TEAM123456',
          certificate: { id: 'CERT1', created: bodies.length === 1 },
          profiles: bodies.map(b => ({
            bundle_id: String(b.bundle_id),
            name: `Capgo ${b.bundle_id} AppStore`,
            type: 'IOS_APP_STORE',
            expires_at: '2027-12-10T00:00:00Z',
            device_count: 0,
          })),
          registered_devices: 0,
          failed_devices: [],
        }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    }) as typeof fetch

    const res = await setupRemoteIosSigning('com.example.app', {
      apikey: 'test-api-key',
      apiHost: 'https://api.example.test',
      bundleId: 'com.example.app',
      bundleIds: ['com.example.app', 'com.example.app.NotificationService'],
    })
    expect(bodies).toHaveLength(2)
    expect(bodies[0]).toEqual({
      app_id: 'com.example.app',
      distribution: 'app_store',
      bundle_id: 'com.example.app',
      bundle_ids: ['com.example.app', 'com.example.app.NotificationService'],
    })
    expect(bodies[1]).toEqual({
      app_id: 'com.example.app',
      distribution: 'app_store',
      bundle_id: 'com.example.app.NotificationService',
    })
    expect(res.certificate.created).toBe(true)
    expect(res.profiles.map(p => p.bundle_id)).toEqual(['com.example.app', 'com.example.app.NotificationService'])
  })

  it('detectProjectIosSignableBundleIds includes literal extension IDs and skips unresolved Xcode variables', () => {
    const dir = mkdtempSync(join(tmpdir(), 'capgo-pbx-targets-'))
    try {
      const pbxDir = join(dir, 'ios', 'App', 'App.xcodeproj')
      mkdirSync(pbxDir, { recursive: true })
      writeFileSync(join(pbxDir, 'project.pbxproj'), `
        AA11 /* App */ = {
          isa = PBXNativeTarget;
          buildConfigurationList = CFG1 /* Build configuration list */;
          name = App;
          productType = "com.apple.product-type.application";
        };
        AA22 /* NotificationService */ = {
          isa = PBXNativeTarget;
          buildConfigurationList = CFG2 /* Build configuration list */;
          name = NotificationService;
          productType = "com.apple.product-type.app-extension";
        };
        CFG1 /* Build configuration list */ = {
          isa = XCConfigurationList;
          buildConfigurations = (
            REL1 /* Release */,
          );
        };
        CFG2 /* Build configuration list */ = {
          isa = XCConfigurationList;
          buildConfigurations = (
            REL2 /* Release */,
          );
        };
        REL1 /* Release */ = {
          isa = XCBuildConfiguration;
          buildSettings = {
            PRODUCT_BUNDLE_IDENTIFIER = "com.example.$(PRODUCT_NAME:rfc1034identifier)";
          };
          name = Release;
        };
        REL2 /* Release */ = {
          isa = XCBuildConfiguration;
          buildSettings = {
            PRODUCT_BUNDLE_IDENTIFIER = com.example.app.NotificationService;
          };
          name = Release;
        };
      `)
      expect(detectProjectIosSignableBundleIds(dir, 'ios', 'com.example.app')).toEqual([
        'com.example.app',
        'com.example.app.NotificationService',
      ])
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('iOS onboarding remote credentials routing, view, and frame-fit', () => {
  it('routes to remote-credentials-select whenever Capgo has usable remote iOS credentials', () => {
    const tracked: unknown[] = []
    const track = (...args: unknown[]) => { tracked.push(args) }

    expect(routeFreshIosEntryStep(true, true, 'j1', track)).toBe('remote-credentials-select')
    expect(routeFreshIosEntryStep(true, false, 'j1', track)).toBe('remote-credentials-select')
    expect(tracked).toHaveLength(0)

    expect(routeFreshIosEntryStep(false, true, 'j1', track)).toBe('setup-method-select')
    expect(routeFreshIosEntryStep(false, false, 'j1', track)).toBe('api-key-instructions')
    expect(tracked).toHaveLength(1)
  })

  it('defines progress, phase labels, and engine views for remote signing steps', () => {
    expect(STEP_PROGRESS['remote-credentials-select']).toBeGreaterThan(0)
    expect(STEP_PROGRESS['setting-up-remote-signing']).toBeGreaterThan(STEP_PROGRESS['remote-credentials-select'])
    expect(getPhaseLabel('remote-credentials-select')).toContain('Capgo Saved Credentials')
    expect(getPhaseLabel('setting-up-remote-signing')).toContain('iOS Signing')

    const progress = {
      platform: 'ios' as const,
      appId: 'com.example.app',
      startedAt: '2026-12-10T00:00:00.000Z',
      completedSteps: {},
    }
    const selectView = iosViewForStep('remote-credentials-select', progress, { appId: 'com.example.app' })
    expect(selectView.kind).toBe('choice')
    expect(selectView.options?.map(o => o.value)).toEqual(['setup-remote', 'local'])

    const signingView = iosViewForStep('setting-up-remote-signing', progress, { appId: 'com.example.app' })
    expect(signingView.kind).toBe('auto')
  })

  it('renders RemoteCredentialsSelectStep and SettingUpRemoteSigningStep within the 16-row dense budget', () => {
    const noop = () => {}
    for (const cols of [80, 60]) {
      const missingEl = React.createElement(RemoteCredentialsSelectStep, {
        appId: 'com.example.app',
        hasAscApiKey: true,
        ready: false,
        missing: ['BUILD_CERTIFICATE_BASE64', 'CAPGO_IOS_PROVISIONING_MAP', 'APP_STORE_CONNECT_TEAM_ID'],
        dense: true,
        onChange: noop,
      })
      expect(frameRows(missingEl, cols)).toBeLessThanOrEqual(BODY_BUDGET_ROWS)
      expect(renderFrameText(missingEl, cols)).toContain('Use saved Capgo API key')

      const readyEl = React.createElement(RemoteCredentialsSelectStep, {
        appId: 'com.example.app',
        hasAscApiKey: true,
        ready: true,
        missing: [],
        dense: true,
        onChange: noop,
      })
      expect(frameRows(readyEl, cols)).toBeLessThanOrEqual(BODY_BUDGET_ROWS)
      expect(renderFrameText(readyEl, cols)).toContain('Use saved Capgo credentials and continue to build')

      const spinnerEl = React.createElement(SettingUpRemoteSigningStep, { bundleId: 'com.example.app' })
      expect(frameRows(spinnerEl, cols)).toBeLessThanOrEqual(BODY_BUDGET_ROWS)
      expect(renderFrameText(spinnerEl, cols)).toContain('Creating iOS certificate and provisioning profile on Capgo')
    }
  })

  it('runs verify-app gate before setting-up-remote-signing when using the saved Capgo key', async () => {
    const progress = {
      platform: 'ios' as const,
      appId: 'com.example.app',
      startedAt: '2026-12-10T00:00:00.000Z',
      completedSteps: {},
    }
    const detectBundleIds = () => ({
      pbxproj: { value: 'com.example.app', source: 'pbxproj' as const },
      capacitor: { value: 'com.example.app', source: 'capacitor' as const },
      recommended: { value: 'com.example.app', source: 'pbxproj' as const },
      releaseResolved: true,
      debugReleaseDiffer: false,
      allSourcesAgree: true,
    })

    // Missing ASC app must park on verify-app (create-app gate) instead of jumping to remote signing.
    const missingRes = await runIosEffect('verify-app', progress, {
      appId: 'com.example.app',
      listApps: async () => [],
      listBundleIds: async () => ['com.example.app'],
      detectBundleIds,
      carried: { pendingVerifyNext: 'setting-up-remote-signing' },
    })
    expect(missingRes.next).toBe('verify-app')
    expect(missingRes.transient?.verifyPath).toBe('create-app')

    // Exact ASC app match routes directly to setting-up-remote-signing.
    const matchRes = await runIosEffect('verify-app', progress, {
      appId: 'com.example.app',
      listApps: async () => [{ id: '1', name: 'Example', bundleId: 'com.example.app', sku: 'SKU' }],
      listBundleIds: async () => ['com.example.app'],
      detectBundleIds,
      carried: { pendingVerifyNext: 'setting-up-remote-signing' },
    })
    expect(matchRes.next).toBe('setting-up-remote-signing')
    expect(matchRes.progress.iosBundleIdOverride).toBe('com.example.app')
  })
})
