import { test } from 'bun:test'
const { runCredentialsManage, screenValueFilePath, screenExportPath } = await import('../src/build/onboarding/mcp/credentials-manage.ts')
const { homedir } = await import('node:os')
const { join } = await import('node:path')
function ok(c, msg) { if (!c) throw new Error(msg || 'expected truthy') }
function has(text, sub, msg) { if (!String(text).includes(sub)) throw new Error(msg || `expected text to contain ${JSON.stringify(sub)} — got: ${String(text).slice(0, 250)}`) }
function lacks(text, sub, msg) { if (String(text).includes(sub)) throw new Error(msg || `expected text to NOT contain ${JSON.stringify(sub)} — got: ${String(text).slice(0, 250)}`) }

// In-memory fake credential store + call recorder.
function makeDeps(opts = {}) {
  const appId = Object.prototype.hasOwnProperty.call(opts, 'appId') ? opts.appId : 'com.acme.app'
  const store = opts.store ?? {} // { [appId]: { ios?: {...}, android?: {...} } }
  const files = opts.files ?? {} // { [path]: 'rawbytes' } → readFileBase64 returns base64(rawbytes)
  const state = { updates: [], removes: [], exports: [], reads: [], exportResult: opts.exportResult ?? null }
  const deps = {
    getAppId: async () => appId,
    loadSavedCredentials: async id => store[id] ?? null,
    updateSavedCredentials: async (id, platform, creds, local) => {
      state.updates.push({ id, platform, creds, local })
      store[id] = store[id] ?? {}
      store[id][platform] = { ...store[id][platform], ...creds }
    },
    removeSavedCredentialKeys: async (id, platform, keys, local) => {
      state.removes.push({ id, platform, keys, local })
      if (store[id]?.[platform]) for (const k of keys) delete store[id][platform][k]
    },
    exportCredentialsToEnv: (o) => {
      state.exports.push(o)
      if (state.exportResult) return state.exportResult
      const fieldCount = Object.values(o.credentials).filter(v => typeof v === 'string' && v.length > 0).length
      return { kind: 'written', path: o.targetPath ?? `/proj/.env.capgo.${o.appId}.${o.platform}`, fieldCount }
    },
    readFileBase64: async (p) => {
      state.reads.push(p)
      if (!(p in files)) throw new Error('ENOENT')
      return Buffer.from(files[p]).toString('base64')
    },
    localCredentialsExist: async () => opts.local ?? false,
  }
  return { deps, state, store }
}

const ANDROID = { KEYSTORE_STORE_PASSWORD: 'pw', KEYSTORE_KEY_ALIAS: 'release', ANDROID_KEYSTORE_FILE: 'AAAA' }

// ── list ──────────────────────────────────────────────────────────────────────
test('list shows field NAMES per platform but never values', async () => {
  const { deps } = makeDeps({ store: { 'com.acme.app': { android: { ...ANDROID } } } })
  const out = await runCredentialsManage({ action: 'list' }, deps)
  has(out, 'android:')
  has(out, 'KEYSTORE_STORE_PASSWORD')
  lacks(out, 'AAAA', 'never leaks the keystore value')
  lacks(out, '"pw"', 'never leaks the password value')
})

// ── export ──────────────────────────────────────────────────────────────────────
test('export writes a .env and reports the path + field count', async () => {
  const { deps, state } = makeDeps({ store: { 'com.acme.app': { android: { ...ANDROID } } } })
  const out = await runCredentialsManage({ action: 'export', platform: 'android' }, deps)
  ok(state.exports.length === 1 && state.exports[0].platform === 'android')
  has(out, 'Exported')
  has(out, '.env.capgo.com.acme.app.android')
  has(out, '0600')
})

// ── set (add / edit) ──────────────────────────────────────────────────────────
test('set adds/edits a field via updateSavedCredentials and does NOT echo the value', async () => {
  const { deps, state } = makeDeps({ store: { 'com.acme.app': { android: { ...ANDROID } } } })
  const out = await runCredentialsManage({ action: 'set', platform: 'android', key: 'KEYSTORE_KEY_PASSWORD', value: 'SUPER_SECRET_VALUE' }, deps)
  ok(state.updates.length === 1 && state.updates[0].creds.KEYSTORE_KEY_PASSWORD === 'SUPER_SECRET_VALUE')
  has(out, 'Set KEYSTORE_KEY_PASSWORD')
  lacks(out, 'SUPER_SECRET_VALUE', 'must NOT echo the secret value back')
})

// ── valueFile / export path screening (security — the caller is an untrusted LLM) ─
test('screenValueFilePath rejects non-credential extensions (SSH keys, /etc/passwd, no-ext secrets)', async () => {
  for (const p of ['/Users/x/.ssh/id_ed25519', '/etc/passwd', '/Users/x/.aws/credentials', '/Users/x/notes.txt'])
    ok(screenValueFilePath(p), `should refuse ${p}`)
  ok(!screenValueFilePath('/Users/x/Downloads/release.keystore'), 'allows a .keystore')
  ok(!screenValueFilePath('/tmp/play.json'), 'allows a .json service account')
})

test('screenValueFilePath rejects credential-extension files inside sensitive dirs', async () => {
  has(screenValueFilePath(join(homedir(), '.capgo-credentials', 'credentials.json')), 'sensitive directory')
  has(screenValueFilePath(join(homedir(), '.config', 'gcloud', 'application_default_credentials.json')), 'sensitive directory')
  has(screenValueFilePath(join(homedir(), '.ssh', 'key.pem')), 'sensitive directory')
})

test('set refuses a valueFile outside the credential-file allow-list — no read, no mutation', async () => {
  const { deps, state } = makeDeps({ store: { 'com.acme.app': { android: { ...ANDROID } } }, files: { '/Users/x/.ssh/id_ed25519': 'PRIVATEKEY' } })
  const out = await runCredentialsManage({ action: 'set', platform: 'android', key: 'ANDROID_KEYSTORE_FILE', valueFile: '/Users/x/.ssh/id_ed25519' }, deps)
  has(out, 'Refusing to read')
  ok(state.reads.length === 0, 'never read the file')
  ok(state.updates.length === 0, 'never mutated the store')
})

test('screenExportPath keeps the .env inside the project dir', async () => {
  const proj = '/Users/x/proj'
  ok(!screenExportPath('.env.capgo.app.android', proj), 'allows a file in the project')
  ok(!screenExportPath('sub/dir/.env', proj), 'allows a nested file in the project')
  ok(screenExportPath('/etc/cron.d/capgo', proj), 'refuses /etc/cron.d')
  ok(screenExportPath('../../../../etc/passwd', proj), 'refuses traversal out of the project')
})

test('set/remove write to the LOCAL store when a project-local store wins the load', async () => {
  const g = makeDeps({ store: { 'com.acme.app': { android: { ...ANDROID } } }, local: true })
  await runCredentialsManage({ action: 'set', platform: 'android', key: 'KEYSTORE_STORE_PASSWORD', value: 'x' }, g.deps)
  ok(g.state.updates[0].local === true, 'set passed local:true')
  await runCredentialsManage({ action: 'remove', platform: 'android', key: 'KEYSTORE_KEY_ALIAS' }, g.deps)
  ok(g.state.removes[0].local === true, 'remove passed local:true')
  // default (no local store) → writes global
  const gg = makeDeps({ store: { 'com.acme.app': { android: { ...ANDROID } } } })
  await runCredentialsManage({ action: 'set', platform: 'android', key: 'KEYSTORE_STORE_PASSWORD', value: 'x' }, gg.deps)
  ok(gg.state.updates[0].local === false, 'set passed local:false when no local store')
})

// ── remove ──────────────────────────────────────────────────────────────────────
test('remove deletes an existing field', async () => {
  const { deps, state } = makeDeps({ store: { 'com.acme.app': { android: { ...ANDROID } } } })
  const out = await runCredentialsManage({ action: 'remove', platform: 'android', key: 'KEYSTORE_KEY_ALIAS' }, deps)
  ok(state.removes.length === 1 && state.removes[0].keys[0] === 'KEYSTORE_KEY_ALIAS')
  has(out, 'Removed KEYSTORE_KEY_ALIAS')
})
