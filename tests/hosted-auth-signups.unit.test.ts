/* eslint-disable no-template-curly-in-string -- Tests assert literal GitHub Actions expressions. */
import type { Deps } from '../scripts/hosted-auth-signups.ts'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { main, SETTING_NAME } from '../scripts/hosted-auth-signups.ts'

const TOKEN = 'sbp_test_token_value'
const REF = 'testprojectref'
const USER_ID = 'user-id-1234'
const EMAIL = 'owner@example.com'
const SECRET = 'smtp-password-should-never-leak'

interface Scenario {
  setting?: string | null | Error
  env?: Record<string, string | undefined>
  role?: string
  disabled?: boolean
  afterPatch?: boolean
  status?: Partial<Record<string, number>>
  throwOn?: string
  memberId?: string
}

function run(scenario: Scenario) {
  const lines: string[] = []
  const calls: { method: string, path: string, body?: string }[] = []
  let disabled = scenario.disabled ?? false
  const respond = (key: string, body: unknown) => {
    const status = scenario.status?.[key] ?? 200
    return new Response(JSON.stringify(body), { status })
  }
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).replace('https://api.supabase.com', '')
    const method = init?.method ?? 'GET'
    calls.push({ method, path, body: init?.body as string | undefined })
    expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
    const key = `${method} ${path}`
    if (scenario.throwOn === key)
      throw new TypeError('fetch failed for https://api.supabase.com with secret context')
    if (key === 'GET /v1/profile')
      return respond(key, { gotrue_id: USER_ID, primary_email: EMAIL, username: 'owner' })
    if (key === `GET /v1/projects/${REF}`)
      return respond(key, { ref: REF, organization_slug: 'test-org' })
    if (key === 'GET /v1/organizations/test-org/members') {
      return respond(key, [
        { user_id: 'someone-else', email: 'other@example.com', role_name: 'Owner' },
        { user_id: scenario.memberId ?? USER_ID, email: EMAIL, role_name: scenario.role ?? 'Owner' },
      ])
    }
    if (key === `GET /v1/projects/${REF}/config/auth`)
      return respond(key, { disable_signup: disabled, smtp_pass: SECRET, external_google_secret: SECRET })
    if (key === `PATCH /v1/projects/${REF}/config/auth`) {
      const res = respond(key, { disable_signup: disabled, smtp_pass: SECRET })
      if (res.ok)
        disabled = scenario.afterPatch ?? JSON.parse(init?.body as string).disable_signup
      return res
    }
    throw new Error(`unexpected call ${key}`)
  })
  const readSetting = vi.fn(async (_url: string) => {
    if (scenario.setting instanceof Error)
      throw scenario.setting
    return scenario.setting === undefined ? 'skip' : scenario.setting
  })
  const deps: Deps = {
    env: { DATABASE_URL_PROD: 'postgres://u:dbpass@db.example.com/postgres', SUPABASE_TOKEN: TOKEN, SUPABASE_PROJECT_ID_PROD: REF, ...scenario.env },
    fetch: fetchMock as unknown as typeof fetch,
    readSetting,
    log: line => lines.push(line),
  }
  return { deps, lines, calls, readSetting, fetchMock }
}

async function runMain(scenario: Scenario) {
  const ctx = run(scenario)
  await expect(main(ctx.deps)).resolves.toBeUndefined()
  const output = ctx.lines.join('\n')
  // Nothing private ever reaches the public logs.
  for (const secret of [TOKEN, USER_ID, EMAIL, SECRET, 'dbpass', 'secret context'])
    expect(output).not.toContain(secret)
  return { ...ctx, output, warnings: ctx.lines.filter(l => l.startsWith('::warning::')) }
}

const patches = (calls: { method: string }[]) => calls.filter(c => c.method === 'PATCH')

describe('hosted-auth-signups', () => {
  it('skip_dont_read: no Management API call', async () => {
    const r = await runMain({ setting: 'skip_dont_read' })
    expect(r.fetchMock).not.toHaveBeenCalled()
    expect(r.warnings).toEqual([])
    expect(r.output).toContain('skip_dont_read')
  })

  it.each([
    ['missing', null],
    ['unknown', 'yes'],
    ['empty', ''],
  ])('%s value: one warning, no API call', async (_name, setting) => {
    const r = await runMain({ setting })
    expect(r.fetchMock).not.toHaveBeenCalled()
    expect(r.warnings).toHaveLength(1)
  })

  it('unknown value is not echoed', async () => {
    const r = await runMain({ setting: 'maybe-a-secret' })
    expect(r.output).not.toContain('maybe-a-secret')
  })

  it('no DATABASE_URL_PROD: warning, no DB read, no API call', async () => {
    const r = await runMain({ env: { DATABASE_URL_PROD: undefined } })
    expect(r.readSetting).not.toHaveBeenCalled()
    expect(r.fetchMock).not.toHaveBeenCalled()
    expect(r.warnings).toHaveLength(1)
  })

  it('DB read failure: warning with the error name only', async () => {
    const r = await runMain({ setting: new Error('password authentication failed: dbpass') })
    expect(r.fetchMock).not.toHaveBeenCalled()
    expect(r.warnings).toEqual(['::warning::hosted-auth-signups: reading SUPABASE_HOSTED_GOTRUE_NEW_SIGNUPS_ENABLED failed (Error), nothing done'])
  })

  it.each(['SUPABASE_TOKEN', 'SUPABASE_PROJECT_ID_PROD'])('no %s: warning, no API call', async (name) => {
    const r = await runMain({ env: { [name]: '' } })
    expect(r.fetchMock).not.toHaveBeenCalled()
    expect(r.warnings).toHaveLength(1)
  })

  it.each([true, false])('skip: logs role and state (disabled=%s), never PATCHes', async (disabled) => {
    const r = await runMain({ setting: 'skip', disabled })
    expect(patches(r.calls)).toEqual([])
    expect(r.warnings).toEqual([])
    expect(r.output).toContain('Management API token role: Owner')
    expect(r.output).toContain(`hosted Auth sign-ups: ${disabled ? 'disabled' : 'enabled'}`)
    expect(r.output).toContain('nothing changed')
  })

  it('skip: role lookup failure still reports the state', async () => {
    const r = await runMain({ setting: 'skip', status: { 'GET /v1/profile': 403 } })
    expect(r.warnings).toEqual(['::warning::hosted-auth-signups: GET /v1/profile failed (HTTP 403)'])
    expect(r.output).toContain('Management API token role: unknown')
    expect(r.output).toContain('hosted Auth sign-ups: enabled')
  })

  it('token user missing from the org members: role "not a member", no PATCH', async () => {
    const r = await runMain({ setting: 'false', memberId: 'someone-new', disabled: false })
    expect(r.output).toContain('Management API token role: not a member')
    expect(patches(r.calls)).toEqual([])
  })

  it('config/auth failure: warning with the HTTP status only', async () => {
    const r = await runMain({ setting: 'skip', status: { [`GET /v1/projects/${REF}/config/auth`]: 500 } })
    expect(r.warnings).toEqual(['::warning::hosted-auth-signups: GET /config/auth failed (HTTP 500)'])
  })

  it.each([
    ['true', true, false],
    ['false', false, true],
  ])('%s: PATCHes disable_signup when different, then verifies', async (setting, before, want) => {
    const r = await runMain({ setting, disabled: before })
    expect(patches(r.calls)).toEqual([{ method: 'PATCH', path: `/v1/projects/${REF}/config/auth`, body: JSON.stringify({ disable_signup: want }) }])
    expect(r.calls.at(-1)).toMatchObject({ method: 'GET', path: `/v1/projects/${REF}/config/auth` })
    expect(r.warnings).toEqual([])
    expect(r.output).toContain(`changed to ${want ? 'disabled' : 'enabled'}`)
  })

  it.each([
    ['true', false],
    ['false', true],
  ])('%s: no PATCH when already set', async (setting, disabled) => {
    const r = await runMain({ setting, disabled })
    expect(patches(r.calls)).toEqual([])
    expect(r.warnings).toEqual([])
    expect(r.output).toContain('already set')
  })

  it.each(['Developer', 'Read-only'])('no PATCH for a %s token', async (role) => {
    const r = await runMain({ setting: 'false', role, disabled: false })
    expect(patches(r.calls)).toEqual([])
    expect(r.warnings).toHaveLength(1)
    expect(r.warnings[0]).toContain(`role: ${role}`)
  })

  it('Administrator may PATCH', async () => {
    const r = await runMain({ setting: 'false', role: 'Administrator', disabled: false })
    expect(patches(r.calls)).toHaveLength(1)
  })

  it('no PATCH when the role is unknown', async () => {
    const r = await runMain({ setting: 'false', disabled: false, status: { 'GET /v1/organizations/test-org/members': 401 } })
    expect(patches(r.calls)).toEqual([])
    expect(r.output).toContain('role: unknown')
  })

  it('PATCH failure: warning with the status', async () => {
    const r = await runMain({ setting: 'false', disabled: false, status: { [`PATCH /v1/projects/${REF}/config/auth`]: 403 } })
    expect(r.warnings).toEqual(['::warning::hosted-auth-signups: PATCH /config/auth failed (HTTP 403)'])
  })

  it('value unchanged after PATCH: warning', async () => {
    const r = await runMain({ setting: 'false', disabled: false, afterPatch: false })
    expect(r.warnings).toEqual(['::warning::hosted-auth-signups: PATCH /config/auth succeeded but sign-ups are still enabled'])
  })

  it('network error: warning with the error name only', async () => {
    const r = await runMain({ setting: 'skip', throwOn: `GET /v1/projects/${REF}/config/auth` })
    expect(r.warnings).toEqual(['::warning::hosted-auth-signups: GET /config/auth failed (TypeError)'])
  })

  it('never throws, even when every dependency throws', async () => {
    const boom = () => {
      throw new Error('boom')
    }
    const lines: string[] = []
    const deps: Deps = {
      env: { DATABASE_URL_PROD: 'x', SUPABASE_TOKEN: TOKEN, SUPABASE_PROJECT_ID_PROD: REF },
      fetch: boom as unknown as typeof fetch,
      readSetting: async () => 'false',
      log: line => lines.push(line),
    }
    await expect(main(deps)).resolves.toBeUndefined()
    await expect(main({ ...deps, readSetting: boom as unknown as Deps['readSetting'] })).resolves.toBeUndefined()
    expect(lines.every(l => l.startsWith('::warning::') || l.startsWith('hosted-auth-signups:'))).toBe(true)
  })

  it('CLI exits 0 even when it cannot connect', async () => {
    const proc = spawnSync('bun', ['scripts/hosted-auth-signups.ts'], {
      env: { PATH: process.env.PATH, DATABASE_URL_PROD: 'postgres://u:p@127.0.0.1:1/postgres', SUPABASE_TOKEN: TOKEN, SUPABASE_PROJECT_ID_PROD: REF },
      encoding: 'utf8',
      timeout: 30_000,
    })
    expect(proc.status).toBe(0)
    const out = proc.stdout
    expect(out).toContain(`::warning::hosted-auth-signups: reading ${SETTING_NAME} failed`)
    expect(out).not.toContain(TOKEN)
  })
})

describe('sync_hosted_auth_signups deploy job', () => {
  it('runs after supabase_deploy in production only, and never blocks the deploy', async () => {
    const source = await readFile(new URL('../.github/workflows/build_and_deploy.yml', import.meta.url), 'utf8')
    const jobs = (parse(source) as { jobs: Record<string, any> }).jobs
    const job = jobs.sync_hosted_auth_signups
    expect(job.needs).toEqual(['changes', 'supabase_deploy'])
    expect(job.if).toContain('always()')
    expect(job.if).toContain('needs.changes.result == \'success\'')
    expect(job.if).toContain('needs.changes.outputs.is_alpha != \'true\'')
    expect(job.if).toContain('(needs.supabase_deploy.result == \'success\' || needs.supabase_deploy.result == \'skipped\')')
    expect(job['continue-on-error']).toBe(true)
    expect(job['timeout-minutes']).toBe(3)
    const step = job.steps.find((s: { run?: string }) => s.run?.includes('scripts/hosted-auth-signups.ts'))
    expect(step.env).toEqual({
      DATABASE_URL_PROD: '${{ secrets.DATABASE_URL_PROD }}',
      SUPABASE_TOKEN: '${{ secrets.SUPABASE_TOKEN }}',
      SUPABASE_PROJECT_ID_PROD: '${{ secrets.SUPABASE_PROJECT_ID_PROD }}',
    })
    for (const [name, other] of Object.entries(jobs)) {
      const needs = [other.needs ?? []].flat()
      expect(needs, `${name} must not wait for sync_hosted_auth_signups`).not.toContain('sync_hosted_auth_signups')
    }
  })
})
