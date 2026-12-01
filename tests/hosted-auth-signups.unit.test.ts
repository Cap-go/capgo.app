/* eslint-disable no-template-curly-in-string -- Tests assert literal GitHub Actions expressions. */
import type { Deps } from '../scripts/hosted-auth-signups.ts'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { createPgliteEngine, Database } from 'tinbase'
import { describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { FIELDS, main, SETTING_NAMES } from '../scripts/hosted-auth-signups.ts'

const TOKEN = 'sbp_test_token_value'
const REF = 'testprojectref'
const USER_ID = 'user-id-1234'
const EMAIL = 'owner@example.com'
const SECRET = 'smtp-password-should-never-leak'
const AUTH_PATH = `/v1/projects/${REF}/config/auth`

const [SIGNUPS, EMAIL_PROVIDER, SAML] = SETTING_NAMES
type Field = (typeof FIELDS)[number]
type AuthState = Record<Field['key'], boolean | null>

interface Scenario {
  // Values in private.settings; a setting not listed is skip_dont_read, null means missing.
  settings?: Record<string, string | null> | Error
  env?: Record<string, string | undefined>
  role?: string
  auth?: Partial<AuthState>
  // When set, a successful PATCH leaves the auth config unchanged.
  ignorePatch?: boolean
  status?: Partial<Record<string, number>>
  throwOn?: string
  memberId?: string
}

// The auth config value that means `enabled` for this field.
const raw = (field: Field, enabled: boolean): boolean => field.inverted ? !enabled : enabled
const state = (enabled: boolean): string => enabled ? 'enabled' : 'disabled'

function run(scenario: Scenario) {
  const lines: string[] = []
  const calls: { method: string, path: string, body?: string }[] = []
  let auth: AuthState = { disable_signup: false, external_email_enabled: true, saml_enabled: true, ...scenario.auth }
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
    if (key === `GET ${AUTH_PATH}`)
      return respond(key, { ...auth, smtp_pass: SECRET, external_google_secret: SECRET, saml_external_url: SECRET })
    if (key === `PATCH ${AUTH_PATH}`) {
      const res = respond(key, { ...auth, smtp_pass: SECRET })
      if (res.ok && !scenario.ignorePatch)
        auth = { ...auth, ...JSON.parse(init?.body as string) }
      return res
    }
    throw new Error(`unexpected call ${key}`)
  })
  const readSettings = vi.fn(async (_url: string) => {
    if (scenario.settings instanceof Error)
      throw scenario.settings
    const values: Record<string, string | null> = Object.fromEntries(SETTING_NAMES.map(n => [n, 'skip_dont_read']))
    for (const [name, value] of Object.entries(scenario.settings ?? {})) {
      if (value === null)
        delete values[name]
      else
        values[name] = value
    }
    return values
  })
  const deps: Deps = {
    env: { DATABASE_URL_PROD: 'postgres://u:dbpass@db.example.com/postgres', SUPABASE_TOKEN: TOKEN, SUPABASE_PROJECT_ID_PROD: REF, ...scenario.env },
    fetch: fetchMock as unknown as typeof fetch,
    readSettings,
    log: line => lines.push(line),
  }
  return { deps, lines, calls, readSettings, fetchMock }
}

async function runMain(scenario: Scenario) {
  const ctx = run(scenario)
  await expect(main(ctx.deps)).resolves.toBeUndefined()
  const output = ctx.lines.join('\n')
  // Nothing private ever reaches the public logs.
  for (const secret of [TOKEN, USER_ID, EMAIL, SECRET, 'dbpass', 'secret context'])
    expect(output).not.toContain(secret)
  // private.settings is read once per run.
  expect(ctx.readSettings.mock.calls.length).toBeLessThanOrEqual(1)
  return { ...ctx, output, warnings: ctx.lines.filter(l => l.startsWith('::warning::')) }
}

const patches = (calls: { method: string }[]) => calls.filter(c => c.method === 'PATCH')

describe('hosted-auth-signups', () => {
  it('maps each setting to its Management API field', () => {
    expect(FIELDS.map(f => [f.setting, f.key, f.inverted])).toEqual([
      ['SUPABASE_HOSTED_GOTRUE_NEW_SIGNUPS_ENABLED', 'disable_signup', true],
      ['SUPABASE_HOSTED_GOTRUE_EMAIL_PROVIDER_ENABLED', 'external_email_enabled', false],
      ['SUPABASE_HOSTED_GOTRUE_SAML_ENABLED', 'saml_enabled', false],
    ])
  })

  it('all skip_dont_read: no Management API call', async () => {
    const r = await runMain({})
    expect(r.readSettings).toHaveBeenCalledTimes(1)
    expect(r.fetchMock).not.toHaveBeenCalled()
    expect(r.warnings).toEqual([])
    for (const name of SETTING_NAMES)
      expect(r.output).toContain(`${name}=skip_dont_read`)
  })

  describe.each(FIELDS.map(f => [f.setting, f] as const))('%s', (setting, field) => {
    it.each([
      ['missing', null],
      ['unknown', 'yes'],
      ['empty', ''],
    ])('%s value: one warning, no API call', async (_name, value) => {
      const r = await runMain({ settings: { [setting]: value } })
      expect(r.fetchMock).not.toHaveBeenCalled()
      expect(r.warnings).toHaveLength(1)
      expect(r.warnings[0]).toContain(setting)
    })

    it('unknown value is not echoed', async () => {
      const r = await runMain({ settings: { [setting]: 'maybe-a-secret' } })
      expect(r.output).not.toContain('maybe-a-secret')
    })

    it.each([true, false])('skip: logs role and state (enabled=%s), never PATCHes', async (enabled) => {
      const r = await runMain({ settings: { [setting]: 'skip' }, auth: { [field.key]: raw(field, enabled) } })
      expect(patches(r.calls)).toEqual([])
      expect(r.warnings).toEqual([])
      expect(r.output).toContain('Management API token role: Owner')
      expect(r.output).toContain(`hosted Auth ${field.label}: ${state(enabled)}`)
      expect(r.output).toContain(`${setting}=skip, nothing changed`)
    })

    it.each([
      ['true', true],
      ['false', false],
    ])('%s: PATCHes only this field when different, then verifies', async (value, want) => {
      const r = await runMain({ settings: { [setting]: value }, auth: { [field.key]: raw(field, !want) } })
      expect(patches(r.calls)).toEqual([{ method: 'PATCH', path: AUTH_PATH, body: JSON.stringify({ [field.key]: raw(field, want) }) }])
      expect(r.calls.at(-1)).toMatchObject({ method: 'GET', path: AUTH_PATH })
      expect(r.warnings).toEqual([])
      expect(r.output).toContain(`hosted Auth ${field.label} changed to ${state(want)}`)
    })

    it.each([
      ['true', true],
      ['false', false],
    ])('%s: no PATCH when already set', async (value, enabled) => {
      const r = await runMain({ settings: { [setting]: value }, auth: { [field.key]: raw(field, enabled) } })
      expect(patches(r.calls)).toEqual([])
      expect(r.warnings).toEqual([])
      expect(r.output).toContain(`${setting}=${value}, already set`)
    })

    it.each(['Developer', 'Read-only'])('no PATCH for a %s token', async (role) => {
      const r = await runMain({ settings: { [setting]: 'false' }, role, auth: { [field.key]: raw(field, true) } })
      expect(patches(r.calls)).toEqual([])
      expect(r.warnings).toHaveLength(1)
      expect(r.warnings[0]).toContain(`role: ${role}`)
    })

    it('value unchanged after PATCH: warning', async () => {
      const r = await runMain({ settings: { [setting]: 'false' }, auth: { [field.key]: raw(field, true) }, ignorePatch: true })
      expect(r.warnings).toEqual([`::warning::hosted-auth-signups: PATCH /config/auth succeeded but ${field.label} is not disabled`])
    })

    it('field absent from GET /config/auth: warning, left alone', async () => {
      const r = await runMain({ settings: { [setting]: 'false' }, auth: { [field.key]: null } })
      expect(patches(r.calls)).toEqual([])
      expect(r.warnings).toEqual([`::warning::hosted-auth-signups: GET /config/auth has no ${field.key}, ${setting} left alone`])
    })
  })

  it('several changes go in one PATCH holding only the changed fields', async () => {
    const r = await runMain({
      settings: { [SIGNUPS]: 'false', [EMAIL_PROVIDER]: 'false', [SAML]: 'true' },
      auth: { disable_signup: false, external_email_enabled: true, saml_enabled: true },
    })
    expect(patches(r.calls)).toEqual([{ method: 'PATCH', path: AUTH_PATH, body: JSON.stringify({ disable_signup: true, external_email_enabled: false }) }])
    expect(r.calls.filter(c => c.path === AUTH_PATH && c.method === 'GET')).toHaveLength(2)
    expect(r.warnings).toEqual([])
    expect(r.output).toContain(`${SAML}=true, already set`)
    expect(r.output).toContain('hosted Auth sign-ups changed to disabled')
    expect(r.output).toContain('hosted Auth Email provider changed to disabled')
  })

  it('a bad value on one setting leaves the others working', async () => {
    const r = await runMain({ settings: { [SIGNUPS]: 'nope', [EMAIL_PROVIDER]: 'false', [SAML]: 'skip' } })
    expect(r.warnings).toHaveLength(1)
    expect(r.warnings[0]).toContain(SIGNUPS)
    expect(patches(r.calls)).toEqual([{ method: 'PATCH', path: AUTH_PATH, body: JSON.stringify({ external_email_enabled: false }) }])
    expect(r.output).toContain(`${SAML}=skip, nothing changed`)
    expect(r.output).not.toContain('hosted Auth sign-ups:')
  })

  it('a non-admin token gets one warning for all writes and no PATCH', async () => {
    const r = await runMain({ settings: { [EMAIL_PROVIDER]: 'false', [SAML]: 'false' }, role: 'Developer' })
    expect(patches(r.calls)).toEqual([])
    expect(r.warnings).toEqual([`::warning::hosted-auth-signups: ${EMAIL_PROVIDER}=false, ${SAML}=false needs an Owner or Administrator token (role: Developer), nothing changed`])
  })

  it('no DATABASE_URL_PROD: warning, no DB read, no API call', async () => {
    const r = await runMain({ env: { DATABASE_URL_PROD: undefined } })
    expect(r.readSettings).not.toHaveBeenCalled()
    expect(r.fetchMock).not.toHaveBeenCalled()
    expect(r.warnings).toHaveLength(1)
  })

  it('DB read failure: warning with the error name only', async () => {
    const r = await runMain({ settings: new Error('password authentication failed: dbpass') })
    expect(r.fetchMock).not.toHaveBeenCalled()
    expect(r.warnings).toEqual(['::warning::hosted-auth-signups: reading private.settings failed (Error), nothing done'])
  })

  it.each(['SUPABASE_TOKEN', 'SUPABASE_PROJECT_ID_PROD'])('no %s: warning, no API call', async (name) => {
    const r = await runMain({ settings: { [SIGNUPS]: 'skip' }, env: { [name]: '' } })
    expect(r.fetchMock).not.toHaveBeenCalled()
    expect(r.warnings).toHaveLength(1)
  })

  it('skip: role lookup failure still reports the state', async () => {
    const r = await runMain({ settings: { [SIGNUPS]: 'skip' }, status: { 'GET /v1/profile': 403 } })
    expect(r.warnings).toEqual(['::warning::hosted-auth-signups: GET /v1/profile failed (HTTP 403)'])
    expect(r.output).toContain('Management API token role: unknown')
    expect(r.output).toContain('hosted Auth sign-ups: enabled')
  })

  it('token user missing from the org members: role "not a member", no PATCH', async () => {
    const r = await runMain({ settings: { [SIGNUPS]: 'false' }, memberId: 'someone-new' })
    expect(r.output).toContain('Management API token role: not a member')
    expect(patches(r.calls)).toEqual([])
  })

  it('config/auth failure: warning with the HTTP status only', async () => {
    const r = await runMain({ settings: { [SIGNUPS]: 'skip' }, status: { [`GET ${AUTH_PATH}`]: 500 } })
    expect(r.warnings).toEqual(['::warning::hosted-auth-signups: GET /config/auth failed (HTTP 500)'])
  })

  it('Administrator may PATCH', async () => {
    const r = await runMain({ settings: { [SIGNUPS]: 'false' }, role: 'Administrator' })
    expect(patches(r.calls)).toHaveLength(1)
  })

  it('no PATCH when the role is unknown', async () => {
    const r = await runMain({ settings: { [SIGNUPS]: 'false' }, status: { 'GET /v1/organizations/test-org/members': 401 } })
    expect(patches(r.calls)).toEqual([])
    expect(r.output).toContain('role: unknown')
  })

  it('PATCH failure: warning with the status', async () => {
    const r = await runMain({ settings: { [SIGNUPS]: 'false' }, status: { [`PATCH ${AUTH_PATH}`]: 403 } })
    expect(r.warnings).toEqual(['::warning::hosted-auth-signups: PATCH /config/auth failed (HTTP 403)'])
  })

  it('network error: warning with the error name only', async () => {
    const r = await runMain({ settings: { [SIGNUPS]: 'skip' }, throwOn: `GET ${AUTH_PATH}` })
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
      readSettings: async () => Object.fromEntries(SETTING_NAMES.map(n => [n, 'false'])),
      log: line => lines.push(line),
    }
    await expect(main(deps)).resolves.toBeUndefined()
    await expect(main({ ...deps, readSettings: boom as unknown as Deps['readSettings'] })).resolves.toBeUndefined()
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
    expect(out).toContain('::warning::hosted-auth-signups: reading private.settings failed')
    expect(out).not.toContain(TOKEN)
  })
})

describe('hosted Auth settings migration', () => {
  it('seeds a missing setting to skip and keeps an existing value', async () => {
    const migration = await readFile(new URL('../supabase/migrations/20261201130000_hosted_auth_email_saml_settings.sql', import.meta.url), 'utf8')
    const database = await Database.create(await createPgliteEngine())
    try {
      await database.query('CREATE SCHEMA private')
      await database.query('CREATE TABLE private.settings (name text PRIMARY KEY CHECK (name <> \'\'), value text NOT NULL)')
      await database.query(`INSERT INTO private.settings (name, value) VALUES ('${EMAIL_PROVIDER}', 'false')`)
      await database.query(migration)
      const { rows } = await database.query('SELECT name, value FROM private.settings ORDER BY name')
      expect(rows.map(row => [row.name, row.value])).toEqual([
        [EMAIL_PROVIDER, 'false'],
        [SAML, 'skip'],
      ])
    }
    finally {
      await database.close()
    }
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
