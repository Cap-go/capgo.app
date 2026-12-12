#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultAgents } from 'agent-cli-detector'
import { formatAppTodoList, getAppTodoSteps, readAppTodoProgress, waitForTodoBackgroundChecks } from '../src/app/todo.ts'
import { getAppOnboardingStepIds, parseAppOnboarding } from '../../supabase/functions/_backend/utils/appOnboarding.ts'
import messages from '../../messages/en.json'

process.env.TZ = 'UTC'
for (const definition of defaultAgents)
  for (const signal of definition.env ?? []) delete process.env[signal.name]

const appId = 'com.example.todo'
const options = { apikey: 'test-todo-key' }
const apiHost = 'http://localhost:54321/functions/v1'
const progress = {
  onboarding: {
    setup: {
      todo_list_version: 3,
      steps: {
        login_cli_mcp: { status: 'done' },
        add_channel: { status: 'done' },
        add_updater: { status: 'skipped' },
        add_code: { status: 'invalid' },
        completion: { status: 'done' },
      },
    },
  },
  hasChannel: false,
  checkErrors: [],
}

const countdown = []
const timedOutAt = Date.now()
assert.equal(await waitForTodoBackgroundChecks([new Promise(() => {})], seconds => countdown.push(seconds), 2_200), false)
assert.equal(countdown[0], 3)
assert.ok(countdown.length >= 2, 'interactive countdown updates while waiting')
assert.ok(countdown.slice(1).every((seconds, index) => seconds < countdown[index]), 'remaining seconds only decrease')
assert.ok(Date.now() - timedOutAt >= 2_100, 'wait honors its shared deadline')
let finishCheck
const completedCheck = new Promise(resolve => { finishCheck = resolve })
const finishEarly = waitForTodoBackgroundChecks([completedCheck], undefined, 10_000)
finishCheck()
assert.equal(await finishEarly, true, 'completed checks end the wait before the deadline')

for (const version of [1, 2, 3, 4, 0, -1, 1.5, '3', undefined]) {
  const value = { setup: { todo_list_version: version, ...(version === 4 ? { ota_todo_list_version: '1' } : {}), steps: version === 4 ? { ota: progress.onboarding.setup.steps } : progress.onboarding.setup.steps } }
  const parsed = parseAppOnboarding(value)
  const actual = getAppTodoSteps({ onboarding: value })
  assert.equal(actual.version, parsed.todo_list_version)
  assert.deepEqual(actual.steps.map(step => step.id), getAppOnboardingStepIds(parsed.todo_list_version, parsed.ota_todo_list_version), 'step order matches the frontend')
  for (const step of actual.steps) {
    assert.equal(step.status, parsed.steps[step.id]?.status ?? 'pending')
    // The dashboard only renders the v3/v4 setup checklist; legacy v1/v2 titles live in the CLI alone.
    if (actual.version === 3 || actual.version === 4)
      assert.equal(step.title, messages[`setup-checklist-step-${step.id}`], 'task titles match the frontend')
  }
}

for (const value of [null, [], {}, { setup: null }, { setup: [] }])
  assert.equal(getAppTodoSteps({ onboarding: value }).steps.length, 12)
assert.equal(getAppTodoSteps({ onboarding: { todo_list_version: 1, steps: { add_app: { status: 'done' } } } }).steps[0].status, 'done', 'supports legacy unwrapped setup')

const output = formatAppTodoList(appId, progress)
assert.match(output, /Todo list v3/)
assert.match(output, /2\/7 completed \(1 done, 1 skipped, 5 pending\)/)
assert.match(output, /\[x\] Done: Start guided setup/)
assert.match(output, /\[-\] Skipped: Install Capgo Updater/)
assert.match(output, /\[ \] Pending: Create a channel/)
assert.match(output, /\[ \] Pending: Add the app-ready code/)
assert.match(output, /Next step: Create a channel/)
assert.match(output, /Done when: Capgo finds a channel for this app/)
assert.match(output, /Run this command again to recheck progress/)
assert.doesNotMatch(output, /Done when: The CLI finds that call/, 'only the next pending step is explained')
assert.doesNotMatch(output, /\u001B\[/, 'plain output has no color codes')
const coloredOutput = formatAppTodoList(appId, progress, { color: true })
assert.match(coloredOutput, /\u001B\[32m\[x\] Done\u001B\[0m/)
assert.match(coloredOutput, /\u001B\[33m\[ \] Pending\u001B\[0m/)
assert.match(coloredOutput, /\u001B\[2m\[-\] Skipped\u001B\[0m/)
assert.match(coloredOutput, /\u001B\[1;36mNext step: Create a channel\u001B\[0m/)
assert.doesNotMatch(output, /Completion|encryption|undefined/)
assert.match(formatAppTodoList(appId, { ...progress, hasChannel: true }), /3\/7 completed/)
assert.match(formatAppTodoList(appId, { ...progress, hasChannel: true }), /Next step: Add the app-ready code/)
assert.match(formatAppTodoList(appId, { onboarding: progress.onboarding }), /3\/7 completed/, 'retains saved channel progress when the live check is unavailable')
assert.equal(progress.onboarding.setup.steps.add_channel.status, 'done', 'does not mutate saved progress')
const v4Progress = { onboarding: { setup: { todo_list_version: 4, ota_todo_list_version: '1', paths: ['ota'], selected_path: 'ota', steps: { ota: { ...progress.onboarding.setup.steps } } } }, hasChannel: false }
const v4Output = formatAppTodoList(appId, v4Progress)
assert.match(v4Output, /Todo list v4/)
assert.match(v4Output, /2\/7 completed/)
assert.match(v4Output, /Next step: Create a channel/)
assert.equal(getAppTodoSteps(v4Progress).steps.find(step => step.id === 'add_updater').status, 'skipped')
for (const otaVersion of ['2', 1, undefined]) {
  const unsupported = { onboarding: { setup: { todo_list_version: 4, ota_todo_list_version: otaVersion, steps: { ota: progress.onboarding.setup.steps } } } }
  assert.deepEqual(getAppTodoSteps(unsupported).steps, [], 'unsupported OTA versions do not show v1 steps')
  assert.match(formatAppTodoList(appId, unsupported), /does not support this OTA checklist version/)
}
const allDone = formatAppTodoList(appId, { onboarding: { setup: { todo_list_version: 3, steps: Object.fromEntries(getAppOnboardingStepIds(3).map(id => [id, { status: 'done' }])) } } })
assert.match(allDone, /7\/7 completed \(7 done, 0 skipped, 0 pending\)/)
assert.doesNotMatch(allDone, /Next step:/)
const v2Output = formatAppTodoList(appId, { onboarding: { setup: { todo_list_version: 2, steps: {} } } })
assert.doesNotMatch(v2Output, /Next step:|Done when:/, 'v2 keeps the checklist without v3 guidance')
const trial = { endsAt: Date.parse('2026-01-15T12:00:00Z'), plansUrl: 'https://console.example.com/settings/organization/plans?oid=todo-org' }
const trialOutput = formatAppTodoList(appId, progress, { trial })
assert.ok(trialOutput.includes('[ ] Pending: Deliver an update to a device\n[ ] Pending: Review your renewal settings before Jan 15, 2026 so live updates keep reaching devices after the free trial (no charge before then): https://console.example.com/settings/organization/billing?trial_card=1\n\nNext step: Create a channel'), trialOutput)
assert.equal(trialOutput.replace(/\n\[ \] Pending: Review your renewal settings[^\n]+/, ''), output, 'the trial item is the only addition')
assert.doesNotMatch(output, /payment method|trial_card/, 'the checklist has no trial item unless an agent asks for one')

for (const [id, action, completion] of [
  ['login_cli_mcp', 'Run a Capgo CLI command', 'Capgo records that CLI or MCP activity'],
  ['add_channel', 'Create a channel', 'Capgo finds a channel'],
  ['add_updater', 'Install @capgo/capacitor-updater', 'The CLI finds the dependency'],
  ['add_code', 'Call CapacitorUpdater.notifyAppReady()', 'The CLI finds that call'],
  ['run_device', 'Build and open the app', 'Capgo sees a device'],
  ['upload_bundle', 'Build and upload your first', 'Capgo finds a published bundle'],
  ['test_update', 'Assign the update', 'Capgo records a device applying'],
]) {
  const steps = Object.fromEntries(getAppOnboardingStepIds(3).map(stepId => [stepId, { status: stepId === id ? 'pending' : 'done' }]))
  const text = formatAppTodoList(appId, { onboarding: { setup: { todo_list_version: 3, steps } } })
  assert.match(text, new RegExp(`Next step: ${messages[`setup-checklist-step-${id}`]}`))
  assert.ok(text.includes(action), `${id} explains the action`)
  assert.ok(text.includes(`Done when: ${completion}`), `${id} explains the completion signal`)
  assert.equal((text.match(/Next step:/g) ?? []).length, 1)
}

const originalFetch = globalThis.fetch
try {
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), apiHost + '/private/onboarding_progress')
    assert.equal(init.method, 'POST')
    assert.deepEqual(JSON.parse(init.body), { appId, N: 0, initial: true })
    assert.equal(init.headers.capgkey, options.apikey)
    assert.equal(init.headers.Authorization, options.apikey, 'the API key is the only credential')
    return Response.json(progress)
  }
  assert.deepEqual(await readAppTodoProgress(appId, { apikey: options.apikey, apiHost }), progress)
  for (const [status, expected] of [[401, /app.read permission/], [403, /app.read permission/], [404, /App not found/], [500, /database_unavailable/]]) {
    globalThis.fetch = async () => Response.json({ error: 'database_unavailable' }, { status })
    await assert.rejects(() => readAppTodoProgress(appId, { apikey: options.apikey, apiHost }), expected)
  }
  globalThis.fetch = async () => Response.json({ status: 'ok' })
  await assert.rejects(() => readAppTodoProgress(appId, { apikey: options.apikey, apiHost }), /invalid progress response/)
  process.env.CODEX_THREAD_ID = 'fixture-agent-thread'
  globalThis.fetch = async (_input, init) => {
    assert.deepEqual(JSON.parse(init.body), { appId, N: 0, initial: true, includeBilling: true }, 'agents request the trial billing snapshot')
    return Response.json(progress)
  }
  assert.deepEqual(await readAppTodoProgress(appId, { apikey: options.apikey, apiHost }), progress)
}
finally {
  delete process.env.CODEX_THREAD_ID
  globalThis.fetch = originalFetch
}

const fixture = mkdtempSync(join(tmpdir(), 'capgo-app-todo-'))
try {
  writeFileSync(join(fixture, 'capacitor.config.json'), JSON.stringify({ appId, appName: 'Todo test', webDir: 'dist' }))
  writeFileSync(join(fixture, 'package.json'), JSON.stringify({ name: 'todo-test', version: '1.0.0' }))
  const preload = join(fixture, 'fetch.mjs')
  writeFileSync(preload, `
    import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
    import { isMainThread } from 'node:worker_threads'
    const nativeFetch = globalThis.fetch
    const codeMarker = ${JSON.stringify(join(fixture, 'background-code-updated'))}
    const updaterMarker = ${JSON.stringify(join(fixture, 'background-updater-updated'))}
    const progressReads = ${JSON.stringify(join(fixture, 'progress-reads'))}
    globalThis.fetch = async (input, init) => {
      const url = input?.url ?? String(input)
      const scenario = process.env.CAPGO_TODO_SCENARIO
      if (!url.startsWith('http') || url.includes('.wasm')) return nativeFetch(input, init)
      if (url.includes('/private/events') && process.env.CAPGO_TODO_TRACKING_FILE) {
        const event = JSON.parse(init.body)
        if (event.event === 'CLI Command Invoked')
          writeFileSync(process.env.CAPGO_TODO_TRACKING_FILE, JSON.stringify({ key: init.headers.capgkey, command: event.tags.command_path }))
      }
      if (url.includes('/private/config')) return Response.json({})
      if (url.includes('/private/cli/preflight')) {
        if (!url.startsWith(${JSON.stringify(apiHost)})) return Response.json({ error: 'wrong_host' }, { status: 500 })
        if (scenario === 'two-factor') return Response.json({ error: '2fa_required', message: 'Two-factor authentication is required by this organization' }, { status: 403 })
        return Response.json({ user_id: 'u1', org_id: 'org-1', app_id: ${JSON.stringify(appId)}, trial_days_left: null, warnings: [] })
      }
      if (scenario?.startsWith('background-updated') && init?.method === 'PUT' && url.endsWith('/app/${appId}')) {
        await new Promise(resolve => setTimeout(resolve, 700))
        const steps = JSON.parse(init.body).onboarding.steps
        if (steps.add_code) writeFileSync(codeMarker, 'done')
        if (steps.add_updater) writeFileSync(updaterMarker, 'done')
        return Response.json({ status: 'ok' })
      }
      if (url.includes('/private/onboarding_progress')) {
        if (scenario?.startsWith('background-updated') && isMainThread) appendFileSync(progressReads, 'read\\n')
        if (scenario === 'denied') return Response.json({ error: 'app_access_denied' }, { status: 403 })
        if (scenario === 'missing') return Response.json({ error: 'app_not_found' }, { status: 404 })
        if (scenario === 'failed') return Response.json({ error: 'database_unavailable' }, { status: 500 })
        if (scenario === 'invalid') return Response.json({ status: 'ok' })
        const progress = ${JSON.stringify(progress)}
        if (scenario === 'partial') progress.checkErrors = ['run_device']
        if (scenario === 'v2') progress.onboarding.setup.todo_list_version = 2
        if (scenario === 'empty') progress.onboarding = null
        if (scenario?.startsWith('background-updated')) {
          if (scenario === 'background-updated-v4') {
            progress.onboarding.setup.todo_list_version = 4
            progress.onboarding.setup.ota_todo_list_version = '1'
            progress.onboarding.setup.steps = { ota: progress.onboarding.setup.steps }
          }
          const steps = scenario === 'background-updated-v4' ? progress.onboarding.setup.steps.ota : progress.onboarding.setup.steps
          steps.add_code.status = existsSync(codeMarker) ? 'done' : 'pending'
          steps.add_updater.status = existsSync(updaterMarker) ? 'done' : 'pending'
        }
        return Response.json(progress)
      }
      return Response.json({ status: 'ok' })
    }
  `)
  const builtCli = new URL('../dist/index.js', import.meta.url).pathname
  for (const alias of ['todo', 'todoList']) {
    const help = spawnSync('node', [builtCli, 'app', alias, '--help'], { encoding: 'utf8' })
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /todo\|todoList \[options\] \[appId\]/)
    for (const scenario of ['v3', 'v2', 'empty', 'partial', 'inferred', 'denied', 'missing', 'failed', 'invalid', 'two-factor']) {
      const child = spawnSync('node', [
        '--import', preload, builtCli, 'app', alias,
        ...(scenario === 'inferred' ? [] : [appId]),
        '-a', options.apikey, '--api-host', apiHost,
      ], {
        cwd: fixture, encoding: 'utf8', timeout: 15000,
        env: { ...process.env, CAPGO_TODO_SCENARIO: scenario, CAPGO_DISABLE_TELEMETRY: '1', CAPGO_DISABLE_POSTHOG: '1', CI: '1' },
      })
      const text = child.stdout + child.stderr
      const failure = ['denied', 'missing', 'failed', 'invalid', 'two-factor'].includes(scenario)
      assert.equal(child.status, failure ? 1 : 0, text)
      assert.match(text, /Loading the todo list/, 'non-interactive commands report the pending work')
      assert.doesNotMatch(text, /Todo list loaded|Could not load todo list/, 'non-interactive commands do not render spinner completion')
      assert.doesNotMatch(text, /\u001B\[/, 'non-interactive commands do not use ANSI colors')
      if (!failure) {
        assert.match(text, new RegExp('App: ' + appId.replaceAll('.', '\\.')))
        assert.match(text, /\[ \] Pending:/)
        if (scenario === 'v2') {
          assert.match(text, /Todo list v2/)
          assert.doesNotMatch(text, /Next step:/)
          assert.doesNotMatch(text, /Waiting 10 seconds for background TODO list checks/, 'v2 does not wait for background checks')
        }
        else if (scenario === 'empty') {
          assert.match(text, /0\/12 completed/)
          assert.doesNotMatch(text, /Waiting 10 seconds for background TODO list checks/)
        }
        else assert.match(text, /2\/7 completed/)
        if (scenario === 'partial') assert.match(text, /Some live progress checks failed/)
      }
      else {
        assert.doesNotMatch(text, /\[x\] Done:|\[ \] Pending:/, 'failures never print a misleading checklist')
        if (scenario === 'denied') assert.match(text, /app.read permission/)
        if (scenario === 'two-factor') assert.match(text, /2FA|two.factor/i)
      }
    }
  }
  const trackingFile = join(fixture, 'tracking.json')
  const tracked = spawnSync('node', ['--import', preload, builtCli, 'app', 'todo', appId, '-a', options.apikey, '--api-host', apiHost], {
    cwd: fixture, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, CAPGO_TOKEN: 'stale-saved-key', CAPGO_TODO_TRACKING_FILE: trackingFile, CI: '1', CAPGO_DISABLE_TELEMETRY: '', CAPGO_DISABLE_POSTHOG: '' },
  })
  assert.equal(tracked.status, 0, tracked.stdout + tracked.stderr)
  assert.deepEqual(JSON.parse(readFileSync(trackingFile, 'utf8')), { key: options.apikey, command: 'app todo' }, 'the command event uses --apikey instead of a saved key')

  writeFileSync(join(fixture, 'package.json'), JSON.stringify({
    name: 'todo-test', version: '1.0.0', dependencies: { '@capgo/capacitor-updater': '8.0.0' },
  }))
  mkdirSync(join(fixture, 'node_modules/@capgo/capacitor-updater'), { recursive: true })
  writeFileSync(join(fixture, 'node_modules/@capgo/capacitor-updater/package.json'), JSON.stringify({ name: '@capgo/capacitor-updater', version: '8.0.0' }))
  mkdirSync(join(fixture, 'src'))
  writeFileSync(join(fixture, 'src/main.ts'), "import { CapacitorUpdater } from '@capgo/capacitor-updater'; CapacitorUpdater.notifyAppReady()")
  for (const scenario of ['background-updated', 'background-updated-v4']) {
    for (const name of ['background-code-updated', 'background-updater-updated', 'progress-reads'])
      rmSync(join(fixture, name), { force: true })
    const backgroundUpdate = spawnSync('node', [
      '--import', preload, builtCli, 'app', 'todo', appId,
      '-a', options.apikey, '--api-host', apiHost,
    ], {
      cwd: fixture, encoding: 'utf8', timeout: 15_000,
      env: { ...process.env, CAPGO_TODO_SCENARIO: scenario, CAPGO_DISABLE_TELEMETRY: '1', CAPGO_DISABLE_POSTHOG: '1', CI: '1' },
    })
    const backgroundText = backgroundUpdate.stdout + backgroundUpdate.stderr
    assert.equal(backgroundUpdate.status, 0, backgroundText)
    assert.match(backgroundText, new RegExp(`Todo list v${scenario === 'background-updated-v4' ? 4 : 3}`))
    assert.equal((backgroundText.match(/Waiting 10 seconds for background TODO list checks to finish/g) ?? []).length, 1, backgroundText)
    assert.doesNotMatch(backgroundText, /Waiting [1-9] seconds for background TODO list checks to finish/, 'non-interactive output does not count down')
    assert.match(backgroundText, /\[x\] Done: Add the app-ready code/, 'the printed list includes the background report')
    assert.match(backgroundText, /\[x\] Done: Install Capgo Updater/, 'the list waits for the updater check too')
    assert.equal(readFileSync(join(fixture, 'progress-reads'), 'utf8').trim().split('\n').length, 2, `${scenario} rereads progress after the worker completes`)
  }
}
finally {
  rmSync(fixture, { recursive: true, force: true })
}
console.log('App todo frontend parity, live progress, errors, app ID inference, and both built CLI aliases passed')
