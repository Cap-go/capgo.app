import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, afterAll } from 'bun:test'
const { resolveCredentialsExport } = await import('../src/build/credentials-export-command.ts')

const cliDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cliEntry = join(cliDir, 'dist/index.js')
const tempRoots = []

function runCli(args, fixture = {}) {
  const root = mkdtempSync(join(tmpdir(), 'capgo-credentials-export-'))
  const home = join(root, 'home')
  const cwd = join(root, 'project')
  tempRoots.push(root)
  mkdirSync(home, { recursive: true })
  mkdirSync(cwd, { recursive: true })

  const localPath = join(cwd, '.capgo-credentials.json')
  if (fixture.localDirectory)
    mkdirSync(localPath)
  else if (fixture.local !== undefined)
    writeFileSync(localPath, JSON.stringify(fixture.local))
  else if (fixture.localContents !== undefined)
    writeFileSync(localPath, fixture.localContents)
  if (fixture.global !== undefined || fixture.globalContents !== undefined || fixture.globalDirectory) {
    const credentialsDir = join(home, '.capgo-credentials')
    const globalPath = join(credentialsDir, 'credentials.json')
    mkdirSync(credentialsDir, { recursive: true })
    if (fixture.globalDirectory)
      mkdirSync(globalPath)
    else if (fixture.global !== undefined)
      writeFileSync(globalPath, JSON.stringify(fixture.global))
    else if (fixture.globalContents !== undefined)
      writeFileSync(globalPath, fixture.globalContents)
  }
  if (fixture.existingDestination !== undefined) {
    const destination = join(cwd, fixture.existingDestination)
    if (fixture.existingDestination === 'link.txt') {
      const target = join(cwd, 'link-target.txt')
      writeFileSync(target, 'unchanged')
      symlinkSync(target, destination)
    }
    else {
      writeFileSync(destination, 'unchanged')
    }
  }

  return new Promise((resolveResult) => {
    execFile(process.execPath, [cliEntry, ...(fixture.prefixArgs ?? []), 'build', 'credentials', 'export', ...args], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        ...fixture.env,
        HOME: home,
        USERPROFILE: home,
        CI: '1',
        NO_COLOR: '1',
        CAPGO_DISABLE_TELEMETRY: '1',
      },
    }, (error, stdout, stderr) => {
      let status = 0
      if (error)
        status = typeof error.code === 'number' ? error.code : null
      resolveResult({ status, stdout, stderr, error, cwd, home })
    })
  })
}

const appId = 'com.example.app'
const localIos = { ios: { BUILD_CERTIFICATE_BASE64: 'local-cert', P12_PASSWORD: '' } }
const globalAndroid = { android: { ANDROID_KEYSTORE_FILE: 'global-store' } }

test('automatically chooses a local-only configured source and platform', () => {
  assert.deepEqual(
    resolveCredentialsExport('BUILD_CERTIFICATE_BASE64', { appId }, { local: localIos, global: null }),
    { value: 'local-cert', source: 'local', platforms: ['ios'] },
  )
})

test('requires a source flag whenever both stores configure the app', () => {
  assert.throws(
    () => resolveCredentialsExport('BUILD_CERTIFICATE_BASE64', { appId }, { local: localIos, global: localIos }),
    /--local.*--global/,
  )
})

test('an explicit source never falls back to the other store', () => {
  assert.throws(
    () => resolveCredentialsExport('ANDROID_KEYSTORE_FILE', { appId, local: true }, { local: localIos, global: globalAndroid }),
    /ANDROID_KEYSTORE_FILE.*local/i,
  )
  assert.throws(
    () => resolveCredentialsExport('BUILD_CERTIFICATE_BASE64', { appId, global: true }, { local: localIos, global: globalAndroid }),
    /BUILD_CERTIFICATE_BASE64.*global/i,
  )
})

test('error messages never contain fixture secret values', () => {
  const localSecret = 'local-fixture-secret'
  const globalSecret = 'global-fixture-secret'
  const stores = {
    local: { ios: { SECRET: localSecret } },
    global: { ios: { SECRET: globalSecret } },
  }
  assert.throws(
    () => resolveCredentialsExport('SECRET', { appId }, stores),
    error => !error.message.includes(localSecret) && !error.message.includes(globalSecret),
  )
})

test('ignores prototype-polluted variables and cleans up the prototype in finally', () => {
  const key = 'POLLUTED_CREDENTIAL'
  try {
    Object.prototype[key] = 'prototype-secret'
    assert.throws(
      () => resolveCredentialsExport(key, { appId }, { local: { ios: { OWN: 'configured' } }, global: null }),
      /POLLUTED_CREDENTIAL.*ios/i,
    )
  }
  finally {
    delete Object.prototype[key]
  }
  assert.equal(Object.prototype[key], undefined)
})

test('raw mode prints the exact saved value, uses --app-id, and ignores the environment', async () => {
  const result = await runCli(['BUILD_CERTIFICATE_BASE64', '--app-id', appId, '--raw'], {
    local: { [appId]: { ios: { BUILD_CERTIFICATE_BASE64: 'exact-value' } } },
    env: { BUILD_CERTIFICATE_BASE64: 'environment-value' },
  })
  assert.equal(result.status, 0)
  assert.equal(result.stdout, 'exact-value')
  assert.equal(result.stderr, '')
})

test('malformed local saved JSON fails without falling back or leaking global values', async () => {
  const result = await runCli(['ANDROID_KEYSTORE_FILE', '--app-id', appId, '--raw'], {
    localContents: '{invalid-json',
    global: { [appId]: { android: { ANDROID_KEYSTORE_FILE: 'global-secret' } } },
  })
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.doesNotMatch(result.stderr, /global-secret/)
})

test('file mode preserves Base64 literally with safe permissions and a CI warning', async () => {
  const result = await runCli(['ANDROID_KEYSTORE_FILE', '--app-id', appId, '--file', 'keystore.txt'], {
    local: { [appId]: { android: { ANDROID_KEYSTORE_FILE: 'c2VjcmV0' } } },
  })
  const destination = join(result.cwd, 'keystore.txt')
  assert.equal(result.status, 0)
  assert.equal(readFileSync(destination, 'utf8'), 'c2VjcmV0')
  assert.equal(statSync(destination).mode & 0o777, 0o600)
  assert.match(result.stdout, /not decoded|--decode-base64/i)
  assert.match(result.stdout, /exported/i)
  assert.match(result.stdout, /stored text/i)
})

test('file mode refuses existing regular files and symlinks without changing them', async () => {
  const destinations = ['existing.txt', 'link.txt']
  const results = await Promise.all(destinations.map(destination => runCli(['P12_PASSWORD', '--app-id', appId, '--file', destination], {
    local: { [appId]: { ios: { P12_PASSWORD: '' } } },
    existingDestination: destination,
  })))
  for (let i = 0; i < destinations.length; i++) {
    const destination = destinations[i]
    const result = results[i]
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.match(result.stderr, /already exists/i)
    if (destination === 'link.txt')
      assert.equal(readFileSync(join(result.cwd, 'link-target.txt'), 'utf8'), 'unchanged')
    else
      assert.equal(readFileSync(join(result.cwd, destination), 'utf8'), 'unchanged')
  }
})

afterAll(() => {
  for (const root of tempRoots)
    rmSync(root, { recursive: true, force: true })
})
