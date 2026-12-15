import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SUPABASE_URL = 'postgresql://supabase.example/postgres'
const PLANETSCALE_URL = 'postgresql://planetscale.example/postgres'

// Fake CLIs append one line per call to $CALLS_FILE and fail for the URL in $FAIL_URL
// ($FAIL_APPLY_URL: the dry run passes and only the real push fails).
const FAKE_SUPABASE = `#!/usr/bin/env bash
remote=''
for arg in "$@"; do [[ "$arg" == --remote=* ]] && remote="\${arg#--remote=}"; done
echo "supabase $remote $*" | sed "s| --remote=[^ ]*||" >> "$CALLS_FILE"
[[ -n "\${FAIL_URL:-}" && "$remote" == "$FAIL_URL" ]] && exit 1
[[ -n "\${FAIL_APPLY_URL:-}" && "$remote" == "$FAIL_APPLY_URL" && "$*" != *--dry-run* ]] && exit 1
exit 0
`
// The fake psql answers the table listing with $TABLES_BEFORE, then $TABLES_AFTER, and the
// publication lookup with $PUBLICATION_EXISTS; it fails when the SQL contains $FAIL_PSQL.
const FAKE_PSQL = `#!/usr/bin/env bash
sql="\${@: -1}"
case "$sql" in
  *'FROM pg_class'*) label='list tables' ;;
  *'FROM pg_publication'*) label='publication exists' ;;
  *) label="$sql" ;;
esac
echo "psql $1 $label" >> "$CALLS_FILE"
[[ -n "\${FAIL_PSQL:-}" && "$sql" == *"$FAIL_PSQL"* ]] && exit 1
if [[ "$label" == 'list tables' ]]; then
  if [[ -e "$CALLS_FILE.listed" && -n "\${FAIL_LIST_AFTER:-}" ]]; then exit 1; fi
  if [[ -e "$CALLS_FILE.listed" ]]; then printf '%b\n' "\${TABLES_AFTER:-}"; else touch "$CALLS_FILE.listed"; printf '%b\n' "\${TABLES_BEFORE:-}"; fi
elif [[ "$label" == 'publication exists' ]]; then
  echo "\${PUBLICATION_EXISTS:-1}"
fi
exit 0
`
const LIST = `psql ${SUPABASE_URL} list tables`
const REFRESH = `psql ${PLANETSCALE_URL} ALTER SUBSCRIPTION capgo_ps_sub REFRESH PUBLICATION`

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
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL, TABLES_BEFORE: 'public.apps', TABLES_AFTER: 'public.apps' })
    expect(result.status).toBe(0)
    expect(result.calls).toEqual([
      LIST,
      `supabase ${PLANETSCALE_URL} db push --dry-run`,
      `supabase ${PLANETSCALE_URL} db push --yes`,
      `supabase ${SUPABASE_URL} db push --dry-run`,
      `supabase ${SUPABASE_URL} db push --yes`,
      LIST,
      REFRESH,
    ])
  })

  it('adds only the tables this release created to the publication, before the refresh', () => {
    const result = push({
      PLANETSCALE_DB_URL: PLANETSCALE_URL,
      TABLES_BEFORE: 'public.apps\\nprivate.keys',
      TABLES_AFTER: 'public.apps\\npublic."New Table"\\nprivate.keys\\npgmq.q_jobs',
    })
    expect(result.status).toBe(0)
    expect(result.calls.slice(-4)).toEqual([
      LIST,
      `psql ${SUPABASE_URL} publication exists`,
      `psql ${SUPABASE_URL} ALTER PUBLICATION capgo_ps_pub ADD TABLE pgmq.q_jobs,public."New Table"`,
      REFRESH,
    ])
  })

  it('skips the publication change when the publication does not exist yet', () => {
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL, TABLES_AFTER: 'public.t', PUBLICATION_EXISTS: '0' })
    expect(result.status).toBe(0)
    expect(result.calls.some(call => call.includes('ALTER PUBLICATION'))).toBe(false)
    expect(result.calls.at(-1)).toBe(REFRESH)
  })

  it('does not refresh when adding the new tables to the publication fails, and prints the rerun commands', () => {
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL, TABLES_AFTER: 'public.t', FAIL_PSQL: 'ALTER PUBLICATION' })
    expect(result.status).toBe(1)
    expect(result.calls).not.toContain(REFRESH)
    expect(result.stderr).toContain('on Supabase: ALTER PUBLICATION capgo_ps_pub ADD TABLE public.t; then on PlanetScale: ALTER SUBSCRIPTION capgo_ps_sub REFRESH PUBLICATION')
  })

  it('fails before the refresh when the publication lookup fails', () => {
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL, TABLES_AFTER: 'public.t', FAIL_PSQL: 'FROM pg_publication' })
    expect(result.status).toBe(1)
    expect(result.calls).not.toContain(REFRESH)
    expect(result.stderr).toContain('looking up the publication failed')
  })

  it('prints the tables a failed Supabase push already created, for after the rerun', () => {
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL, FAIL_URL: SUPABASE_URL, TABLES_AFTER: 'public.t' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('already created public.t on Supabase. After the rerun, run on Supabase: ALTER PUBLICATION capgo_ps_pub ADD TABLE public.t')
  })

  it('still prints publication guidance when the failed Supabase push also breaks the table listing', () => {
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL, FAIL_URL: SUPABASE_URL, FAIL_LIST_AFTER: '1' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Could not check which tables this failed push already created')
    expect(result.stderr).toContain('ALTER PUBLICATION capgo_ps_pub ADD TABLE <new tables>')
  })

  it('lists tables only in the replicated schemas, and stops before any push if that fails', () => {
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL, FAIL_PSQL: 'string_to_array(\'public,private,auth_cf,pgmq\', \',\')' })
    expect(result.status).toBe(1)
    expect(result.calls).toEqual([LIST])
    expect(result.stderr).toContain('no migration was pushed')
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
      LIST,
      `supabase ${normalizedUrl} db push --dry-run`,
      `supabase ${normalizedUrl} db push --yes`,
      `supabase ${SUPABASE_URL} db push --dry-run`,
      `supabase ${SUPABASE_URL} db push --yes`,
      LIST,
      `psql ${normalizedUrl} ALTER SUBSCRIPTION capgo_ps_sub REFRESH PUBLICATION`,
    ])
  })

  it('preserves an explicit PlanetScale CA file path', () => {
    const url = `${PLANETSCALE_URL}?sslmode=verify-full&sslrootcert=/custom/ca.pem`
    const result = push({ PLANETSCALE_DB_URL: url })
    expect(result.status).toBe(0)
    expect(result.calls[1]).toBe(`supabase ${url} db push --dry-run`)
    expect(result.calls.at(-1)).toBe(`psql ${url} ALTER SUBSCRIPTION capgo_ps_sub REFRESH PUBLICATION`)
  })

  it.each([
    ['PlanetScale', PLANETSCALE_URL, 'PlanetScale migration push failed; Supabase was not touched'],
    ['Supabase', SUPABASE_URL, 'Supabase migration push failed after PlanetScale succeeded'],
  ])('fails when only the real %s push fails after a clean dry run', (_name, url, message) => {
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL, FAIL_APPLY_URL: url })
    expect(result.status).toBe(1)
    expect(result.calls).toContain(`supabase ${url} db push --yes`)
    expect(result.calls).not.toContain(REFRESH)
    expect(result.stderr).toContain(message)
  })

  it('stops before Supabase when the PlanetScale push fails', () => {
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL, FAIL_URL: PLANETSCALE_URL })
    expect(result.status).toBe(1)
    expect(result.calls.slice(1).every(call => !call.includes(SUPABASE_URL) && !call.startsWith('psql'))).toBe(true)
    expect(result.stderr).toContain('PlanetScale migration push failed; Supabase was not touched')
  })

  it('does not refresh the subscription when the Supabase push fails', () => {
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL, FAIL_URL: SUPABASE_URL })
    expect(result.status).toBe(1)
    expect(result.calls.filter(call => call.startsWith('psql'))).toEqual([LIST, LIST])
    expect(result.stderr).toContain('Supabase migration push failed after PlanetScale succeeded')
  })

  it('fails the deploy with the rerun command when REFRESH PUBLICATION fails', () => {
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL, PLANETSCALE_SUBSCRIPTION: 'other_sub', FAIL_PSQL: 'ALTER SUBSCRIPTION' })
    expect(result.status).toBe(1)
    expect(result.calls.at(-1)).toBe(`psql ${PLANETSCALE_URL} ALTER SUBSCRIPTION other_sub REFRESH PUBLICATION`)
    expect(result.stderr).toContain('Rerun only: ALTER SUBSCRIPTION other_sub REFRESH PUBLICATION')
  })

  it.each([
    ['PLANETSCALE_SUBSCRIPTION'],
    ['SUPABASE_PUBLICATION'],
  ])('rejects a %s that is not a plain identifier before pushing anything', (name) => {
    const result = push({ PLANETSCALE_DB_URL: PLANETSCALE_URL, [name]: 'x; DROP TABLE apps' })
    expect(result.status).toBe(1)
    expect(result.calls).toEqual([])
  })
})
