import { execFile, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { loadConfigTarget } from '../src/config/index'

// Config loading differs between Node and Bun, so these run the built CLI on Node.
const run = promisify(execFile)
const require = createRequire(import.meta.url)
const dist = resolve(import.meta.dir, '../dist')
const nodeMajor = Number(execFileSync('node', ['-p', 'process.versions.node'], { encoding: 'utf8' }).split('.')[0])
let dir: string

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'capgo-config-')))
  mkdirSync(join(dir, 'node_modules/@capgo/capacitor-updater'), { recursive: true })
  writeFileSync(join(dir, 'node_modules/@capgo/capacitor-updater/package.json'), JSON.stringify({ name: '@capgo/capacitor-updater', version: '9.0.0' }))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'app', version: '1.0.0', dependencies: { '@capgo/capacitor-updater': '^9.0.0' } }))
  symlinkSync(dirname(require.resolve('typescript/package.json')), join(dir, 'node_modules/typescript'), 'dir')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

// Older Node versions cannot import .ts configs; Capacitor 9 itself requires Node 24.
test.skipIf(nodeMajor < 24)('the built CLI loads an ES module capacitor.config.ts on Node', async () => {
  mkdirSync(join(dir, 'dist'))
  writeFileSync(join(dir, 'dist/index.html'), '<html></html>')
  writeFileSync(join(dir, 'capacitor.config.ts'), [
    'const here = new URL(\'.\', import.meta.url).pathname',
    'const appId = await Promise.resolve(\'com.example.esmconfig\')',
    'export default { appId, appName: \'esm\', webDir: \'dist\', plugins: { CapacitorUpdater: { note: here } } }',
  ].join('\n'))
  const { stdout } = await run('node', [join(dist, 'index.js'), 'bundle', 'zip', '--path', 'dist', '--json', '--no-code-check'], { cwd: dir })
  expect(stdout).toContain('com.example.esmconfig_1.0.0.zip')
}, 20_000)

test('the built SDK reloads generated and hand-written configs on Node', async () => {
  const script = `
    const { createRequire } = require('node:module')
    const { readFileSync, writeFileSync } = require('node:fs')
    const { writeConfig } = createRequire(${JSON.stringify(import.meta.url)})('@capacitor/cli/dist/config')
    ;(async () => {
      const { getCapacitorConfig } = await import(${JSON.stringify(pathToFileURL(join(dist, 'src/sdk.js')).href)})
      const file = process.cwd() + '/capacitor.config.ts'
      const config = { appId: 'com.example.mobile', appName: 'Mobile', webDir: 'dist/app' }
      const read = async () => (await getCapacitorConfig())?.config.appName ?? null
      const seen = []
      await writeConfig(config, file)
      const original = readFileSync(file, 'utf8')
      seen.push(await read())
      await writeConfig({ ...config, appName: 'Updated' }, file)
      seen.push(await read())
      writeFileSync(file, original.replace("'Mobile'", "['app', 'name'].join('-')"))
      seen.push(await read())
      writeFileSync(file, original.replace("'Mobile'", "'unterminated"))
      seen.push(await read())
      await writeConfig(config, file)
      seen.push(await read())
      process.stdout.write('RESULT' + JSON.stringify(seen))
      process.exit(0)
    })().catch((error) => { console.error(error); process.exit(1) })
  `
  const { stdout } = await run('node', ['-e', script], { cwd: dir })
  expect(JSON.parse(stdout.split('RESULT')[1])).toEqual(['Mobile', 'Updated', 'app-name', null, 'Mobile'])
}, 20_000)

test('TypeScript configs load when the project TypeScript has no compiler API', async () => {
  rmSync(join(dir, 'node_modules/typescript'))
  mkdirSync(join(dir, 'node_modules/typescript'))
  writeFileSync(join(dir, 'node_modules/typescript/package.json'), JSON.stringify({ name: 'typescript', version: '7.0.2', main: 'index.js' }))
  writeFileSync(join(dir, 'node_modules/typescript/index.js'), 'module.exports = { version: \'7.0.2\', versionMajorMinor: \'7.0\' }')
  const file = join(dir, 'capacitor.config.ts')
  writeFileSync(file, 'export default { appId: \'com.example.ts7\', appName: \'TS7 app\', webDir: \'www\' }\n')
  expect((await loadConfigTarget(file)).appId).toBe('com.example.ts7')
})
