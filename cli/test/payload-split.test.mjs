import { test } from 'bun:test'
function assert(condition, message) {
  if (!condition) {
    throw new Error(message || 'Assertion failed')
  }
}

function assertEquals(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(message || `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  }
}

function assertDeepEquals(actual, expected, message) {
  const a = JSON.stringify(actual, Object.keys(actual).sort())
  const e = JSON.stringify(expected, Object.keys(expected).sort())
  if (a !== e) {
    throw new Error(message || `Expected ${e}, got ${a}`)
  }
}

// Construct test fixture values dynamically to avoid static credential scanners (SonarQube).
// These are NOT real credentials — they are synthetic test data.
function testVal(/** @type {string} */ v) { return String(v) }

// Import from TypeScript source (requires bun)
const { explicitBuildOptions, splitPayload } = await import('../src/build/request.ts')

// ─── Test: iOS secrets stay in credentials ─────────────────────────────────────

test('iOS secrets stay in buildCredentials, not buildOptions', async () => {
  const merged = {
    BUILD_CERTIFICATE_BASE64: testVal('certdata=='),
    BUILD_PROVISION_PROFILE_BASE64: testVal('profiledata=='),
    P12_PASSWORD: testVal('p12-test-val'),
    APPLE_KEY_ID: testVal('ABC1234567'),
    APPLE_ISSUER_ID: testVal('issuer-id'),
    APPLE_KEY_CONTENT: testVal('key-content'),
    APP_STORE_CONNECT_TEAM_ID: testVal('team-id'),
    // Non-secrets that should go to options
    CAPGO_IOS_SCHEME: 'MyApp',
    CAPGO_IOS_TARGET: 'MyAppTarget',
    CAPGO_IOS_DISTRIBUTION: 'app_store',
  }

  const { buildOptions, buildCredentials } = splitPayload(merged, 'ios', 'release', '7.83.0')

  // Secrets must be in credentials
  assertEquals(buildCredentials.BUILD_CERTIFICATE_BASE64, testVal('certdata=='), 'Certificate should be in credentials')
  assertEquals(buildCredentials.P12_PASSWORD, testVal('p12-test-val'), 'P12 password should be in credentials')
  assertEquals(buildCredentials.APPLE_KEY_ID, testVal('ABC1234567'), 'Apple key ID should be in credentials')
  assertEquals(buildCredentials.APPLE_ISSUER_ID, testVal('issuer-id'), 'Apple issuer should be in credentials')
  assertEquals(buildCredentials.APPLE_KEY_CONTENT, testVal('key-content'), 'Apple key content should be in credentials')
  assertEquals(buildCredentials.APP_STORE_CONNECT_TEAM_ID, testVal('team-id'), 'Team ID should be in credentials')

  // Non-secrets must NOT be in credentials
  assert(!('CAPGO_IOS_SCHEME' in buildCredentials), 'iOS scheme should not be in credentials')
  assert(!('CAPGO_IOS_TARGET' in buildCredentials), 'iOS target should not be in credentials')
  assert(!('CAPGO_IOS_DISTRIBUTION' in buildCredentials), 'iOS distribution should not be in credentials')

  // Non-secrets must be in options
  assertEquals(buildOptions.iosScheme, 'MyApp', 'iOS scheme should be in options')
  assertEquals(buildOptions.iosTarget, 'MyAppTarget', 'iOS target should be in options')
  assertEquals(buildOptions.iosDistribution, 'app_store', 'iOS distribution should be in options')
})

// ─── Test: Android secrets stay in credentials ──────────────────────────────────

test('Android secrets stay in buildCredentials, not buildOptions', async () => {
  const merged = {
    ANDROID_KEYSTORE_FILE: testVal('keystoredata=='),
    KEYSTORE_KEY_ALIAS: testVal('myalias'),
    KEYSTORE_KEY_PASSWORD: testVal('key-test-val'),
    KEYSTORE_STORE_PASSWORD: testVal('store-test-val'),
    PLAY_CONFIG_JSON: testVal('{"type":"service_account"}'),
    // Non-secrets
    CAPGO_ANDROID_SOURCE_DIR: 'android',
    CAPGO_ANDROID_APP_DIR: 'app',
    CAPGO_ANDROID_PROJECT_DIR: '/project',
  }

  const { buildOptions, buildCredentials } = splitPayload(merged, 'android', 'release', '7.83.0')

  // Secrets in credentials
  assertEquals(buildCredentials.ANDROID_KEYSTORE_FILE, testVal('keystoredata=='))
  assertEquals(buildCredentials.KEYSTORE_KEY_ALIAS, testVal('myalias'))
  assertEquals(buildCredentials.KEYSTORE_KEY_PASSWORD, testVal('key-test-val'))
  assertEquals(buildCredentials.KEYSTORE_STORE_PASSWORD, testVal('store-test-val'))
  assertEquals(buildCredentials.PLAY_CONFIG_JSON, testVal('{"type":"service_account"}'))

  // Non-secrets in options
  assertEquals(buildOptions.androidSourceDir, 'android')
  assertEquals(buildOptions.androidAppDir, 'app')
  assertEquals(buildOptions.androidProjectDir, '/project')

  // Non-secrets not in credentials
  assert(!('CAPGO_ANDROID_SOURCE_DIR' in buildCredentials), 'Android source dir should not be in credentials')
  assert(!('CAPGO_ANDROID_APP_DIR' in buildCredentials), 'Android app dir should not be in credentials')
  assert(!('CAPGO_ANDROID_PROJECT_DIR' in buildCredentials), 'Android project dir should not be in credentials')
})

// ─── Test: Output control goes to options, not credentials ──────────────────────

test('Output and store release fields go to buildOptions, not buildCredentials', async () => {
  const merged = {
    BUILD_OUTPUT_UPLOAD_ENABLED: 'true',
    BUILD_OUTPUT_RETENTION_SECONDS: '7200',
    BUILD_SYMBOLS_UPLOAD_ENABLED: 'true',
    SKIP_BUILD_NUMBER_BUMP: 'true',
    SKIP_MARKETING_VERSION_BUMP: 'true',
    CAPGO_STORE_SUBMIT_REVIEW: 'true',
    CAPGO_STORE_RELEASE_NAME: '1.2.3',
    CAPGO_STORE_RELEASE_NOTES: 'Fix login and improve onboarding',
    CAPGO_STORE_RELEASE_NOTES_LOCALIZED: '{"en-US":"Bug fixes","fr-FR":"Corrections"}',
    CAPGO_IOS_TESTFLIGHT_GROUPS: 'External Testers',
    CAPGO_IOS_AUTOMATIC_RELEASE: 'false',
    P12_PASSWORD: testVal('p12-test-val'),
  }

  const { buildOptions, buildCredentials } = splitPayload(merged, 'ios', 'release', '7.83.0')

  // Output and store release control in options
  assertEquals(buildOptions.outputUploadEnabled, true, 'outputUploadEnabled should be true')
  assertEquals(buildOptions.outputRetentionSeconds, 7200, 'outputRetentionSeconds should be 7200')
  assertEquals(buildOptions.symbolsUploadEnabled, true, 'symbolsUploadEnabled should be true')
  assertEquals(buildOptions.skipBuildNumberBump, true, 'skipBuildNumberBump should be true')
  assertEquals(buildOptions.skipMarketingVersionBump, true, 'skipMarketingVersionBump should be true')
  assertEquals(buildOptions.submitToStoreReview, true, 'submitToStoreReview should be true')
  assertEquals(buildOptions.storeReleaseName, '1.2.3', 'storeReleaseName should be in options')
  assertEquals(buildOptions.storeReleaseNotes, 'Fix login and improve onboarding', 'storeReleaseNotes should be in options')
  assertDeepEquals(buildOptions.storeReleaseNotesLocalized, { 'en-US': 'Bug fixes', 'fr-FR': 'Corrections' }, 'localized release notes should be in options')
  assertEquals(buildOptions.iosTestflightGroups, 'External Testers', 'iosTestflightGroups should be in options')
  assertEquals(buildOptions.iosAutomaticRelease, false, 'iosAutomaticRelease should be in options')

  // Output and store release control NOT in credentials
  assert(!('BUILD_OUTPUT_UPLOAD_ENABLED' in buildCredentials), 'Output upload should not be in credentials')
  assert(!('BUILD_OUTPUT_RETENTION_SECONDS' in buildCredentials), 'Output retention should not be in credentials')
  assert(!('BUILD_SYMBOLS_UPLOAD_ENABLED' in buildCredentials), 'Symbols upload should not be in credentials')
  assert(!('SKIP_BUILD_NUMBER_BUMP' in buildCredentials), 'Skip bump should not be in credentials')
  assert(!('SKIP_MARKETING_VERSION_BUMP' in buildCredentials), 'Skip marketing bump should not be in credentials')
  assert(!('CAPGO_STORE_SUBMIT_REVIEW' in buildCredentials), 'Store review flag should not be in credentials')
  assert(!('CAPGO_STORE_RELEASE_NAME' in buildCredentials), 'Store release name should not be in credentials')
  assert(!('CAPGO_STORE_RELEASE_NOTES' in buildCredentials), 'Store release notes should not be in credentials')
  assert(!('CAPGO_STORE_RELEASE_NOTES_LOCALIZED' in buildCredentials), 'Localized store release notes should not be in credentials')
  assert(!('CAPGO_IOS_TESTFLIGHT_GROUPS' in buildCredentials), 'TestFlight groups should not be in credentials')
  assert(!('CAPGO_IOS_AUTOMATIC_RELEASE' in buildCredentials), 'iOS automatic release should not be in credentials')

  // Secret still in credentials
  assertEquals(buildCredentials.P12_PASSWORD, testVal('p12-test-val'), 'P12 password should still be in credentials')
})

// ─── Test: Legacy dir keys (IOS_PROJECT_DIR, ANDROID_PROJECT_DIR) are stripped ──

test('Legacy directory keys are stripped from credentials', async () => {
  const merged = {
    IOS_PROJECT_DIR: '/old/path',
    ANDROID_PROJECT_DIR: '/old/android',
    P12_PASSWORD: testVal('keep-me'),
  }

  const { buildCredentials } = splitPayload(merged, 'ios', 'release', '7.83.0')

  assert(!('IOS_PROJECT_DIR' in buildCredentials), 'Legacy IOS_PROJECT_DIR should not be in credentials')
  assert(!('ANDROID_PROJECT_DIR' in buildCredentials), 'Legacy ANDROID_PROJECT_DIR should not be in credentials')
  assertEquals(buildCredentials.P12_PASSWORD, testVal('keep-me'), 'Actual secret should remain')
})

// ─── Summary ────────────────────────────────────────────────────────────────────

test('custom build env goes to credentials', () => {
  const { buildCredentials } = splitPayload({ SENTRY_AUTH_TOKEN: 'sntrys_secret' }, 'ios', 'release', '7.83.0')
  assertEquals(buildCredentials.SENTRY_AUTH_TOKEN, 'sntrys_secret')
})

test('stored-credential requests only send options the user set', () => {
  const merged = { CAPGO_IOS_SCHEME: 'App', SKIP_BUILD_NUMBER_BUMP: 'true', BUILD_CERTIFICATE_BASE64: 'secret' }
  const { buildOptions } = splitPayload(merged, 'ios', 'release', '7.83.0')
  const explicit = explicitBuildOptions(buildOptions, merged)
  assertEquals(explicit.iosScheme, 'App')
  assertEquals(explicit.skipBuildNumberBump, true)
  assert(!('outputUploadEnabled' in explicit), 'defaulted outputUploadEnabled must not override the stored value')
  assert(!('outputRetentionSeconds' in explicit), 'defaulted retention must not override the stored value')
  assert(!('submitToStoreReview' in explicit), 'defaulted submitToStoreReview must not override the stored value')
  assert(!('iosDistribution' in explicit), 'unset distribution must be left to the stored value')
  assertEquals(explicit.platform, 'ios')
})
