#!/usr/bin/env node

import assert from 'node:assert/strict'
import { execSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import {
  applyInitAutoTestChange,
  getDirtyGitStatusActionOptions,
  getGitRepoStatus,
  getInitOtaVersionBase,
  getInitSuggestedOtaVersion,
  getInitUpdaterPluginConfig,
  getMissingMainFileRecoveryOptions,
  getSplashScreenVersionToInstall,
  getUpdaterVersionToInstall,
  getResumedOnboardingAccessError,
  getNativePlatformAvailability,
  injectInitCode,
  isOnlyAllowedInitAutoTestChange,
  revertInitAutoTestChangeContent,
  runInheritedCommand,
  runPackageRunnerSync,
  notifyAppReadyDocsUrl,
  readExistingMainFile,
} from '../src/init/command.ts'
import {
  createMissingExecutableError,
  getAvailablePackageManagers,
  getMissingPackageManagerExecutable,
  getPackageManagerInfo,
  isPackageManagerAvailable,
  preparePackageManagerCommandEnvironment,
  probeExecutable,
  resolveExecutableProbeError,
  supportsYarnDlx,
  waitForCommandResult,
} from '../src/init/command-execution.ts'
import { getCliLoginCommand } from '../src/runner-command.ts'
import { usesAlwaysDirectUpdate } from '../src/updaterConfig.ts'
import { getPMAndCommand, setPMAndCommand } from '../src/utils.ts'

let failures = 0

function withTempDir(fn) {
  const root = mkdtempSync(join(tmpdir(), 'capgo-init-guardrails-'))
  try {
    fn(root)
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function t(name, fn) {
  try {
    fn()
    console.log(`✓ ${name}`)
  }
  catch (error) {
    failures += 1
    console.error(`❌ ${name}`)
    console.error(error)
  }
}

t('command probe reports executables missing from PATH', () => {
  const result = probeExecutable('__capgo_missing_package_manager__', { env: { PATH: '' } })

  assert.equal(result.available, false)
  assert.equal(result.error?.code, 'ENOENT')
})

t('command probe rejects executables whose version check fails', () => {
  const result = probeExecutable(process.execPath, { args: ['-e', 'process.exit(7)'] })

  assert.equal(result.available, false)
  assert.equal(result.status, 7)
})

t('command probe times out an unresponsive executable', () => {
  const result = probeExecutable(process.execPath, {
    args: ['-e', 'setTimeout(() => {}, 1_000)'],
    timeoutMs: 20,
  })

  assert.equal(result.available, false)
  assert.equal(result.error?.code, 'ETIMEDOUT')
})

t('package manager probes and commands share the Corepack environment', () => {
  const commandEnvironment = { PATH: '/usr/bin' }

  assert.equal(preparePackageManagerCommandEnvironment(commandEnvironment), commandEnvironment)
  assert.equal(commandEnvironment.COREPACK_ENABLE_PROJECT_SPEC, '0')
})

t('missing executable error explains the PATH mismatch', () => {
  const error = createMissingExecutableError('bun', '/usr/local/bin:/usr/bin')

  assert.equal(error.code, 'ENOENT')
  assert.match(error.message, /Cannot find executable "bun" in PATH/)
  assert.match(error.message, /\/usr\/local\/bin:\/usr\/bin/)
})

t('package manager discovery returns only installed alternatives', () => {
  const available = getAvailablePackageManagers('bun', command => ['npm', 'npx', 'pnpm', 'pnpm exec'].includes(command))

  assert.deepEqual(available, ['npm', 'pnpm'])
})

t('package manager availability includes its Capacitor runner', () => {
  assert.equal(isPackageManagerAvailable('npm', command => command === 'npm'), false)
  assert.equal(isPackageManagerAvailable('npm', command => command === 'npm' || command === 'npx'), true)
  assert.equal(getMissingPackageManagerExecutable('npm', command => command === 'npm'), 'npx')
  assert.equal(getMissingPackageManagerExecutable('npm', command => command === 'npm' || command === 'npx'), undefined)
  assert.equal(getMissingPackageManagerExecutable('yarn', command => command === 'yarn'), 'yarn dlx')
  assert.equal(getMissingPackageManagerExecutable('yarn', command => command === 'yarn' || command === 'yarn dlx'), undefined)
})

t('Yarn dlx availability rejects Yarn Classic', () => {
  assert.equal(supportsYarnDlx('1.22.22'), false)
  assert.equal(supportsYarnDlx('2.0.0'), true)
  assert.equal(supportsYarnDlx('4.10.3'), true)
  assert.equal(supportsYarnDlx('not-a-version'), false)
})

t('probe error resolution preserves runner incompatibility details', () => {
  const compatibilityError = new Error('Runner "yarn dlx" requires Yarn 2 or newer.')
  const resolved = resolveExecutableProbeError('yarn dlx', {
    available: false,
    error: compatibilityError,
    status: 0,
  })

  assert.equal(resolved, compatibilityError)
})

t('package manager metadata uses matching direct commands and runners', () => {
  assert.deepEqual(getPackageManagerInfo('npm'), {
    pm: 'npm',
    command: 'install',
    installCommand: 'npm install',
    runner: 'npx',
  })
  assert.deepEqual(getPackageManagerInfo('pnpm'), {
    pm: 'pnpm',
    command: 'install',
    installCommand: 'pnpm install',
    runner: 'pnpm exec',
  })
  assert.deepEqual(getPackageManagerInfo('yarn'), {
    pm: 'yarn',
    command: 'install',
    installCommand: 'yarn install',
    runner: 'yarn dlx',
  })
  assert.deepEqual(getPackageManagerInfo('bun'), {
    pm: 'bun',
    command: 'install',
    installCommand: 'bun install',
    runner: 'bunx',
  })
})

t('CLI login command matches the package runner used to invoke the CLI', () => {
  const cases = [
    ['npm/11.6.2 node/v24.8.0 darwin arm64', 'npx -y @capgo/cli@latest login'],
    ['bun/1.2.20 npm/? node/v24.3.0 darwin arm64', 'bunx @capgo/cli@latest login'],
    ['pnpm/10.15.0 npm/? node/v24.3.0 darwin arm64', 'pnpm dlx @capgo/cli@latest login'],
    ['yarn/1.22.22 npm/? node/v24.3.0 darwin arm64', 'npx -y @capgo/cli@latest login'],
    ['yarn/4.9.2 npm/? node/v24.3.0 darwin arm64', 'yarn dlx @capgo/cli@latest login'],
  ]

  for (const [userAgent, expected] of cases)
    assert.equal(getCliLoginCommand({ npm_config_user_agent: userAgent }), expected)
})

t('CLI login command detects the runner from npm_execpath when the user agent is unavailable', () => {
  assert.equal(
    getCliLoginCommand({ npm_execpath: '/opt/homebrew/lib/node_modules/pnpm/bin/pnpm.cjs' }),
    'pnpm dlx @capgo/cli@latest login',
  )
  assert.equal(
    getCliLoginCommand({ npm_execpath: '/opt/homebrew/lib/node_modules/yarn/bin/yarn.js' }),
    'npx -y @capgo/cli@latest login',
  )
})

t('CLI login command safely falls back to npx', () => {
  assert.equal(getCliLoginCommand({}), 'npx -y @capgo/cli@latest login')
})

t('selected package manager persists for later onboarding commands', () => {
  const original = getPMAndCommand()
  const fallback = getPackageManagerInfo('npm')

  try {
    setPMAndCommand(fallback)
    assert.deepEqual(getPMAndCommand(), fallback)
  }
  finally {
    setPMAndCommand(original)
  }
})

t('git status helper skips non-git folders', () => {
  withTempDir((root) => {
    const status = getGitRepoStatus(root)
    assert.equal(status.inRepo, false)
    assert.equal(status.clean, true)
    assert.deepEqual(status.entries, [])
  })
})

t('native platform availability honors custom Capacitor platform directories', () => {
  withTempDir((root) => {
    mkdirSync(join(root, 'native', 'android-app'), { recursive: true })
    const availability = getNativePlatformAvailability({
      ios: { path: 'native/apple-app' },
      android: { path: 'native/android-app' },
    }, root)

    assert.equal(availability.ios, false)
    assert.equal(availability.android, true)
  })
})

t('git status helper detects clean and dirty repos', () => {
  withTempDir((root) => {
    execSync('git init', { cwd: root, stdio: 'ignore' })

    const cleanStatus = getGitRepoStatus(root)
    assert.equal(cleanStatus.inRepo, true)
    assert.equal(cleanStatus.clean, true)
    assert.deepEqual(cleanStatus.entries, [])

    writeFileSync(join(root, 'dirty.txt'), 'dirty\n', 'utf8')

    const dirtyStatus = getGitRepoStatus(root)
    assert.equal(dirtyStatus.inRepo, true)
    assert.equal(dirtyStatus.clean, false)
    assert.ok(dirtyStatus.entries.some(entry => entry.includes('dirty.txt')))
  })
})

t('dirty git status prompt keeps clean repo as the recommended path', () => {
  const options = getDirtyGitStatusActionOptions()

  assert.equal(options[0]?.value, 'check-again')
  assert.match(options[0]?.hint ?? '', /recommended/)
  assert.equal(options[1]?.value, 'continue-dirty')
  assert.match(options[1]?.hint ?? '', /not recommended/)
})

t('missing main file recovery offers manual setup, docs, and path entry', () => {
  assert.deepEqual(getMissingMainFileRecoveryOptions().map(option => option.value), [
    'provide-path',
    'manual',
    'docs',
  ])
  assert.equal(notifyAppReadyDocsUrl, 'https://capgo.app/docs/plugins/updater/notify-app-ready/')
  withTempDir((root) => {
    assert.equal(readExistingMainFile(root), null)
    const entryFile = join(root, 'main.ts')
    assert.equal(readExistingMainFile(entryFile), null)
    writeFileSync(entryFile, '')
    assert.deepEqual(readExistingMainFile(entryFile), { path: entryFile, content: '' })
  })
})

t('init code injection preserves framework directives before imports', () => {
  const updated = injectInitCode('src/main.tsx', `'use client'\n\nexport default function App() {}\n`)

  assert.match(updated, /^'use client'\nimport \{ CapacitorUpdater \}/)
  assert.match(updated, /CapacitorUpdater\.notifyAppReady\(\);/)
})

t('init code injection preserves directives after BOM and leading comments', () => {
  const updated = injectInitCode('src/main.tsx', `\uFEFF/* generated file */\n\n'use client'\nexport default function App() {}\n`)

  assert.match(updated, /^\uFEFF\/\* generated file \*\/\n\n'use client'\nimport \{ CapacitorUpdater \}/)
})

t('init code injection preserves directives with trailing comments', () => {
  const updated = injectInitCode('src/main.tsx', `'use client' // required by Next.js\nexport default function App() {}\n`)

  assert.match(updated, /^'use client' \/\/ required by Next\.js\nimport \{ CapacitorUpdater \}/)
})

t('init code injection uses CommonJS syntax for .cjs files without imports', () => {
  const updated = injectInitCode('scripts/start.cjs', 'console.log(\'ready\')\n')

  assert.match(updated, /^const \{ CapacitorUpdater \} = require\('@capgo\/capacitor-updater'\);/)
  assert.doesNotMatch(updated, /^import /m)
})

t('init code injection reuses an existing CommonJS updater binding', () => {
  const updated = injectInitCode('scripts/start.cjs', `const { CapacitorUpdater } = require('@capgo/capacitor-updater')\nconsole.log('ready')\n`)

  assert.equal((updated.match(/const \{ CapacitorUpdater \}/g) ?? []).length, 1)
  assert.match(updated, /CapacitorUpdater\.notifyAppReady\(\);/)
})

t('git status helper reports git status failures inside a repo', () => {
  withTempDir((root) => {
    execSync('git init', { cwd: root, stdio: 'ignore' })
    writeFileSync(join(root, '.git', 'index'), 'not-a-real-index', 'utf8')

    const status = getGitRepoStatus(root)
    assert.equal(status.inRepo, true)
    assert.equal(status.clean, false)
    assert.equal(status.entries.length, 0)
    assert.ok(status.error)
  })
})

t('init updater config always starts from native version 0.0.0', () => {
  assert.deepEqual(getInitUpdaterPluginConfig('com.example.app', false), {
    version: '0.0.0',
    appId: 'com.example.app',
    autoUpdate: 'atBackground',
  })

  assert.deepEqual(getInitUpdaterPluginConfig('com.example.app', true), {
    version: '0.0.0',
    appId: 'com.example.app',
    autoUpdate: 'always',
    autoSplashscreen: true,
  })
})

t('init updater config downloads from the channel selected during onboarding', () => {
  for (const directInstall of [false, true]) {
    assert.equal(getInitUpdaterPluginConfig('com.example.app', directInstall, 'staging').defaultChannel, 'staging')
  }
})

t('instant updates install splash-screen matching Capacitor major', () => {
  assert.equal(getSplashScreenVersionToInstall('7.4.0'), '^7.0.0')
  // splash-screen latest is v9 now, so a Capacitor 8 app must stay on v8.
  assert.equal(getSplashScreenVersionToInstall('8.6.0'), '^8.0.0')
  assert.equal(getSplashScreenVersionToInstall('9.0.0'), 'latest')
  assert.equal(getSplashScreenVersionToInstall('10.0.0'), 'latest')
})

t('updater install matches the Capacitor major and only the newest uses latest', () => {
  assert.deepEqual(getUpdaterVersionToInstall('5.7.0', false), { versionToInstall: '^5.0.0', shouldOfferDirectInstall: false })
  assert.deepEqual(getUpdaterVersionToInstall('6.2.0', false), { versionToInstall: '^6.0.0', shouldOfferDirectInstall: false })
  assert.deepEqual(getUpdaterVersionToInstall('7.4.0', false), { versionToInstall: '^7.0.0', shouldOfferDirectInstall: false })
  assert.deepEqual(getUpdaterVersionToInstall('8.6.0', false), { versionToInstall: '^8.0.0', shouldOfferDirectInstall: true })
  assert.deepEqual(getUpdaterVersionToInstall('9.0.0', false), { versionToInstall: 'latest', shouldOfferDirectInstall: true })
})

t('instant update detection supports new autoUpdate modes and legacy directUpdate', () => {
  assert.equal(usesAlwaysDirectUpdate({ autoUpdate: 'always' }), true)
  assert.equal(usesAlwaysDirectUpdate({ autoUpdate: 'atBackground', directUpdate: 'always' }), false)
  assert.equal(usesAlwaysDirectUpdate({ autoUpdate: 'onlyDownload', directUpdate: true }), false)
  assert.equal(usesAlwaysDirectUpdate({ autoUpdate: false, directUpdate: true }), false)
  assert.equal(usesAlwaysDirectUpdate({ autoUpdate: true, directUpdate: true }), true)
  assert.equal(usesAlwaysDirectUpdate({ directUpdate: 'always' }), true)
  assert.equal(usesAlwaysDirectUpdate({ directUpdate: 'onLaunch' }), false)
})

t('guided ota version suggestions stay on major zero when native baseline is pinned', () => {
  assert.equal(getInitOtaVersionBase('1.0.0'), '0.0.0')
  assert.equal(getInitSuggestedOtaVersion('1.0.0'), '0.0.1')

  assert.equal(getInitOtaVersionBase('0.2.3'), '0.2.3')
  assert.equal(getInitSuggestedOtaVersion('0.2.3'), '0.2.4')
})

t('resuming onboarding requires the current key to retain saved org and app access', () => {
  const resume = { stepDone: 4, orgId: 'org_123', orgName: 'Saved org', appId: 'com.example.app' }
  const organization = { gid: 'org_123', name: 'Saved org' }

  assert.match(getResumedOnboardingAccessError(resume, undefined, false, false), /organization.*no longer available/i)
  assert.equal(getResumedOnboardingAccessError(resume, organization, false, true), undefined)
  assert.match(getResumedOnboardingAccessError(resume, organization, true, false), /app.*no longer available/i)
  assert.equal(getResumedOnboardingAccessError(resume, organization, true, true), undefined)
  assert.match(getResumedOnboardingAccessError({ ...resume, appId: undefined }, organization, false, true), /permission to create apps/i)
  assert.match(getResumedOnboardingAccessError(resume, { ...organization, enforcing_2fa: true, '2fa_has_access': false }, true, true), /requires 2FA/i)
})

t('auto html onboarding changes can be applied and reverted', () => {
  const original = '<body>\n  <main>Hello</main>\n</body>\n'
  const applied = applyInitAutoTestChange('index.html', original)
  assert.ok(applied)
  assert.equal(applied.kind, 'html-banner')
  assert.ok(applied.content.includes('capgo-test-banner'))
  assert.equal(revertInitAutoTestChangeContent(applied.kind, applied.content), original)
})

t('auto vue onboarding changes can be applied and reverted', () => {
  const original = '<template>\n  <AppShell />\n</template>\n'
  const applied = applyInitAutoTestChange('src/App.vue', original)
  assert.ok(applied)
  assert.equal(applied.kind, 'vue-banner')
  assert.ok(applied.content.includes('capgo-test-vue'))
  assert.equal(revertInitAutoTestChangeContent(applied.kind, applied.content), original)
})

t('auto css onboarding changes can be applied and reverted', () => {
  const original = 'body { color: red; }\n'
  const applied = applyInitAutoTestChange('src/main.css', original)
  assert.ok(applied)
  assert.equal(applied.kind, 'css-background')
  assert.ok(applied.content.includes('capgo-test-background'))
  assert.equal(revertInitAutoTestChangeContent(applied.kind, applied.content), original)
})

t('auto css onboarding changes preserve leading css header rules', () => {
  const original = '@charset "UTF-8";\n@import url("./base.css");\nbody { color: red; }\n'
  const applied = applyInitAutoTestChange('src/main.css', original)
  assert.ok(applied)
  assert.equal(applied.kind, 'css-background')
  assert.ok(applied.content.startsWith('@charset "UTF-8";\n@import url("./base.css");\n/* Capgo test modification - background change */'))
  assert.equal(revertInitAutoTestChangeContent(applied.kind, applied.content), original)
})

t('resume allowlist only accepts the exact cli-managed test diff', () => {
  withTempDir((root) => {
    execSync('git init', { cwd: root, stdio: 'ignore' })
    execSync('git config user.email "test@example.com"', { cwd: root, stdio: 'ignore' })
    execSync('git config user.name "Test User"', { cwd: root, stdio: 'ignore' })
    // Hermetic against host gitconfig: a global commit.gpgsign=true would make
    // the temp-repo commit below fail (no pinentry in non-interactive runs).
    execSync('git config commit.gpgsign false', { cwd: root, stdio: 'ignore' })

    mkdirSync(join(root, 'src'), { recursive: true })
    const filePath = join(root, 'src', 'main.css')
    const original = 'body { color: red; }\n'
    writeFileSync(filePath, original, 'utf8')
    execSync('git add src/main.css', { cwd: root, stdio: 'ignore' })
    execSync('git commit -m "init"', { cwd: root, stdio: 'ignore' })

    const applied = applyInitAutoTestChange(filePath, original)
    assert.ok(applied)
    writeFileSync(filePath, applied.content, 'utf8')

    const allowedStatus = getGitRepoStatus(root)
    assert.equal(isOnlyAllowedInitAutoTestChange(allowedStatus, {
      filePath,
      displayPath: 'src/main.css',
      kind: applied.kind,
    }), true)

    writeFileSync(filePath, `${applied.content}/* extra edit */\n`, 'utf8')

    const extraEditStatus = getGitRepoStatus(root)
    assert.equal(isOnlyAllowedInitAutoTestChange(extraEditStatus, {
      filePath,
      displayPath: 'src/main.css',
      kind: applied.kind,
    }), false)
  })
})

async function tAsync(name, fn) {
  try {
    await fn()
    console.log(`✓ ${name}`)
  }
  catch (error) {
    failures += 1
    console.error(`❌ ${name}`)
    console.error(error)
  }
}

await tAsync('command settlement preserves ENOENT instead of close code -2', async () => {
  const child = spawn('__capgo_missing_stream_command__', [], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const result = await waitForCommandResult(child)

  assert.equal(result.success, false)
  assert.equal(result.error?.code, 'ENOENT')
  assert.match(result.error?.message ?? '', /capgo_missing_stream_command/)
})

await tAsync('command settlement handles normal zero and nonzero exits', async () => {
  const success = await waitForCommandResult(spawn(process.execPath, ['-e', 'process.exit(0)']))
  const failure = await waitForCommandResult(spawn(process.execPath, ['-e', 'process.exit(7)']))

  assert.deepEqual(success, { success: true })
  assert.equal(failure.success, false)
  assert.equal(failure.error?.message, 'Command exited with code 7')
})

await tAsync('Windows init commands reject embedded line breaks before launching', async () => {
  const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    for (const value of ['first\nsecond', 'first\rsecond']) {
      assert.throws(() => runPackageRunnerSync('npx', ['cap', 'init', value], {
        env: { ...process.env, PATH: '', Path: '' },
      }), /line breaks/)
      for (const options of [{}, { forcePty: true }])
        await assert.rejects(runInheritedCommand(process.execPath, ['-e', 'void 0', value], options), /line breaks/)
    }
  }
  finally {
    Object.defineProperty(process, 'platform', platformDescriptor)
  }
})

await tAsync('init package runner and inherited commands preserve arguments through command shims', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capgo init commands '))
  const bin = join(root, 'node_modules', '.bin')
  mkdirSync(bin, { recursive: true })
  const script = join(bin, 'echo-args.cjs')
  writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))')
  const windows = process.platform === 'win32'
  for (const name of ['pnpm', 'yarn', 'npx', 'bunx']) {
    writeFileSync(join(bin, `${name}${windows ? '.cmd' : ''}`), windows
      ? `@"${process.execPath}" "%~dp0echo-args.cjs" %*\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 })
  }
  const args = ['cap', 'init', 'Example & Co (desktop)', 'com.example.app', '--web-dir', 'web assets']
  const pathKey = Object.keys(process.env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH'
  const originalPath = process.env[pathKey]
  const originalStdoutWrite = process.stdout.write
  let output = ''
  try {
    process.env[pathKey] = `${bin}${delimiter}${originalPath ?? ''}`
    for (const [runner, prefix] of [['pnpm exec', ['exec']], ['yarn dlx', ['dlx']], ['npx', []], ['bunx', []]]) {
      for (const commandArgs of [args, args.slice(0, 4), ['skills', 'add', 'https://github.com/Cap-go/capgo-skills', '-g', '-y']]) {
        const syncResult = runPackageRunnerSync(runner, commandArgs, { cwd: root, env: { ...process.env }, encoding: 'utf8' })
        assert.equal(syncResult.status, 0, `${runner}: ${syncResult.stdout}\n${syncResult.stderr}`)
        assert.deepEqual(JSON.parse(syncResult.stdout.toString()), [...prefix, ...commandArgs])
      }
    }
    process.stdout.write = (chunk) => {
      output += chunk.toString()
      return true
    }
    const asyncResult = await runInheritedCommand(join(bin, `pnpm${windows ? '.cmd' : ''}`), args, { cwd: root })
    assert.equal(asyncResult.status, 0, asyncResult.error?.message)
    assert.deepEqual(JSON.parse(output), args)
  }
  finally {
    process.stdout.write = originalStdoutWrite
    if (originalPath === undefined)
      delete process.env[pathKey]
    else
      process.env[pathKey] = originalPath
    rmSync(root, { recursive: true, force: true })
  }
})

await tAsync('inherited child output flows through parent streams for replay capture', async () => {
  const originalStdoutWrite = process.stdout.write
  const originalStderrWrite = process.stderr.write
  let capturedStdout = ''
  let capturedStderr = ''

  process.stdout.write = ((chunk, encoding, callback) => {
    capturedStdout += Buffer.isBuffer(chunk) ? chunk.toString(typeof encoding === 'string' ? encoding : 'utf8') : String(chunk)
    if (typeof encoding === 'function')
      encoding()
    if (typeof callback === 'function')
      callback()
    return true
  })
  process.stderr.write = ((chunk, encoding, callback) => {
    capturedStderr += Buffer.isBuffer(chunk) ? chunk.toString(typeof encoding === 'string' ? encoding : 'utf8') : String(chunk)
    if (typeof encoding === 'function')
      encoding()
    if (typeof callback === 'function')
      callback()
    return true
  })

  try {
    const result = await runInheritedCommand(process.execPath, ['-e', "process.stdout.write('child stdout'); process.stderr.write('child stderr')"])
    assert.equal(result.status, 0)
    assert.match(capturedStdout, /child stdout/)
    assert.match(capturedStderr, /child stderr/)
  }
  finally {
    process.stdout.write = originalStdoutWrite
    process.stderr.write = originalStderrWrite
  }
})

await tAsync('non-TTY init session points callers to non-interactive CLI and MCP commands', async () => {
  const { ensureInitInkSession } = await import('../src/init/runtime.tsx')
  const origIn = process.stdin.isTTY
  const origOut = process.stdout.isTTY
  Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true })
  Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true })
  try {
    assert.throws(() => ensureInitInkSession(), /app add.*bundle upload.*mcp/)
  }
  finally {
    Object.defineProperty(process.stdin, 'isTTY', { value: origIn, configurable: true })
    Object.defineProperty(process.stdout, 'isTTY', { value: origOut, configurable: true })
  }
})

if (failures > 0) {
  console.error(`\n❌ ${failures} init guardrail test(s) failed`)
  process.exit(1)
}

console.log('\n✅ init guardrail tests passed')
