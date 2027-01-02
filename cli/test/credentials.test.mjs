/**
 * Test suite for build credentials merging and validation
 * Tests the three-tier credential sourcing:
 * 1. CLI args (highest priority)
 * 2. Environment variables (middle priority)
 * 3. Saved credentials file (lowest priority)
 */
import { mkdtempSync, rmSync } from 'node:fs'
import * as os from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, expect, mock, test } from 'bun:test'
import { isolateEnv } from './isolate-env.mjs'

// The credentials path is resolved at import time, so the home directory is mocked first.
const testHome = mkdtempSync(join(os.tmpdir(), 'capgo-test-'))
const mockedOs = { ...os, homedir: () => testHome }
mock.module('node:os', () => ({ ...mockedOs, default: mockedOs }))
const { loadCredentialsFromEnv, mergeCredentials, updateSavedCredentials } = await import('../src/build/credentials.ts')

const credKeys = [
  'BUILD_CERTIFICATE_BASE64',
  'CAPGO_IOS_PROVISIONING_MAP',
  'CAPGO_IOS_PROVISIONING_MAP_BASE64',
  'P12_PASSWORD',
  'APPLE_KEY_ID',
  'APPLE_ISSUER_ID',
  'APPLE_KEY_CONTENT',
  'APP_STORE_CONNECT_TEAM_ID',
  'ANDROID_KEYSTORE_FILE',
  'KEYSTORE_KEY_ALIAS',
  'KEYSTORE_KEY_PASSWORD',
  'KEYSTORE_STORE_PASSWORD',
  'PLAY_CONFIG_JSON',
  'PLAY_STORE_TRACK',
  'PLAY_STORE_RELEASE_STATUS',
  'BUILD_OUTPUT_UPLOAD_ENABLED',
  'BUILD_OUTPUT_RETENTION_SECONDS',
  'CAPGO_ANDROID_FLAVOR',
  'FASTLANE_USER',
  'FASTLANE_APPLE_APPLICATION_SPECIFIC_PASSWORD',
  'APPLE_APP_ID',
  'CAPGO_STORE_SUBMIT_REVIEW',
  'CAPGO_STORE_RELEASE_NAME',
  'CAPGO_STORE_RELEASE_NOTES',
  'CAPGO_STORE_RELEASE_NOTES_LOCALIZED',
  'CAPGO_IOS_TESTFLIGHT_GROUPS',
  'CAPGO_IOS_AUTOMATIC_RELEASE',
]

isolateEnv(Object.fromEntries(credKeys.map(key => [key, undefined])))
beforeEach(() => {
  for (const key of credKeys)
    delete process.env[key]
  rmSync(join(testHome, '.capgo-credentials'), { recursive: true, force: true })
})
afterAll(() => rmSync(testHome, { recursive: true, force: true }))

test('loads credentials from environment variables', () => {
  process.env.APPLE_KEY_ID = 'ABC1234567'
  process.env.P12_PASSWORD = 'testpass123'
  process.env.ANDROID_KEYSTORE_FILE = 'base64keystore'
  const creds = loadCredentialsFromEnv()
  expect(creds).toMatchObject({ APPLE_KEY_ID: 'ABC1234567', P12_PASSWORD: 'testpass123', ANDROID_KEYSTORE_FILE: 'base64keystore' })
  expect(creds.APPLE_ISSUER_ID).toBeUndefined()
})

test('merges credentials with CLI > env > saved precedence', async () => {
  await updateSavedCredentials('com.test.app', 'ios', {
    APPLE_KEY_ID: 'SAVED123456',
    P12_PASSWORD: 'savedpass',
    BUILD_CERTIFICATE_BASE64: 'savedcert',
    BUILD_OUTPUT_UPLOAD_ENABLED: 'false',
    BUILD_OUTPUT_RETENTION_SECONDS: '3600',
  })
  process.env.APPLE_KEY_ID = 'ENV12345678'
  process.env.BUILD_CERTIFICATE_BASE64 = 'envcert'
  process.env.BUILD_OUTPUT_UPLOAD_ENABLED = 'true'
  process.env.BUILD_OUTPUT_RETENTION_SECONDS = '2h'

  const merged = await mergeCredentials('com.test.app', 'ios', {
    APPLE_KEY_ID: 'CLI12345678',
    BUILD_OUTPUT_UPLOAD_ENABLED: 'false',
    BUILD_OUTPUT_RETENTION_SECONDS: '14400',
  })
  expect(merged).toMatchObject({
    APPLE_KEY_ID: 'CLI12345678',
    BUILD_CERTIFICATE_BASE64: 'envcert',
    P12_PASSWORD: 'savedpass',
    BUILD_OUTPUT_UPLOAD_ENABLED: 'false',
    BUILD_OUTPUT_RETENTION_SECONDS: '14400',
  })
})

test('returns undefined when no credentials are found', async () => {
  expect(await mergeCredentials('com.nonexistent.app', 'ios')).toBeUndefined()
})

test('isolates platform-specific credentials', async () => {
  await updateSavedCredentials('com.test.app', 'ios', { APPLE_KEY_ID: 'IOSKEY12345', P12_PASSWORD: 'iospass' })
  await updateSavedCredentials('com.test.app', 'android', { KEYSTORE_KEY_ALIAS: 'androidalias', KEYSTORE_KEY_PASSWORD: 'androidpass' })

  const ios = await mergeCredentials('com.test.app', 'ios')
  expect(ios.APPLE_KEY_ID).toBe('IOSKEY12345')
  expect(ios.KEYSTORE_KEY_ALIAS).toBeUndefined()

  const android = await mergeCredentials('com.test.app', 'android')
  expect(android.KEYSTORE_KEY_ALIAS).toBe('androidalias')
  expect(android.APPLE_KEY_ID).toBeUndefined()
})

test('decodes CAPGO_IOS_PROVISIONING_MAP_BASE64 unless the raw form is set', () => {
  const json = '{"com.test.app":{"profile":"base64data","name":"match AppStore com.test.app"}}'
  const rawJson = '{"com.test.app":{"profile":"raw","name":"raw"}}'
  process.env.CAPGO_IOS_PROVISIONING_MAP_BASE64 = Buffer.from(json, 'utf-8').toString('base64')
  expect(loadCredentialsFromEnv().CAPGO_IOS_PROVISIONING_MAP).toBe(json)
  process.env.CAPGO_IOS_PROVISIONING_MAP = rawJson
  expect(loadCredentialsFromEnv().CAPGO_IOS_PROVISIONING_MAP).toBe(rawJson)
})
