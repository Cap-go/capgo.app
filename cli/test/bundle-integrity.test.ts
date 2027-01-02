import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, test } from 'bun:test'
import ts from 'typescript'

const dist = resolve(import.meta.dir, '../dist')
const files = readdirSync(dist)
  .filter(name => name.endsWith('.js'))
  .map(name => ({ name, content: readFileSync(join(dist, name), 'utf8') }))
const bundle = files.map(file => file.content).join('\n')
const sdk = readFileSync(join(dist, 'src/sdk.js'), 'utf8')

const relativeImports = (source: string) => ts.preProcessFile(source.replace(/^#!.*\n/, ''), true, true)
  .importedFiles
  .map(file => file.fileName)
  .filter(spec => spec.startsWith('.'))

test('the bundle keeps its runtime dependencies and excludes the stubbed semver', () => {
  expect(bundle.includes('SEMVER_SPEC_VERSION') || bundle.includes('node_modules/semver')).toBe(false)
  expect(bundle.includes('@capacitor/cli') || bundle.includes('capacitor.config')).toBe(true)
  expect(bundle.includes('parseRange') || bundle.includes('satisfies')).toBe(true)
  expect(bundle.includes('import.meta.url')).toBe(true)
})

// Hardcoded build paths break the CLI on user machines: https://github.com/oven-sh/bun/issues/4216
test('no CI build path is hardcoded', () => {
  const ciPath = /\/home\/runner\/work\/|\/Users\/runner\/|C:\\\\actions-runner\\\\|\/opt\/actions-runner\/|\/github\/workspace\//
  expect(bundle.match(ciPath)).toBeNull()
  expect(sdk.match(ciPath)).toBeNull()
})

test('dev-only gates and helper overrides are stripped', () => {
  const forbidden = [
    '__CAPGO_DEV__',
    'CAPGO_SPOOF',
    'src/__dev__/',
    '__CAPGO_MCP_ONBOARDING__',
    '__CAPGO_MCP_LIVE_UPDATE__',
    'CAPGO_KEYCHAIN_HELPER_PATH',
    'CAPGO_ASC_KEY_HELPER_PATH',
    'CAPGO_ASC_KEY_HELPER_PACKAGE_BUNDLE',
  ]
  expect(forbidden.filter(marker => bundle.includes(marker))).toEqual([])
})

test('every chunk import resolves and the SDK is self-contained', () => {
  const broken = files.flatMap(file => relativeImports(file.content)
    .filter(spec => !existsSync(resolve(dist, spec)))
    .map(spec => `${file.name} -> ${spec}`))
  expect(broken).toEqual([])
  expect(relativeImports(sdk)).toEqual([])
})

test('the SDK and background workers load on Node', () => {
  const project = { dir: '/nonexistent-capgo-bundle-check', workspaceRoot: '/nonexistent-capgo-bundle-check', appId: 'com.example.bundlecheck' }
  const workerData = { project, apiHost: 'https://api.capgo.app', apikey: '', command: 'app list', attemptId: '00000000-0000-4000-8000-000000000000' }
  const workers = [
    ['onboarding-worker.js', { cwd: project.dir, command: 'app list', apikey: '' }],
    ['notify-app-ready-worker.js', workerData],
    ['updater-installed-worker.js', workerData],
  ]
  const script = `
    const { Worker } = require('node:worker_threads')
    const { pathToFileURL } = require('node:url')
    const { join } = require('node:path')
    const dist = ${JSON.stringify(dist)}
    const run = ([name, workerData]) => new Promise((done, fail) => {
      const worker = new Worker(pathToFileURL(join(dist, name)), { workerData, stdout: true, stderr: true })
      worker.once('error', fail)
      worker.once('exit', code => code === 0 ? done() : fail(new Error(name + ' exited with ' + code)))
    })
    Promise.all([
      ...${JSON.stringify(workers)}.map(run),
      import(pathToFileURL(join(dist, 'src/sdk.js')).href).then(sdk => {
        if (typeof sdk.CapgoSDK !== 'function') throw new Error('CapgoSDK export missing')
      }),
    ]).then(() => process.exit(0), (error) => { console.error(error); process.exit(1) })
  `
  execFileSync('node', ['-e', script], { stdio: 'pipe', timeout: 15_000 })
}, 20_000)
