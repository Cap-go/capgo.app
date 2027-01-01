import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as realFsPromises from 'node:fs/promises'
import * as realOs from 'node:os'
import { join } from 'node:path'

const tempRoot = mkdtempSync(join(realOs.tmpdir(), 'capgo-creds-single-read-'))
const fakeHome = join(tempRoot, 'home')
const workDir = join(tempRoot, 'work')
mkdirSync(fakeHome, { recursive: true })
mkdirSync(workDir, { recursive: true })
writeFileSync(join(workDir, 'capacitor.config.json'), '{}', 'utf-8')

const originalCwd = process.cwd()
const originalDisableTelemetry = process.env.CAPGO_DISABLE_TELEMETRY
process.env.CAPGO_DISABLE_TELEMETRY = '1'
process.chdir(workDir)

const readPaths: string[] = []
const loggedInfo: string[] = []
const loggedError: string[] = []

const originalReadFile = realFsPromises.readFile
const trackedReadFile = (async (path: Parameters<typeof realFsPromises.readFile>[0], options?: Parameters<typeof realFsPromises.readFile>[1]) => {
  readPaths.push(String(path))
  return originalReadFile(path, options as never)
}) as typeof realFsPromises.readFile

mock.module('node:os', () => ({
  ...realOs,
  homedir: () => fakeHome,
}))

mock.module('node:fs/promises', () => ({
  ...realFsPromises,
  readFile: trackedReadFile,
}))

mock.module('@clack/prompts', () => ({
  log: {
    info: (message: string) => { loggedInfo.push(String(message)) },
    warn: (message: string) => { loggedInfo.push(String(message)) },
    error: (message: string) => { loggedError.push(String(message)) },
    success: (message: string) => { loggedInfo.push(String(message)) },
  },
}))

const {
  clearSavedCredentials,
  getGlobalCredentialsPath,
  getLocalCredentialsPath,
  loadAllCredentials,
  loadSavedCredentials,
  updateSavedCredentials,
} = await import('../src/build/credentials.ts')
const { loadEntries } = await import('../src/build/credentials-manage.ts')
const { listCredentialsCommand } = await import('../src/build/credentials-command.ts')

const globalCredsPath = getGlobalCredentialsPath()
const localCredsPath = getLocalCredentialsPath()

function resetFiles(): void {
  rmSync(join(fakeHome, '.capgo-credentials'), { recursive: true, force: true })
  rmSync(localCredsPath, { force: true })
}

function writeGlobalRaw(content: string): void {
  mkdirSync(join(fakeHome, '.capgo-credentials'), { recursive: true })
  writeFileSync(globalCredsPath, content, 'utf-8')
}

function writeLocalRaw(content: string): void {
  writeFileSync(localCredsPath, content, 'utf-8')
}

function buildAppCredentials(index: number, scopeTag: string) {
  return {
    ios: {
      BUILD_CERTIFICATE_BASE64: `CERT-${scopeTag}-${index}-SECRET-BASE64`,
      APPLE_KEY_CONTENT: `P8KEY-${scopeTag}-${index}-SECRET-BASE64`,
      P12_PASSWORD: `p12-secret-${scopeTag}-${index}`,
      APPLE_KEY_ID: `KEY${scopeTag.toUpperCase()}${String(index).padStart(2, '0')}`,
      APPLE_ISSUER_ID: `issuer-${scopeTag}-${index}`,
      APP_STORE_CONNECT_TEAM_ID: `TEAM${String(index).padStart(2, '0')}`,
      FASTLANE_USER: `dev-${scopeTag}-${index}@example.com`,
      FASTLANE_APPLE_APPLICATION_SPECIFIC_PASSWORD: `app-specific-secret-${scopeTag}-${index}`,
      APPLE_APP_ID: String(100000 + index),
      CAPGO_IOS_DISTRIBUTION: 'app_store',
    },
    android: {
      ANDROID_KEYSTORE_FILE: `KEYSTORE-${scopeTag}-${index}-SECRET-BASE64`,
      PLAY_CONFIG_JSON: `PLAYCFG-${scopeTag}-${index}-SECRET-BASE64`,
      KEYSTORE_KEY_ALIAS: `alias-${scopeTag}-${index}`,
      KEYSTORE_KEY_PASSWORD: `key-secret-${scopeTag}-${index}`,
      KEYSTORE_STORE_PASSWORD: `store-secret-${scopeTag}-${index}`,
    },
  }
}

function countCredentialReads(): { total: number, global: number, local: number } {
  let global = 0
  let local = 0
  for (const p of readPaths) {
    if (p === globalCredsPath)
      global++
    else if (p === localCredsPath)
      local++
  }
  return { total: global + local, global, local }
}

beforeEach(() => {
  resetFiles()
  readPaths.length = 0
  loggedInfo.length = 0
  loggedError.length = 0
})

afterEach(() => {
  resetFiles()
})

afterAll(() => {
  process.chdir(originalCwd)
  if (originalDisableTelemetry === undefined)
    delete process.env.CAPGO_DISABLE_TELEMETRY
  else
    process.env.CAPGO_DISABLE_TELEMETRY = originalDisableTelemetry
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('loadAllCredentials', () => {
  test('reads single scope (local / global) once and matches loadSavedCredentials', async () => {
    const globalData: Record<string, unknown> = {
      'com.example.global1': buildAppCredentials(1, 'global'),
      'com.example.shared': buildAppCredentials(2, 'global'),
    }
    const localData: Record<string, unknown> = {
      'com.example.local1': buildAppCredentials(3, 'local'),
      'com.example.shared': buildAppCredentials(4, 'local'),
    }
    writeGlobalRaw(JSON.stringify(globalData))
    writeLocalRaw(JSON.stringify(localData))

    readPaths.length = 0
    const allLocal = await loadAllCredentials(true)
    expect(countCredentialReads()).toEqual({ total: 1, global: 0, local: 1 })
    expect(allLocal).toEqual(localData)

    readPaths.length = 0
    const allGlobal = await loadAllCredentials(false)
    expect(countCredentialReads()).toEqual({ total: 1, global: 1, local: 0 })
    expect(allGlobal).toEqual(globalData)

    for (const appId of Object.keys(localData))
      expect(allLocal[appId]).toEqual(await loadSavedCredentials(appId, true))
    for (const appId of Object.keys(globalData))
      expect(allGlobal[appId]).toEqual(await loadSavedCredentials(appId, false))
  })

  test('merged scope (local === undefined) reads each file once and local overrides global', async () => {
    const globalData: Record<string, unknown> = {
      'com.example.global-only': buildAppCredentials(1, 'global'),
      'com.example.shared': buildAppCredentials(2, 'global'),
    }
    const localData: Record<string, unknown> = {
      'com.example.local-only': buildAppCredentials(3, 'local'),
      'com.example.shared': buildAppCredentials(4, 'local'),
    }
    writeGlobalRaw(JSON.stringify(globalData))
    writeLocalRaw(JSON.stringify(localData))

    readPaths.length = 0
    const merged = await loadAllCredentials(undefined)
    expect(countCredentialReads()).toEqual({ total: 2, global: 1, local: 1 })

    expect(Object.keys(merged)).toEqual([
      'com.example.local-only',
      'com.example.shared',
      'com.example.global-only',
    ])
    expect(merged['com.example.shared']).toEqual(localData['com.example.shared'])
    expect(merged['com.example.local-only']).toEqual(localData['com.example.local-only'])
    expect(merged['com.example.global-only']).toEqual(globalData['com.example.global-only'])

    for (const appId of Object.keys(merged))
      expect(merged[appId]).toEqual(await loadSavedCredentials(appId))
  })

  test('returns empty object when files are missing', async () => {
    expect(await loadAllCredentials(true)).toEqual({})
    expect(await loadAllCredentials(false)).toEqual({})
    expect(await loadAllCredentials(undefined)).toEqual({})
    expect(await loadAllCredentials(undefined, true)).toEqual({})
  })

  test('handles malformed JSON and invalid structures according to throwOnReadError', async () => {
    writeLocalRaw('{ invalid json')
    writeGlobalRaw(JSON.stringify({ 'com.example.ok': buildAppCredentials(1, 'global') }))

    // throwOnReadError = false ignores malformed local and still loads global
    expect(await loadAllCredentials(true)).toEqual({})
    const merged = await loadAllCredentials(undefined)
    expect(Object.keys(merged)).toEqual(['com.example.ok'])

    // throwOnReadError = true throws on malformed JSON
    await expect(loadAllCredentials(true, true)).rejects.toThrow(/Cannot parse saved credentials file/)
    await expect(loadAllCredentials(undefined, true)).rejects.toThrow(/Cannot parse saved credentials file/)

    // Non-object JSON values
    for (const badJson of ['null', '[]', '"hello"', '42']) {
      writeLocalRaw(badJson)
      expect(await loadAllCredentials(true)).toEqual({})
      await expect(loadAllCredentials(true, true)).rejects.toThrow(/Invalid saved credentials structure/)
    }

    // Invalid nested field type
    writeLocalRaw(JSON.stringify({ 'com.example.bad': { ios: { P12_PASSWORD: 123 } } }))
    await expect(loadAllCredentials(true, true)).rejects.toThrow(/Invalid saved credentials structure/)
  })

  test('write helpers with local === undefined still only modify global store', async () => {
    writeLocalRaw(JSON.stringify({ 'com.example.local-only': buildAppCredentials(1, 'local') }))
    writeGlobalRaw(JSON.stringify({ 'com.example.global-only': buildAppCredentials(2, 'global') }))

    await updateSavedCredentials('com.example.new-global', 'ios', { APPLE_KEY_ID: 'NEWKEY' })

    const rawGlobal = JSON.parse(readFileSync(globalCredsPath, 'utf-8')) as Record<string, unknown>
    expect(Object.keys(rawGlobal).sort()).toEqual(['com.example.global-only', 'com.example.new-global'])
    expect(rawGlobal['com.example.local-only']).toBeUndefined()

    await clearSavedCredentials('com.example.new-global')
    const rawGlobalAfterClear = JSON.parse(readFileSync(globalCredsPath, 'utf-8')) as Record<string, unknown>
    expect(Object.keys(rawGlobalAfterClear)).toEqual(['com.example.global-only'])
  })
})

describe('O(1) file reads across 50+ saved apps', () => {
  const GLOBAL_COUNT = 55
  const LOCAL_COUNT = 12

  function seedManyApps(): { globalData: Record<string, ReturnType<typeof buildAppCredentials>>, localData: Record<string, ReturnType<typeof buildAppCredentials>> } {
    const globalData: Record<string, ReturnType<typeof buildAppCredentials>> = {}
    for (let i = 0; i < GLOBAL_COUNT; i++) {
      globalData[`com.example.app${String(i).padStart(2, '0')}`] = buildAppCredentials(i, 'global')
    }
    const localData: Record<string, ReturnType<typeof buildAppCredentials>> = {}
    // 5 overlapping apps (00..04) + 7 local-only apps
    for (let i = 0; i < 5; i++) {
      localData[`com.example.app${String(i).padStart(2, '0')}`] = buildAppCredentials(i, 'local')
    }
    for (let i = 5; i < LOCAL_COUNT; i++) {
      localData[`com.example.local${String(i).padStart(2, '0')}`] = buildAppCredentials(i, 'local')
    }
    writeGlobalRaw(JSON.stringify(globalData))
    writeLocalRaw(JSON.stringify(localData))
    return { globalData, localData }
  }

  test('credentials-manage loadEntries() performs O(1) reads across 67 entries', async () => {
    const { globalData, localData } = seedManyApps()

    readPaths.length = 0
    const allEntries = await loadEntries()
    expect(countCredentialReads()).toEqual({ total: 2, global: 1, local: 1 })
    expect(allEntries).toHaveLength(GLOBAL_COUNT + LOCAL_COUNT)

    // Global entries come first, then local entries, matching previous ordering
    expect(allEntries.slice(0, GLOBAL_COUNT).every(e => !e.local)).toBe(true)
    expect(allEntries.slice(GLOBAL_COUNT).every(e => e.local)).toBe(true)
    expect(allEntries[0]?.appId).toBe('com.example.app00')
    expect(allEntries[0]?.saved).toEqual(globalData['com.example.app00'])
    expect(allEntries[0]?.platforms).toEqual(['ios', 'android'])
    expect(allEntries[GLOBAL_COUNT]?.appId).toBe('com.example.app00')
    expect(allEntries[GLOBAL_COUNT]?.saved).toEqual(localData['com.example.app00'])

    // --local reads only the local file once
    readPaths.length = 0
    const localOnlyEntries = await loadEntries(true)
    expect(countCredentialReads()).toEqual({ total: 1, global: 0, local: 1 })
    expect(localOnlyEntries).toHaveLength(LOCAL_COUNT)
    expect(localOnlyEntries.every(e => e.local)).toBe(true)
  })

  test('credentials-command listCredentialsCommand() performs O(1) reads and redacts secrets', async () => {
    seedManyApps()

    // 1. Default merged scope (local === undefined): 1 local + 1 global read
    readPaths.length = 0
    loggedInfo.length = 0
    await listCredentialsCommand()
    expect(countCredentialReads()).toEqual({ total: 2, global: 1, local: 1 })
    expect(loggedError).toEqual([])

    const mergedOutput = loggedInfo.join('\n')
    // Overlapping app uses local credentials and is labeled (local)
    expect(mergedOutput).toContain('🔹 App: com.example.app00 (local)')
    expect(mergedOutput).toContain('Apple Key ID: KEYLOCAL00')
    expect(mergedOutput).not.toContain('Apple Key ID: KEYGLOBAL00')
    // Local-only app is included and labeled (local)
    expect(mergedOutput).toContain('🔹 App: com.example.local05 (local)')
    // Global-only app is included and labeled (global)
    expect(mergedOutput).toContain('🔹 App: com.example.app54 (global)')
    expect(mergedOutput).toContain('Apple Key ID: KEYGLOBAL54')

    // Secrets must stay redacted
    expect(mergedOutput).toContain('P12 Password: ********')
    expect(mergedOutput).toContain('App-Specific Password: ********')
    expect(mergedOutput).toContain('Key Password: ********')
    expect(mergedOutput).toContain('Store Password: ********')
    expect(mergedOutput).not.toContain('p12-secret-')
    expect(mergedOutput).not.toContain('app-specific-secret-')
    expect(mergedOutput).not.toContain('key-secret-')
    expect(mergedOutput).not.toContain('store-secret-')
    expect(mergedOutput).not.toContain('SECRET-BASE64')

    // 2. Local-only scope: 1 local read, 0 global reads
    readPaths.length = 0
    loggedInfo.length = 0
    await listCredentialsCommand({ local: true })
    expect(countCredentialReads()).toEqual({ total: 1, global: 0, local: 1 })
    const localOutput = loggedInfo.join('\n')
    expect(localOutput).toContain('🔹 App: com.example.app00 (local)')
    expect(localOutput).toContain('🔹 App: com.example.local05 (local)')
    expect(localOutput).not.toContain('com.example.app54')

    // 3. Global-only scope: 1 global read, 0 local reads
    readPaths.length = 0
    loggedInfo.length = 0
    await listCredentialsCommand({ local: false })
    expect(countCredentialReads()).toEqual({ total: 1, global: 1, local: 0 })
    const globalOutput = loggedInfo.join('\n')
    expect(globalOutput).toContain('🔹 App: com.example.app00 (global)')
    expect(globalOutput).toContain('Apple Key ID: KEYGLOBAL00')
    expect(globalOutput).toContain('🔹 App: com.example.app54 (global)')
    expect(globalOutput).not.toContain('com.example.local05')
  })

  test('listCredentialsCommand() handles missing files and malformed JSON gracefully', async () => {
    // Missing files
    readPaths.length = 0
    loggedInfo.length = 0
    await listCredentialsCommand()
    expect(countCredentialReads()).toEqual({ total: 2, global: 1, local: 1 })
    expect(loggedInfo.join('\n')).toContain('No saved credentials found.')

    // Malformed local JSON + valid global JSON
    writeLocalRaw('not-json{{{')
    writeGlobalRaw(JSON.stringify({ 'com.example.fallback': buildAppCredentials(7, 'global') }))
    readPaths.length = 0
    loggedInfo.length = 0
    await listCredentialsCommand()
    expect(countCredentialReads()).toEqual({ total: 2, global: 1, local: 1 })
    expect(loggedInfo.join('\n')).toContain('🔹 App: com.example.fallback (global)')
  })
})
