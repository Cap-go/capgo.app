import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getCapacitorConfig } from '../dist/src/sdk.js'

const require = createRequire(import.meta.url)
const { writeConfig } = require('@capacitor/cli/dist/config')
const previous = process.cwd()
const root = realpathSync(mkdtempSync(join(tmpdir(), 'capgo-generated-config-')))
const app = join(root, 'apps', 'mobile')
const file = join(app, 'capacitor.config.ts')
const compiler = join(root, 'node_modules', 'typescript', 'index.js')
const config = { appId: 'com.example.mobile', appName: 'Mobile', webDir: 'dist/app' }

try {
  mkdirSync(app, { recursive: true })
  mkdirSync(join(root, 'node_modules', 'typescript'), { recursive: true })
  writeFileSync(compiler, `module.exports = require(${JSON.stringify(require.resolve('typescript'))})`)
  writeFileSync(join(root, 'nx.json'), '{}')
  writeFileSync(join(root, 'package.json'), '{}')
  writeFileSync(join(app, 'package.json'), '{}')
  process.chdir(app)

  await writeConfig(config, file)
  assert.deepEqual(await getCapacitorConfig(), { config, path: file })
  const original = readFileSync(file, 'utf8')
  const updated = { ...config, plugins: { Example: { enabled: true, count: 2, items: ['one', 'two'] } } }
  await writeConfig(updated, file)
  assert.deepEqual((await getCapacitorConfig()).config, updated)
  assert.equal(require.cache[compiler], undefined, 'generated configs should skip TypeScript')

  // Even correctly formatted configs with unusual keys or platform-specific
  // fields must take the same path as hand-written TypeScript.
  for (const extra of [
    { plugins: JSON.parse('{"__proto__": {}}') },
    { plugins: { constructor: {} } },
    { plugins: { prototype: {} } },
    { plugins: { 'odd-key': {} } },
    { android: { path: 'native' } },
    { appName: 42 },
    { plugins: false },
  ]) {
    await writeConfig({ ...config, ...extra }, file)
    await expectCompiler()
  }

  for (const value of [
    "'Mobile',\n  appName: 'Other'",
    "'Mo\\x62ile'",
    "'unterminated",
    "['app', 'name'].join('-')",
  ]) {
    writeFileSync(file, original.replace("'Mobile'", value))
    const result = await expectCompiler()
    if (value.includes('.join'))
      assert.equal(result.config.appName, 'app-name')
    if (value === "'unterminated")
      assert.equal(result, null)
  }

  // A previously evaluated module must not shadow a subsequent write.
  await writeConfig(config, file)
  assert.deepEqual((await getCapacitorConfig()).config, config)
  assert.deepEqual(require.cache[file].exports.default, config)
}
finally {
  process.chdir(previous)
  rmSync(root, { recursive: true, force: true })
}

async function expectCompiler() {
  delete require.cache[compiler]
  delete require.cache[file]
  const result = await getCapacitorConfig()
  assert.ok(require.cache[compiler], readFileSync(file, 'utf8'))
  return result
}
