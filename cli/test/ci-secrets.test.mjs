import { createCiSecretEntries, uploadCiSecrets } from '../src/build/onboarding/ci-secrets.ts'
import { test } from 'bun:test'

function assert(condition, message) {
  if (!condition)
    throw new Error(message || 'Assertion failed')
}

function assertEquals(actual, expected, message) {
  if (actual !== expected)
    throw new Error(message || `Expected ${expected}, got ${actual}`)
}

function assertDeepEquals(actual, expected, message) {
  const actualJson = JSON.stringify(actual)
  const expectedJson = JSON.stringify(expected)
  if (actualJson !== expectedJson)
    throw new Error(message || `Expected ${expectedJson}, got ${actualJson}`)
}

function createRunner(handlers) {
  const calls = []
  const runner = (command, args, options = {}) => {
    calls.push({ command, args, input: options.input })
    const key = `${command} ${args.join(' ')}`
    const handler = handlers[key] || handlers[command]
    if (!handler)
      return { status: 1, stdout: '', stderr: `unexpected command: ${key}` }
    return typeof handler === 'function'
      ? handler(command, args, options)
      : handler
  }
  runner.calls = calls
  return runner
}

test('creates env entries and converts provisioning map to base64', () => {
  const entries = createCiSecretEntries({
    BUILD_CERTIFICATE_BASE64: 'cert',
    P12_PASSWORD: 'pass',
    CAPGO_IOS_PROVISIONING_MAP: '{"com.example.app":{"profile":"abc","name":"main"}}',
    APP_STORE_CONNECT_TEAM_ID: 'TEAM123',
    KEYSTORE_KEY_ALIAS: '',
  })

  const keys = entries.map(entry => entry.key)
  assert(keys.includes('BUILD_CERTIFICATE_BASE64'), 'Expected certificate entry')
  assert(keys.includes('P12_PASSWORD'), 'Expected p12 password entry')
  assert(keys.includes('CAPGO_IOS_PROVISIONING_MAP_BASE64'), 'Expected base64 provisioning map entry')
  assert(!keys.includes('CAPGO_IOS_PROVISIONING_MAP'), 'Raw provisioning map should not be uploaded')
  assert(!keys.includes('KEYSTORE_KEY_ALIAS'), 'Empty values should not be uploaded')

  const mapEntry = entries.find(entry => entry.key === 'CAPGO_IOS_PROVISIONING_MAP_BASE64')
  assertEquals(
    Buffer.from(mapEntry.value, 'base64').toString('utf8'),
    '{"com.example.app":{"profile":"abc","name":"main"}}',
  )
  assert(mapEntry.masked, 'Provisioning map base64 should be masked')
})

test('includes a masked CAPGO_TOKEN when an API key is provided', () => {
  // The generated GitHub Actions workflow references ${{ secrets.CAPGO_TOKEN }}
  // for --apikey, so the wizard must push it alongside build credentials.
  const entries = createCiSecretEntries({ BUILD_CERTIFICATE_BASE64: 'cert' }, 'cap_test_apikey_xyz')
  const tokenEntry = entries.find(entry => entry.key === 'CAPGO_TOKEN')
  assert(tokenEntry !== undefined, 'CAPGO_TOKEN should be pushed when API key is provided')
  assertEquals(tokenEntry.value, 'cap_test_apikey_xyz')
  assert(tokenEntry.masked, 'CAPGO_TOKEN must be masked')
})

test('uploads GitHub secrets through stdin', () => {
  const runner = createRunner({
    gh: { status: 0, stdout: '', stderr: '' },
  })

  uploadCiSecrets(
    { provider: 'github', label: 'GitHub Actions repository secrets', cli: 'gh' },
    [{ key: 'P12_PASSWORD', value: 'secret-pass', masked: true }],
    [],
    runner,
  )

  assertDeepEquals(runner.calls, [
    {
      command: 'gh',
      args: ['secret', 'set', 'P12_PASSWORD'],
      input: 'secret-pass',
    },
  ])
})
