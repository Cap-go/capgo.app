import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { parse } from 'yaml'

const CONFIG = 'cloudflare_workers/gotrue/cloudflare.config.ts'
const COMPOSE_FILES = ['selfhost/compose.yml', 'backend/local-db.compose.yml']

it('pins one stock GoTrue version that Renovate reads in every file', () => {
  const { customManagers } = JSON.parse(readFileSync('renovate.json', 'utf8'))
  const manager = customManagers.find((m: { managerFilePatterns: string[] }) => m.managerFilePatterns.includes(CONFIG))
  const pattern = new RegExp(manager.matchStrings[0], 'g')
  const versions = [CONFIG, ...COMPOSE_FILES].map((file) => {
    const matches = [...readFileSync(file, 'utf8').matchAll(pattern)]
    expect(matches, file).toHaveLength(1)
    return matches[0].groups?.currentValue
  })

  expect(manager.managerFilePatterns).toContain('backend/local-db.compose.yml')
  expect(new Set(versions).size).toBe(1)
  for (const file of COMPOSE_FILES)
    expect(parse(readFileSync(file, 'utf8')).services.auth.image, file).toBe(`supabase/gotrue:${versions[0]}`)
})

const gate = parse(readFileSync('.github/workflows/merge_gotrue_update.yml', 'utf8')).jobs.merge.steps[0].run
const stubGh = `gh() {
  case "$*" in
    pr*) echo '[{"number":7,"author":{"login":"app/renovate"},"headRefOid":"abc","labels":[]}]' ;;
    *actions/runs*) echo "$RUNS" ;;
    *compare*) echo "$FILES" ;;
  esac
}`

function run(workflow: string, conclusion: string | null = 'success', number = 7, ref = 'main') {
  const event = workflow === 'deepsec' ? 'pull_request_target' : 'pull_request'
  return { id: 1, event, conclusion, path: `.github/workflows/${workflow}.yml`, pull_requests: [{ number, base: { ref } }] }
}
const tests = ['tests', 'selfhost_e2e', 'selfhost_images'].map(workflow => run(workflow))
const green = [...tests, run('deepsec', 'startup_failure')]

function merges(runs: unknown[], from = 'v2.99.0', to = 'v2.100.0', firstFrom = from) {
  const files = [CONFIG, ...COMPOSE_FILES].map((filename, i) => ({
    filename,
    patch: `@@ -1 +1 @@\n-image: supabase/gotrue:${i ? from : firstFrom}\n+image: supabase/gotrue:${to}`,
  }))
  const env = { ...process.env, REPO: 'o/r', RUNS: JSON.stringify({ workflow_runs: runs }), FILES: JSON.stringify(files) }
  return execFileSync('bash', ['-c', `${stubGh}\n${gate}`], { env, encoding: 'utf8' }).includes('Merged #7')
}

it.each([
  ['a green upgrade', true, green],
  ['a missing DeepSec run', false, tests],
  ['a pending DeepSec run', false, [...tests, run('deepsec', null)]],
  ['a failed workflow', false, [...green, run('repo_weight', 'failure')]],
  ['runs of another PR', false, [...tests, run('deepsec', 'success', 8)]],
  ['runs against another base', false, [...tests, run('deepsec', 'success', 7, 'dev')]],
  ['a downgrade', false, green, 'v2.200.0', 'v2.199.0'],
  ['a major upgrade', false, green, 'v2.200.0', 'v3.0.0'],
  ['mixed old versions', false, green, 'v2.200.0', 'v2.201.0', 'v2.199.0'],
] as [string, boolean, unknown[], string?, string?, string?][])('merge gate: %s', (_, expected, ...args) => {
  expect(merges(...args)).toBe(expected)
})
