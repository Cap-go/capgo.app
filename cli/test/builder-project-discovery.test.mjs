import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { discoverCapacitorProjects } from '../src/build/onboarding/project-discovery.ts'
import { loadConfigTarget, setConfigWriteTarget, writeConfig } from '../src/config/index.ts'
import { afterAll, test } from 'bun:test'

const fixtureRoots = []

function fixture(name) {
  const root = mkdtempSync(join(tmpdir(), `capgo-builder-${name}-`))
  fixtureRoots.push(root)
  return root
}

function writeText(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, value)
}

function writeJson(path, value) {
  writeText(path, `${JSON.stringify(value, null, 2)}\n`)
}

function addPackage(root, relativeDir, name) {
  const dir = join(root, relativeDir)
  writeJson(join(dir, 'package.json'), { name, version: '1.0.0' })
  return dir
}

function addCapacitorApp(root, relativeDir, name, appId) {
  const dir = addPackage(root, relativeDir, name)
  writeText(join(dir, 'capacitor.config.ts'), `export default { appId: '${appId}' }\n`)
  return dir
}
test('discovers generic array-form workspaces without requiring a lockfile', async () => {
  const root = fixture('generic')
  writeJson(join(root, 'package.json'), { private: true, workspaces: ['apps/*'] })
  addPackage(root, 'apps/web', '@example/web')
  addCapacitorApp(root, 'apps/mobile', '@example/mobile', 'com.example.mobile')

  const result = await discoverCapacitorProjects(root)
  assert.equal(result.reason, undefined)
  assert.deepEqual(result.candidates.map(candidate => candidate.relativeDir), ['apps/mobile'])
  assert.equal(result.candidates[0].packageName, '@example/mobile')
  assert.equal(result.candidates[0].appId, 'com.example.mobile')
})

test('unwraps a CommonJS default export from capacitor.config.js', async () => {
  const root = fixture('javascript-cjs-default')
  const configPath = join(root, 'capacitor.config.js')
  writeText(configPath, "exports.default = { appId: 'com.example.cjs-default' }\n")
  assert.equal((await loadConfigTarget(configPath)).appId, 'com.example.cjs-default')
  writeText(configPath, "exports.default = { appId: 'com.example.cjs-next' }\n")
  assert.equal((await loadConfigTarget(configPath)).appId, 'com.example.cjs-next')
})

test('saves a type module capacitor.config.js as ESM and reloads it', async () => {
  const root = fixture('javascript-esm-config-write')
  writeJson(join(root, 'package.json'), { private: true, type: 'module' })
  const configPath = join(root, 'capacitor.config.js')
  writeText(configPath, "export default { appId: 'com.example.first', webDir: 'www' }\n")
  setConfigWriteTarget(configPath)
  try {
    await writeConfig('CapacitorUpdater', {
      path: configPath,
      config: {
        appId: 'com.example.first',
        webDir: 'www',
        plugins: { CapacitorUpdater: { appId: 'com.example.capgo' } },
      },
    })
  }
  finally {
    setConfigWriteTarget(undefined)
  }
  const source = readFileSync(configPath, 'utf8')
  assert.match(source, /export default config/)
  assert.equal(source.includes('module.exports'), false)
  const reloaded = await loadConfigTarget(configPath)
  assert.equal(reloaded.appId, 'com.example.first')
  assert.equal(reloaded.plugins.CapacitorUpdater.appId, 'com.example.capgo')
})

test('reads literal appId metadata without executing candidate configuration code', async () => {
  const root = fixture('non-executing-config-discovery')
  writeJson(join(root, 'package.json'), { private: true, workspaces: ['apps/*'] })
  const appDir = addPackage(root, 'apps/mobile', '@example/mobile')
  const executionMarker = join(root, 'candidate-config-executed')
  writeText(
    join(appDir, 'capacitor.config.js'),
    `require('node:fs').writeFileSync(${JSON.stringify(executionMarker)}, 'executed')\nmodule.exports = { appId: 'com.example.safe-discovery' }\n`,
  )

  const result = await discoverCapacitorProjects(root)
  assert.equal(result.reason, undefined)
  assert.equal(result.candidates[0].appId, 'com.example.safe-discovery')
  assert.equal(existsSync(executionMarker), false)
})

test('rejects workspace package symlinks that escape the invocation root', async () => {
  const root = fixture('symlink-root')
  const outside = fixture('symlink-outside')
  writeJson(join(root, 'package.json'), { private: true, workspaces: ['apps/*'] })
  addCapacitorApp(outside, '.', '@example/outside', 'com.example.outside')
  mkdirSync(join(root, 'apps'), { recursive: true })
  symlinkSync(outside, join(root, 'apps', 'outside'), 'dir')

  const result = await discoverCapacitorProjects(root)
  assert.equal(result.reason, 'no-capacitor-app')
  assert.deepEqual(result.candidates, [])
})
afterAll(() => {
  for (const root of fixtureRoots)
    rmSync(root, { recursive: true, force: true })
})
