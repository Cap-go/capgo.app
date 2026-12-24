import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const DATABASE_URL = 'postgresql://db.example/postgres'
const INCLUDE_ALL_MARKER = 'Rerun the command with --include-all flag to apply these migrations:'

// The fake CLI verifies --workdir contains a real supabase/ directory (not a symlink escaping
// --workdir) holding config.toml, migrations, and templates so Supabase CLI v3 path containment
// checks pass, then appends one normalized line per call to $CALLS_FILE. The dry run prints
// $DRY_RUN_OUTPUT and fails when it is set; $FAIL_APPLY makes the real push fail.
const FAKE_SUPABASE = `#!/usr/bin/env bash
remote=''
workdir=''
args=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --remote=*) remote="\${1#--remote=}"; shift ;;
    --workdir) workdir="$2"; args+=("--workdir" "<WORKDIR>"); shift 2 ;;
    --workdir=*) workdir="\${1#--workdir=}"; args+=("--workdir" "<WORKDIR>"); shift ;;
    *) args+=("$1"); shift ;;
  esac
done
if [[ -z "$workdir" || -L "$workdir/supabase" || ! -d "$workdir/supabase/migrations" ]]; then
  echo "expected real workdir directory: $workdir/supabase/migrations" >&2
  exit 2
fi
if [[ ! -f "$workdir/supabase/config.toml" || ! -f "$workdir/supabase/templates/confirmation.html" ]]; then
  echo "missing config.toml or templates inside $workdir/supabase" >&2
  exit 2
fi
if [[ -L "$workdir/supabase/config.toml" || -L "$workdir/supabase/templates" || -L "$workdir/supabase/templates/confirmation.html" ]]; then
  echo "config.toml and templates must be copied files, not symlinks" >&2
  exit 2
fi
real_workdir="$(cd "$workdir" && pwd -P)"
real_config="$(cd "$(dirname "$workdir/supabase/config.toml")" && pwd -P)/$(basename "$workdir/supabase/config.toml")"
real_template="$(cd "$(dirname "$workdir/supabase/templates/confirmation.html")" && pwd -P)/$(basename "$workdir/supabase/templates/confirmation.html")"
if [[ "$real_config" != "$real_workdir/"* || "$real_template" != "$real_workdir/"* ]]; then
  echo "config or template resolves outside workdir: $real_config / $real_template" >&2
  exit 2
fi
ls "$workdir/supabase/migrations"/*.sql >/dev/null || exit 3
echo "supabase $remote \${args[*]}" >> "$CALLS_FILE"
if [[ "\${args[*]}" == *--dry-run* ]]; then
  [[ -z "\${DRY_RUN_OUTPUT:-}" ]] && exit 0
  printf '%b\\n' "$DRY_RUN_OUTPUT"
  exit 1
fi
[[ -n "\${FAIL_APPLY:-}" ]] && exit 1
exit 0
`

describe('push-release-migrations.sh', () => {
  let dir = ''
  let callsFile = ''

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'capgo-push-migrations-'))
    callsFile = join(dir, 'calls.log')
    writeFileSync(join(dir, 'supabase'), FAKE_SUPABASE)
    chmodSync(join(dir, 'supabase'), 0o755)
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
        DATABASE_URL,
        ...env,
      },
    })
    const calls = existsSync(callsFile) ? readFileSync(callsFile, 'utf8').trim().split('\n') : []
    return { status: result.status, stderr: result.stderr, calls }
  }

  it('exposes real backend/migrations through --workdir and pushes to DATABASE_URL only', () => {
    expect(readdirSync(join(process.cwd(), 'backend', 'migrations')).some(file => file.endsWith('.sql'))).toBe(true)
    const result = push({})
    expect(result.status, result.stderr).toBe(0)
    expect(result.calls).toEqual([
      `supabase ${DATABASE_URL} db push --workdir <WORKDIR> --dry-run`,
      `supabase ${DATABASE_URL} db push --workdir <WORKDIR> --yes`,
    ])
  })

  it('requires DATABASE_URL', () => {
    const result = push({ DATABASE_URL: '' })
    expect(result.status).not.toBe(0)
    expect(result.calls).toEqual([])
    expect(result.stderr).toContain('DATABASE_URL is required')
  })

  it('fails the deploy when the real push fails after a clean dry run', () => {
    const result = push({ FAIL_APPLY: '1' })
    expect(result.status).toBe(1)
    expect(result.calls.at(-1)).toBe(`supabase ${DATABASE_URL} db push --workdir <WORKDIR> --yes`)
  })

  it('pushes with --include-all when only allowlisted out-of-order migrations are pending', () => {
    const result = push({ DRY_RUN_OUTPUT: `${INCLUDE_ALL_MARKER}\\nsupabase/migrations/20261125134644_drop_pg_net.sql` })
    expect(result.status, result.stderr).toBe(0)
    expect(result.calls).toEqual([
      `supabase ${DATABASE_URL} db push --workdir <WORKDIR> --dry-run`,
      `supabase ${DATABASE_URL} db push --workdir <WORKDIR> --include-all --yes`,
    ])
  })

  it.each([
    ['an out-of-order migration that is not allowlisted', `${INCLUDE_ALL_MARKER}\\nsupabase/migrations/20261201000000_other.sql`],
    ['a dry run that fails for another reason', 'connection refused'],
  ])('refuses to push on %s', (_name, output) => {
    const result = push({ DRY_RUN_OUTPUT: output })
    expect(result.status).toBe(1)
    expect(result.calls).toEqual([`supabase ${DATABASE_URL} db push --workdir <WORKDIR> --dry-run`])
  })
})
