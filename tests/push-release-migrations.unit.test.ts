import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SUPABASE_URL = 'postgresql://supabase.example/postgres'
const PLANETSCALE_URL = 'postgresql://planetscale.example/postgres'

// Fake CLIs append one line per call to $CALLS_FILE and fail for the URL in $FAIL_URL.
const FAKE_SUPABASE = `#!/usr/bin/env bash
remote=''
for arg in "$@"; do [[ "$arg" == --remote=* ]] && remote="\${arg#--remote=}"; done
echo "supabase $remote $*" | sed "s| --remote=[^ ]*||" >> "$CALLS_FILE"
[[ -n "\${FAIL_URL:-}" && "$remote" == "$FAIL_URL" ]] && exit 1
exit 0
`
const FAKE_PSQL = `#!/usr/bin/env bash
echo "psql $1 \${@: -1}" >> "$CALLS_FILE"
[[ -n "\${FAIL_PSQL:-}" ]] && exit 1
exit 0
`

describe('push-release-migrations.sh', () => {
  let dir = ''
  let callsFile = ''

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'capgo-push-migrations-'))
    callsFile = join(dir, 'calls.log')
    writeFileSync(join(dir, 'supabase'), FAKE_SUPABASE)
    writeFileSync(join(dir, 'psql'), FAKE_PSQL)
    chmodSync(join(dir, 'supabase'), 0o755)
    chmodSync(join(dir, 'psql'), 0o755)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function push(env: Record<string, string>) {
    const result = spawnSync('bash', [join(process.cwd(), 'scripts', 'push-release-migrations.sh')], {
      encoding: 'utf8',
      env: {
        PATH: `${dir}${delimiter}${process.env.PATH ?? ''}`,
        CALLS_FILE: callsFile,
        DATABASE_URL: SUPABASE_URL,
        ...env,
      },
    })
    const calls = existsSync(callsFile) ? readFileSync(callsFile, 'utf8').trim().split('\n') : []
    return { status: result.status, stderr: result.stderr, calls }
  }

  it('pushes only Supabase when PLANETSCALE_DB_URL is unset', () => {
    const result = push({})
    expect(result.status).toBe(0)
    expect(result.calls).toEqual([
      `supabase ${SUPABASE_URL} db push --dry-run`,
      `supabase ${SUPABASE_URL} db push --yes`,
    ])
  })

  it('pushes PlanetScale first, then Supabase, then refreshes the subscription', () => {
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL })
    expect(result.status).toBe(0)
    expect(result.calls).toEqual([
      `supabase ${PLANETSCALE_URL} db push --dry-run`,
      `supabase ${PLANETSCALE_URL} db push --yes`,
      `supabase ${SUPABASE_URL} db push --dry-run`,
      `supabase ${SUPABASE_URL} db push --yes`,
      `psql ${PLANETSCALE_URL} ALTER SUBSCRIPTION capgo_ps_sub REFRESH PUBLICATION`,
    ])
  })

  it.each([
    ['sslrootcert=system', 'sslrootcert=CA_BUNDLE&sslmode=verify-full'],
    ['sslmode=verify-full&sslrootcert=system', 'sslmode=verify-full&sslrootcert=CA_BUNDLE'],
    ['sslmode=require&sslrootcert=system&application_name=migrations', 'sslmode=verify-full&sslrootcert=CA_BUNDLE&application_name=migrations'],
  ])('uses the OS CA file for both clients when the URL has %s', (query, expectedQuery) => {
    const caBundle = process.platform === 'darwin' ? '/etc/ssl/cert.pem' : '/etc/ssl/certs/ca-certificates.crt'
    const normalizedUrl = `${PLANETSCALE_URL}?${expectedQuery.replace('CA_BUNDLE', caBundle)}`
    const result = push({ PLANETSCALE_DB_URL: `${PLANETSCALE_URL}?${query}` })
    expect(result.status).toBe(0)
    expect(result.calls).toEqual([
      `supabase ${normalizedUrl} db push --dry-run`,
      `supabase ${normalizedUrl} db push --yes`,
      `supabase ${SUPABASE_URL} db push --dry-run`,
      `supabase ${SUPABASE_URL} db push --yes`,
      `psql ${normalizedUrl} ALTER SUBSCRIPTION capgo_ps_sub REFRESH PUBLICATION`,
    ])
  })

  it('preserves an explicit PlanetScale CA file path', () => {
    const url = `${PLANETSCALE_URL}?sslmode=verify-full&sslrootcert=/custom/ca.pem`
    const result = push({ PLANETSCALE_DB_URL: url })
    expect(result.status).toBe(0)
    expect(result.calls[0]).toBe(`supabase ${url} db push --dry-run`)
    expect(result.calls.at(-1)).toBe(`psql ${url} ALTER SUBSCRIPTION capgo_ps_sub REFRESH PUBLICATION`)
  })

  it('stops before Supabase when the PlanetScale push fails', () => {
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL, FAIL_URL: PLANETSCALE_URL })
    expect(result.status).toBe(1)
    expect(result.calls.every(call => !call.includes(SUPABASE_URL) && !call.startsWith('psql'))).toBe(true)
    expect(result.stderr).toContain('PlanetScale migration push failed; Supabase was not touched')
  })

  it('does not refresh the subscription when the Supabase push fails', () => {
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL, FAIL_URL: SUPABASE_URL })
    expect(result.status).toBe(1)
    expect(result.calls.some(call => call.startsWith('psql'))).toBe(false)
    expect(result.stderr).toContain('Supabase migration push failed after PlanetScale succeeded')
  })

  it('fails the deploy with the rerun command when REFRESH PUBLICATION fails', () => {
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL, PLANETSCALE_SUBSCRIPTION: 'other_sub', FAIL_PSQL: '1' })
    expect(result.status).toBe(1)
    expect(result.calls.at(-1)).toBe(`psql ${PLANETSCALE_URL} ALTER SUBSCRIPTION other_sub REFRESH PUBLICATION`)
    expect(result.stderr).toContain('Rerun only: ALTER SUBSCRIPTION other_sub REFRESH PUBLICATION')
  })

  it('rejects a subscription name that is not a plain identifier before pushing anything', () => {
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL, PLANETSCALE_SUBSCRIPTION: 'x; DROP TABLE apps' })
    expect(result.status).toBe(1)
    expect(result.calls).toEqual([])
  })
})
