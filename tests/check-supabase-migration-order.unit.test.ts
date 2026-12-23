import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { describe, expect, it } from 'vitest'

function run(command: string, args: string[], cwd: string, env = process.env) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env,
  })

  if (result.status !== 0) {
    throw new Error([
      `${command} ${args.join(' ')} failed with ${result.status}`,
      result.stdout,
      result.stderr,
    ].join('\n'))
  }

  return result
}

function resolveGitPath(): string {
  return run('bash', ['-lc', 'command -v git'], process.cwd()).stdout.trim()
}

describe('supabase migration order check', () => {
  it('uses the local PR merge parent instead of fetching in GitHub pull request runs', () => {
    const repoDir = mkdtempSync(join(tmpdir(), 'capgo-migration-order-'))
    const fakeBinDir = join(repoDir, 'fake-bin')
    const migrationsDir = join(repoDir, 'backend', 'migrations')
    const scriptPath = join(process.cwd(), 'scripts', 'check-supabase-migration-order.sh')
    const realGit = resolveGitPath()

    try {
      mkdirSync(migrationsDir, { recursive: true })
      run('git', ['init', '-b', 'main'], repoDir)
      run('git', ['config', 'user.email', 'test@example.com'], repoDir)
      run('git', ['config', 'user.name', 'Capgo Test'], repoDir)
      run('git', ['config', 'commit.gpgsign', 'false'], repoDir)

      writeFileSync(join(migrationsDir, '20260101000000_base.sql'), 'select 1;\n')
      run('git', ['add', '.'], repoDir)
      run('git', ['commit', '-m', 'base migration'], repoDir)

      run('git', ['checkout', '-b', 'feature'], repoDir)
      writeFileSync(join(migrationsDir, '20260102000000_feature.sql'), 'select 2;\n')
      run('git', ['add', '.'], repoDir)
      run('git', ['commit', '-m', 'feature migration'], repoDir)

      run('git', ['checkout', 'main'], repoDir)
      run('git', ['merge', '--no-ff', 'feature', '-m', 'merge feature'], repoDir)

      mkdirSync(fakeBinDir)
      writeFileSync(join(fakeBinDir, 'git'), `#!/usr/bin/env bash
if [[ "$1" == "fetch" ]]; then
  echo "unexpected git fetch" >&2
  exit 88
fi
exec "$REAL_GIT" "$@"
`)
      chmodSync(join(fakeBinDir, 'git'), 0o755)

      const result = spawnSync('bash', [scriptPath], {
        cwd: repoDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_BASE_REF: 'main',
          GITHUB_EVENT_NAME: 'pull_request',
          PATH: `${fakeBinDir}${delimiter}${process.env.PATH ?? ''}`,
          REAL_GIT: realGit,
        },
      })

      expect(result.status).toBe(0)
      expect(result.stderr).not.toContain('unexpected git fetch')
      expect(result.stdout).toContain('Checking Supabase migrations against local merge base parent (main)')
      expect(result.stdout).toContain('Supabase migration filenames are unique')
    }
    finally {
      rmSync(repoDir, { recursive: true, force: true })
    }
  })

  it('allows a content-preserving relocation from supabase/migrations to backend/migrations', () => {
    const repoDir = mkdtempSync(join(tmpdir(), 'capgo-migration-relocate-'))
    const oldDir = join(repoDir, 'supabase', 'migrations')
    const newDir = join(repoDir, 'backend', 'migrations')
    const scriptPath = join(process.cwd(), 'scripts', 'check-supabase-migration-order.sh')

    try {
      mkdirSync(oldDir, { recursive: true })
      run('git', ['init', '-b', 'main'], repoDir)
      run('git', ['config', 'user.email', 'test@example.com'], repoDir)
      run('git', ['config', 'user.name', 'Capgo Test'], repoDir)
      run('git', ['config', 'commit.gpgsign', 'false'], repoDir)

      writeFileSync(join(oldDir, '20260101000000_first.sql'), 'select 1;\n')
      writeFileSync(join(oldDir, '20260102000000_second.sql'), 'select 2;\n')
      run('git', ['add', '.'], repoDir)
      run('git', ['commit', '-m', 'base migrations'], repoDir)

      run('git', ['checkout', '-b', 'relocate'], repoDir)
      mkdirSync(newDir, { recursive: true })
      run('git', ['mv', 'supabase/migrations/20260101000000_first.sql', 'backend/migrations/20260101000000_first.sql'], repoDir)
      run('git', ['mv', 'supabase/migrations/20260102000000_second.sql', 'backend/migrations/20260102000000_second.sql'], repoDir)
      run('git', ['commit', '-m', 'relocate migrations'], repoDir)

      run('git', ['checkout', 'main'], repoDir)
      run('git', ['merge', '--no-ff', 'relocate', '-m', 'merge relocate'], repoDir)

      const result = spawnSync('bash', [scriptPath], {
        cwd: repoDir,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_BASE_REF: 'main', GITHUB_EVENT_NAME: 'pull_request' },
      })

      expect(result.status, result.stdout + result.stderr).toBe(0)
      expect(result.stdout).toContain('Allowing content-preserving relocation from supabase/migrations to backend/migrations')
    }
    finally {
      rmSync(repoDir, { recursive: true, force: true })
    }
  })

  it('rejects a relocation from supabase/migrations to backend/migrations that edits content', () => {
    const repoDir = mkdtempSync(join(tmpdir(), 'capgo-migration-relocate-edit-'))
    const oldDir = join(repoDir, 'supabase', 'migrations')
    const newDir = join(repoDir, 'backend', 'migrations')
    const scriptPath = join(process.cwd(), 'scripts', 'check-supabase-migration-order.sh')

    try {
      mkdirSync(oldDir, { recursive: true })
      run('git', ['init', '-b', 'main'], repoDir)
      run('git', ['config', 'user.email', 'test@example.com'], repoDir)
      run('git', ['config', 'user.name', 'Capgo Test'], repoDir)
      run('git', ['config', 'commit.gpgsign', 'false'], repoDir)

      writeFileSync(join(oldDir, '20260101000000_first.sql'), 'select 1;\n')
      writeFileSync(join(oldDir, '20260102000000_second.sql'), 'select 2;\n')
      run('git', ['add', '.'], repoDir)
      run('git', ['commit', '-m', 'base migrations'], repoDir)

      run('git', ['checkout', '-b', 'relocate-edit'], repoDir)
      mkdirSync(newDir, { recursive: true })
      run('git', ['mv', 'supabase/migrations/20260101000000_first.sql', 'backend/migrations/20260101000000_first.sql'], repoDir)
      run('git', ['mv', 'supabase/migrations/20260102000000_second.sql', 'backend/migrations/20260102000000_second.sql'], repoDir)
      writeFileSync(join(newDir, '20260101000000_first.sql'), 'select 123;\n')
      run('git', ['add', '.'], repoDir)
      run('git', ['commit', '-m', 'relocate and edit migration'], repoDir)

      run('git', ['checkout', 'main'], repoDir)
      run('git', ['merge', '--no-ff', 'relocate-edit', '-m', 'merge relocate-edit'], repoDir)

      const result = spawnSync('bash', [scriptPath], {
        cwd: repoDir,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_BASE_REF: 'main', GITHUB_EVENT_NAME: 'pull_request' },
      })

      expect(result.status).toBe(1)
      expect(result.stdout).toContain('20260101000000_first.sql')
    }
    finally {
      rmSync(repoDir, { recursive: true, force: true })
    }
  })

  it('rejects a new migration added under legacy supabase/migrations against a backend-only base', () => {
    const repoDir = mkdtempSync(join(tmpdir(), 'capgo-migration-legacy-add-'))
    const oldDir = join(repoDir, 'supabase', 'migrations')
    const newDir = join(repoDir, 'backend', 'migrations')
    const scriptPath = join(process.cwd(), 'scripts', 'check-supabase-migration-order.sh')

    try {
      mkdirSync(newDir, { recursive: true })
      run('git', ['init', '-b', 'main'], repoDir)
      run('git', ['config', 'user.email', 'test@example.com'], repoDir)
      run('git', ['config', 'user.name', 'Capgo Test'], repoDir)
      run('git', ['config', 'commit.gpgsign', 'false'], repoDir)

      writeFileSync(join(newDir, '20260101000000_base.sql'), 'select 1;\n')
      run('git', ['add', '.'], repoDir)
      run('git', ['commit', '-m', 'base backend migration'], repoDir)

      run('git', ['checkout', '-b', 'legacy-add'], repoDir)
      mkdirSync(oldDir, { recursive: true })
      writeFileSync(join(oldDir, '20270101000000_example.sql'), 'select 2;\n')
      run('git', ['add', '.'], repoDir)
      run('git', ['commit', '-m', 'add legacy path migration'], repoDir)

      run('git', ['checkout', 'main'], repoDir)
      run('git', ['merge', '--no-ff', 'legacy-add', '-m', 'merge legacy-add'], repoDir)

      const result = spawnSync('bash', [scriptPath], {
        cwd: repoDir,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_BASE_REF: 'main', GITHUB_EVENT_NAME: 'pull_request' },
      })

      expect(result.status).toBe(1)
      expect(result.stdout).toContain('supabase/migrations/20270101000000_example.sql')
      expect(result.stdout).toContain('backend/migrations/')
    }
    finally {
      rmSync(repoDir, { recursive: true, force: true })
    }
  })

  it('fails when git ls-tree errors while checking legacy supabase/migrations in HEAD', () => {
    const repoDir = mkdtempSync(join(tmpdir(), 'capgo-migration-legacy-ls-fail-'))
    const fakeBinDir = join(repoDir, 'fake-bin')
    const newDir = join(repoDir, 'backend', 'migrations')
    const scriptPath = join(process.cwd(), 'scripts', 'check-supabase-migration-order.sh')
    const realGit = resolveGitPath()

    try {
      mkdirSync(newDir, { recursive: true })
      run('git', ['init', '-b', 'main'], repoDir)
      run('git', ['config', 'user.email', 'test@example.com'], repoDir)
      run('git', ['config', 'user.name', 'Capgo Test'], repoDir)
      run('git', ['config', 'commit.gpgsign', 'false'], repoDir)

      writeFileSync(join(newDir, '20260101000000_base.sql'), 'select 1;\n')
      run('git', ['add', '.'], repoDir)
      run('git', ['commit', '-m', 'base backend migration'], repoDir)

      run('git', ['checkout', '-b', 'feature'], repoDir)
      writeFileSync(join(newDir, '20260102000000_feature.sql'), 'select 2;\n')
      run('git', ['add', '.'], repoDir)
      run('git', ['commit', '-m', 'feature migration'], repoDir)

      run('git', ['checkout', 'main'], repoDir)
      run('git', ['merge', '--no-ff', 'feature', '-m', 'merge feature'], repoDir)

      mkdirSync(fakeBinDir)
      writeFileSync(join(fakeBinDir, 'git'), `#!/usr/bin/env bash
if [[ "$*" == "ls-tree -r --name-only HEAD -- supabase/migrations" ]]; then
  echo "fatal: simulated ls-tree failure" >&2
  exit 128
fi
exec "$REAL_GIT" "$@"
`)
      chmodSync(join(fakeBinDir, 'git'), 0o755)

      const result = spawnSync('bash', [scriptPath], {
        cwd: repoDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_BASE_REF: 'main',
          GITHUB_EVENT_NAME: 'pull_request',
          PATH: `${fakeBinDir}${delimiter}${process.env.PATH ?? ''}`,
          REAL_GIT: realGit,
        },
      })

      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('simulated ls-tree failure')
      expect(result.stdout).not.toContain('Supabase migration filenames are unique')
    }
    finally {
      rmSync(repoDir, { recursive: true, force: true })
    }
  })
})
