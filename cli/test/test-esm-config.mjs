#!/usr/bin/env node
// Capacitor 9 accepts ES module syntax (import.meta, top-level await) in capacitor.config.ts.
// When the project has TypeScript installed, the CLI reads the config through the bundled
// @capacitor/cli loader, which must fall back to import() instead of failing with
// ERR_REQUIRE_ASYNC_MODULE.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

// Older Node versions cannot import .ts configs; Capacitor 9 itself requires Node 24.
if (Number(process.versions.node.split('.')[0]) < 24) {
  console.log(`⏭️  Skipping ES module config test on Node ${process.version}`)
  process.exit(0)
}

const cli = resolve('dist/index.js')
const typescriptDir = dirname(createRequire(import.meta.url).resolve('typescript/package.json'))
const dir = mkdtempSync(join(tmpdir(), 'capgo-esm-config-'))

try {
  mkdirSync(join(dir, 'dist'))
  writeFileSync(join(dir, 'dist/index.html'), '<html></html>')
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'esm-app',
    version: '1.0.0',
    dependencies: { '@capgo/capacitor-updater': '^9.0.0' },
  }))
  mkdirSync(join(dir, 'node_modules/@capgo/capacitor-updater'), { recursive: true })
  writeFileSync(join(dir, 'node_modules/@capgo/capacitor-updater/package.json'), JSON.stringify({ name: '@capgo/capacitor-updater', version: '9.0.0' }))
  // A project-level TypeScript makes the CLI use Capacitor's own config loader.
  symlinkSync(typescriptDir, join(dir, 'node_modules/typescript'), 'dir')
  writeFileSync(join(dir, 'capacitor.config.ts'), [
    'const here = new URL(\'.\', import.meta.url).pathname',
    'const appId = await Promise.resolve(\'com.example.esmconfig\')',
    'export default { appId, appName: \'esm\', webDir: \'dist\', plugins: { CapacitorUpdater: { note: here } } }',
  ].join('\n'))

  const out = execFileSync(process.execPath, [cli, 'bundle', 'zip', '--path', 'dist', '--json', '--no-code-check'], { cwd: dir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] })
  if (!out.includes('com.example.esmconfig_1.0.0.zip'))
    throw new Error(`appId from ES module capacitor.config.ts was not used:\n${out}`)
  console.log('✅ ES module capacitor.config.ts loaded')
}
catch (err) {
  console.error('❌ Failed to load ES module capacitor.config.ts')
  console.error(err.stderr || err)
  // exitCode instead of exit() so `finally` still removes the temp project.
  process.exitCode = 1
}
finally {
  rmSync(dir, { recursive: true, force: true })
}
