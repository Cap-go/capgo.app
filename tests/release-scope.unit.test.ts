import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import {
  capReleaseAs,
  matchesComponent,
  parseBatchedGitLog,
  resolvePendingReleaseScope,
  resolveReleaseScope,
} from '../scripts/release-scope.ts'

const GIT_LOG_PREFIX = [
  'log',
  '--reverse',
  '--root',
  '--cc',
  '--no-renames',
  '--name-only',
  '-z',
  '--format=tformat:/COMMIT//%x00%H%x00%s%x00%b',
].join(' ')

function formatBatchedCommits(
  commits: Array<{ sha: string, subject: string, body?: string, files?: string[], isMerge?: boolean }>,
): string {
  return commits.map((commit) => {
    const header = `/COMMIT//\0${commit.sha}\0${commit.subject}\0${commit.body ?? ''}\0`
    const files = commit.files ?? []
    if (files.length === 0) {
      return commit.isMerge ? `${header}\0` : header
    }
    if (commit.isMerge) {
      return `${header}\0${files.join('\0')}\0`
    }
    return `${header}\n${files.join('\0')}\0`
  }).join('')
}

function gitStub(responses: Record<string, string>, calls: string[][] = []) {
  return (args: string[]) => {
    calls.push(args)
    const key = args.join(' ')
    if (key in responses)
      return responses[key]
    throw new Error(`Unexpected git call: ${key}`)
  }
}

describe('release scope matching', () => {
  it.concurrent.each(['cli/src/ai/sse.ts', 'cli/src/mcp/skill-catalog.ts', 'cli/src/mcp/skills.generated.json'])('releases Capgo and CLI for %s', (file) => {
    expect(matchesComponent('capgo', [file])).toBe(true)
    expect(matchesComponent('cli', [file])).toBe(true)
    expect(matchesComponent('notifications', [file])).toBe(false)
  })

  it.concurrent.each([
    ['release infrastructure', [
      '.github/workflows/tests.yml',
      '.github/workflows/bump_version.yml',
      '.github/workflows/publish_cli.yml',
      '.github/workflows/publish_notifications.yml',
      '.github/scripts/start-background-service.sh',
      'scripts/setup-bun.sh',
      'scripts/setup-bun.ps1',
      'scripts/sync-notifications-package-version.ts',
      'tests/release-scope.test.ts',
    ], null],
    ['root package and test inputs', ['package.json', 'bun.lock', 'tsconfig.json', 'vitest.config.ts'], 'capgo'],
    ['unit vitest config', ['vitest.config.unit.ts'], 'capgo'],
    ['capgo deploy workflow', ['.github/workflows/build_and_deploy.yml', 'scripts/deploy-scope.ts', 'scripts/deploy-state.ts', 'scripts/deployment-state.ts', 'scripts/resolve-deploy-tag.ts', 'scripts/release-scope.ts', 'scripts/push-release-migrations.sh'], 'capgo'],
    ['inventory queue provisioning', ['scripts/ensure-r2-inventory-queues.ts'], 'capgo'],
    ['console runtime code', ['src/pages/index.vue'], 'capgo'],
    ['CLI runtime code', ['cli/src/index.ts'], 'cli'],
    ['CLI analysis client', ['cli/src/ai/analyze.ts'], 'cli'],
    ['notifications package', ['packages/capacitor-notifications/src/index.ts'], 'notifications'],
    ['unrelated docs', ['README.md'], null],
  ] as const)('scopes %s changes to %s only', (_name, files, component) => {
    for (const candidate of ['capgo', 'cli', 'notifications'] as const)
      expect(matchesComponent(candidate, [...files]), candidate).toBe(candidate === component)
  })

  it.concurrent.each([
    'scripts/push-release-migrations.sh',
    'scripts/ops/top_queries_concurrent_indexes.sql',
    'scripts/release-scope.ts',
  ] as const)('scopes %s to capgo only', (file) => {
    expect(matchesComponent('capgo', [file])).toBe(true)
    expect(matchesComponent('cli', [file])).toBe(false)
    expect(matchesComponent('notifications', [file])).toBe(false)
  })

  it.concurrent('releases capgo but not cli or notifications for release-scope tooling-only commits', () => {
    const files = [
      '.github/workflows/publish_cli.yml',
      '.github/workflows/publish_notifications.yml',
      'scripts/release-scope.ts',
      'tests/release-scope.test.ts',
    ]

    const run = gitStub({
      [`${GIT_LOG_PREFIX} release-parent..release-fix`]: formatBatchedCommits([
        {
          sha: 'release-fix',
          subject: 'fix(release): scope release tooling to capgo',
          body: '',
          files,
        },
      ]),
    })

    expect(resolveReleaseScope('capgo', 'release-parent', 'release-fix', run)).toEqual({
      shouldRelease: true,
      releaseAs: 'patch',
    })
    for (const component of ['cli', 'notifications'] as const) {
      expect(resolveReleaseScope(component, 'release-parent', 'release-fix', run)).toEqual({
        shouldRelease: false,
        releaseAs: 'patch',
      })
    }
  })

  it.concurrent.each([
    'README.md', 'CHANGELOG.md', '.gitignore', 'docs/setup.md', 'Package.resolved',
    'android/src/test/java/ExampleTest.java', 'ios/Tests/PluginTests.swift', 'src/README.md',
  ])('skips notifications releases for %s', (path) => {
    expect(matchesComponent('notifications', [`packages/capacitor-notifications/${path}`])).toBe(false)
  })

  it.concurrent.each([
    'package.json', 'tsconfig.json', 'src/definitions.ts', 'Package.swift',
    'CapgoCapacitorNotifications.podspec', 'ios/Sources/Plugin/Plugin.swift',
    'android/src/main/AndroidManifest.xml', 'android/src/main/res/values/strings.xml',
    'android/src/main/java/Plugin.java', 'android/build.gradle', 'android/gradle.properties',
    'android/consumer-rules.pro',
  ])('releases notifications for %s even alongside docs', (path) => {
    expect(matchesComponent('notifications', [
      'packages/capacitor-notifications/README.md',
      `packages/capacitor-notifications/${path}`,
    ])).toBe(true)
  })

  it.concurrent('releases when a rename removes a shipped notifications source', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'notifications-rename-'))
    const git = (args: string[]) => execFileSync('git', [
      '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
      '-c', 'diff.renames=true', ...args,
    ], { cwd, encoding: 'utf8' }).trim()
    const pkg = 'packages/capacitor-notifications'
    try {
      git(['init', '-q'])
      mkdirSync(join(cwd, pkg, 'src'), { recursive: true })
      writeFileSync(join(cwd, pkg, 'src/index.ts'), 'export const value = 1')
      git(['add', '-A'])
      git(['commit', '-qm', 'initial'])
      git(['mv', `${pkg}/src/index.ts`, `${pkg}/example.ts`])
      git(['commit', '-qm', 'fix: remove shipped source'])
      expect(resolveReleaseScope('notifications', 'HEAD^', 'HEAD', git)).toEqual({
        shouldRelease: true,
        releaseAs: 'patch',
      })
    }
    finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it.concurrent('keeps a pending notifications patch at patch when a CLI feature edits the plugin README', () => {
    const run = gitStub({
      'describe --tags --match notifications-[0-9]* --exclude notifications-*-alpha.* --abbrev=0 head': 'notifications-9.1.0',
      [`${GIT_LOG_PREFIX} notifications-9.1.0..head`]: formatBatchedCommits([
        {
          sha: 'fix',
          subject: 'fix: handle notifications',
          files: ['packages/capacitor-notifications/src/index.ts'],
        },
        {
          sha: 'head',
          subject: 'feat(cli): support another Capacitor version',
          files: ['cli/src/index.ts', 'packages/capacitor-notifications/README.md'],
        },
      ]),
    })
    expect(resolvePendingReleaseScope('notifications', 'head', run)).toEqual({
      base: 'notifications-9.1.0',
      shouldRelease: true,
      releaseAs: 'patch',
    })
  })

  it.concurrent('keeps the notifications plugin major aligned with Capacitor', () => {
    const packageJson = JSON.parse(
      readFileSync('packages/capacitor-notifications/package.json', 'utf8'),
    ) as { version: string, devDependencies: Record<string, string> }
    const capacitorMajor = packageJson.devDependencies['@capacitor/ios'].replace(/^\D*/, '').split('.')[0]

    expect(packageJson.version.split('.')[0]).toBe(capacitorMajor)
    expect(capReleaseAs('notifications', 'major')).toBe('minor')
    expect(capReleaseAs('notifications', 'patch')).toBe('patch')
    expect(capReleaseAs('cli', 'major')).toBe('major')
  })

  it.concurrent('publishes notifications as a public npm package', () => {
    const packageJson = JSON.parse(
      readFileSync('packages/capacitor-notifications/package.json', 'utf8'),
    ) as { publishConfig?: { access?: string } }
    const workflow = readFileSync('.github/workflows/publish_notifications.yml', 'utf8')

    expect(packageJson.publishConfig?.access).toBe('public')
    expect(workflow).toContain('--access public')
    expect(workflow).not.toContain('--access restricted')
  })

  it.concurrent('stages notifications releases for automated 2FA approval', () => {
    const workflow = readFileSync('.github/workflows/publish_notifications.yml', 'utf8')

    expect(() => parse(workflow)).not.toThrow()
    expect(workflow).toContain('npm install -g npm@^11.15.0')
    expect(workflow).toContain('npm stage publish --tag latest --provenance --access public --ignore-scripts')
    expect(workflow).not.toContain('--tag next')
    expect(workflow).toContain('NODE_AUTH_TOKEN: $' + '{{ secrets.NPM_TOKEN }}')
    expect(workflow).toContain('GH_TOKEN: $' + '{{ secrets.NPM_STAGE_DISPATCH_TOKEN }}')
    expect(workflow).toContain('repos/Cap-go/automations/dispatches')
    expect(workflow).toContain('-f event_type=npm-stage-approve')
    expect(workflow).toContain('working-directory: packages/capacitor-notifications')
    expect(workflow).not.toContain('bun publish')
    expect(workflow).not.toContain('NPM_CONFIG_TOKEN')
  })

  it.concurrent('ignores an auto-sync commit when calculating pending release scope', () => {
    const run = gitStub({
      'describe --tags --match capgo-[0-9]* --exclude capgo-*-alpha.* --abbrev=0 auto-sync-head': 'capgo-12.0.0',
      [`${GIT_LOG_PREFIX} capgo-12.0.0..auto-sync-head`]: formatBatchedCommits([
        {
          sha: 'auto-sync-head',
          subject: 'chore(auto-sync): update supabase schema and generated types',
          files: ['backend/schemas/prod.sql', 'src/types/database.types.ts'],
        },
      ]),
    })

    expect(resolvePendingReleaseScope('capgo', 'auto-sync-head', run)).toEqual({
      base: 'capgo-12.0.0',
      shouldRelease: false,
      releaseAs: 'patch',
    })
  })

  it.concurrent('lets an auto-sync run release earlier pending source changes', () => {
    const run = gitStub({
      'describe --tags --match capgo-[0-9]* --exclude capgo-*-alpha.* --abbrev=0 auto-sync-head': 'capgo-12.0.0',
      [`${GIT_LOG_PREFIX} capgo-12.0.0..auto-sync-head`]: formatBatchedCommits([
        {
          sha: 'feature-head',
          subject: 'feat: pending console change',
          files: ['src/pages/index.vue'],
        },
        {
          sha: 'auto-sync-head',
          subject: 'chore(auto-sync): update supabase schema and generated types',
          files: ['backend/schemas/prod.sql', 'src/types/database.types.ts'],
        },
      ]),
    })

    expect(resolvePendingReleaseScope('capgo', 'auto-sync-head', run)).toEqual({
      base: 'capgo-12.0.0',
      shouldRelease: true,
      releaseAs: 'minor',
    })
  })

  it.concurrent('keeps earlier failed component changes pending after a later merge', () => {
    const run = gitStub({
      'describe --tags --match capgo-[0-9]* --exclude capgo-*-alpha.* --abbrev=0 head-cli-only': 'capgo-12.0.0',
      [`${GIT_LOG_PREFIX} capgo-12.0.0..head-cli-only`]: formatBatchedCommits([
        {
          sha: 'capgo-change',
          subject: 'feat: pending console change',
          files: ['src/pages/index.vue'],
        },
        {
          sha: 'cli-change',
          subject: 'fix(cli): update cli',
          files: ['cli/src/index.ts'],
        },
      ]),
    })

    expect(resolvePendingReleaseScope('capgo', 'head-cli-only', run)).toEqual({
      base: 'capgo-12.0.0',
      shouldRelease: true,
      releaseAs: 'minor',
    })
  })

  it.concurrent('uses the latest stable component tag as the production baseline', () => {
    const calls: string[][] = []
    const run = gitStub({
      'describe --tags --match cli-[0-9]* --exclude cli-*-alpha.* --abbrev=0 head': 'cli-8.50.2',
      [`${GIT_LOG_PREFIX} cli-8.50.2..head`]: '',
    }, calls)

    expect(resolvePendingReleaseScope('cli', 'head', run)).toEqual({
      base: 'cli-8.50.2',
      shouldRelease: false,
      releaseAs: 'patch',
    })
    expect(calls).toContainEqual([
      'describe',
      '--tags',
      '--match',
      'cli-[0-9]*',
      '--exclude',
      'cli-*-alpha.*',
      '--abbrev=0',
      'head',
    ])
  })

  it.concurrent('rethrows unexpected git describe failures', () => {
    const run = () => {
      throw new Error('fatal: unable to access network')
    }

    expect(() => resolvePendingReleaseScope('capgo', 'head', run)).toThrow(
      'fatal: unable to access network',
    )
  })

  it.concurrent('treats divergent history without a reachable tag as untagged', () => {
    const run = (args: string[]) => {
      const key = args.join(' ')
      if (key === 'describe --tags --match capgo-[0-9]* --exclude capgo-*-alpha.* --abbrev=0 divergent-head') {
        throw new Error('fatal: No tags can describe \'divergent-head\'.')
      }

      const responses: Record<string, string> = {
        [`${GIT_LOG_PREFIX} divergent-head`]: formatBatchedCommits([
          { sha: 'root', subject: 'chore: initial', files: ['README.md'] },
          { sha: 'divergent-head', subject: 'fix: divergent release', files: ['src/main.ts'] },
        ]),
      }

      if (key in responses)
        return responses[key]

      throw new Error(`Unexpected git call: ${key}`)
    }

    expect(resolvePendingReleaseScope('capgo', 'divergent-head', run)).toEqual({
      base: null,
      shouldRelease: true,
      releaseAs: 'patch',
    })
  })

  it.concurrent('evaluates the full reachable history when no component tag exists', () => {
    const run = (args: string[]) => {
      const key = args.join(' ')
      if (key === 'describe --tags --match capgo-[0-9]* --exclude capgo-*-alpha.* --abbrev=0 first-head') {
        throw new Error('fatal: No names found, cannot describe anything.')
      }

      const responses: Record<string, string> = {
        [`${GIT_LOG_PREFIX} first-head`]: formatBatchedCommits([
          { sha: 'root', subject: 'chore: initial', files: ['README.md'] },
          { sha: 'first-head', subject: 'fix: first release', files: ['src/main.ts'] },
        ]),
      }

      if (key in responses) {
        return responses[key]
      }

      throw new Error(`Unexpected git call: ${key}`)
    }

    expect(resolvePendingReleaseScope('capgo', 'first-head', run)).toEqual({
      base: null,
      shouldRelease: true,
      releaseAs: 'patch',
    })
  })

  it.concurrent('batches real git history with root commits, merges, spaces, empty commits, and special markers', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'release-scope-parity-'))
    const calls: string[][] = []
    const git = (args: string[]) => {
      calls.push(args)
      return execFileSync('git', [
        '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
        '-c', 'diff.renames=true', '-c', 'core.quotepath=false', ...args,
      ], { cwd, encoding: 'utf8' }).trim()
    }

    try {
      git(['init', '-q', '-b', 'main'])

      // 1. Root commit touching capgo
      mkdirSync(join(cwd, 'src'), { recursive: true })
      writeFileSync(join(cwd, 'src/root.ts'), 'export const root = 1\n')
      git(['add', '-A'])
      git(['commit', '-qm', 'fix: initial root\n\n/COMMIT//\nnon-breaking body'])
      const rootSha = git(['rev-parse', 'HEAD'])

      // 2. Empty commit with marker literal as subject
      git(['commit', '--allow-empty', '-qm', '/COMMIT//'])
      const emptySha = git(['rev-parse', 'HEAD'])

      // 3. Path with spaces and unicode under cli/src
      mkdirSync(join(cwd, 'cli/src/dir with spaces'), { recursive: true })
      writeFileSync(join(cwd, 'cli/src/dir with spaces/file café.ts'), 'export const cli = 1\n')
      git(['add', '-A'])
      git(['commit', '-qm', 'feat(cli): handle spaces and unicode'])
      const spacesSha = git(['rev-parse', 'HEAD'])

      // 4. Clean merge commit (no conflict edits) whose message says feat!
      git(['checkout', '-qb', 'docs-branch', spacesSha])
      writeFileSync(join(cwd, 'README.md'), 'docs update\n')
      git(['add', '-A'])
      git(['commit', '-qm', 'docs: update readme'])
      git(['checkout', '-q', 'main'])
      git(['merge', '--no-ff', 'docs-branch', '-m', 'feat!: clean merge with no conflict'])
      const cleanMergeSha = git(['rev-parse', 'HEAD'])

      // 5. Conflict-resolution merge commit editing a shipped notifications file
      mkdirSync(join(cwd, 'packages/capacitor-notifications/src'), { recursive: true })
      writeFileSync(join(cwd, 'packages/capacitor-notifications/src/index.ts'), 'export const v = 1\n')
      git(['add', '-A'])
      git(['commit', '-qm', 'fix(notifications): base plugin file'])
      const preConflictSha = git(['rev-parse', 'HEAD'])

      git(['checkout', '-qb', 'conflict-branch', preConflictSha])
      writeFileSync(join(cwd, 'packages/capacitor-notifications/src/index.ts'), 'export const v = 2\n')
      git(['add', '-A'])
      git(['commit', '-qm', 'fix(notifications): side edit'])
      git(['checkout', '-q', 'main'])
      writeFileSync(join(cwd, 'packages/capacitor-notifications/src/index.ts'), 'export const v = 3\n')
      git(['add', '-A'])
      git(['commit', '-qm', 'fix(notifications): main edit'])
      try {
        git(['merge', '--no-ff', 'conflict-branch', '-m', 'merge conflict'])
      }
      catch {
        // Expected merge conflict; resolve manually below.
      }
      writeFileSync(join(cwd, 'packages/capacitor-notifications/src/index.ts'), 'export const v = 4\n')
      git(['add', 'packages/capacitor-notifications/src/index.ts'])
      git(['commit', '-m', 'feat!: resolve notifications conflict'])
      const conflictMergeSha = git(['rev-parse', 'HEAD'])

      // Verify single-invocation batching for multi-commit range
      calls.length = 0
      expect(resolveReleaseScope('cli', rootSha, conflictMergeSha, git)).toEqual({
        shouldRelease: true,
        releaseAs: 'minor',
      })
      expect(calls).toHaveLength(1)

      // Root commit via zero before
      expect(resolveReleaseScope('capgo', '', rootSha, git)).toEqual({
        shouldRelease: true,
        releaseAs: 'patch',
      })
      expect(resolveReleaseScope('cli', '0000000000000000000000000000000000000000', rootSha, git)).toEqual({
        shouldRelease: false,
        releaseAs: 'patch',
      })

      // Empty commit only -> no release
      expect(resolveReleaseScope('capgo', rootSha, emptySha, git)).toEqual({
        shouldRelease: false,
        releaseAs: 'patch',
      })

      // Clean merge commit on docs -> does not trigger capgo/cli/notifications even though merge subject says feat!
      for (const component of ['capgo', 'cli', 'notifications'] as const) {
        expect(resolveReleaseScope(component, spacesSha, cleanMergeSha, git), component).toEqual({
          shouldRelease: false,
          releaseAs: 'patch',
        })
      }

      // Conflict merge commit editing notifications/src/index.ts -> triggers notifications (capped major -> minor)
      expect(resolveReleaseScope('notifications', preConflictSha, conflictMergeSha, git)).toEqual({
        shouldRelease: true,
        releaseAs: 'minor',
      })
      expect(resolveReleaseScope('capgo', preConflictSha, conflictMergeSha, git)).toEqual({
        shouldRelease: false,
        releaseAs: 'patch',
      })

      // Untagged pending release scope over entire history including root commit
      expect(resolvePendingReleaseScope('capgo', conflictMergeSha, git)).toEqual({
        base: null,
        shouldRelease: true,
        releaseAs: 'patch',
      })
      expect(resolvePendingReleaseScope('cli', conflictMergeSha, git)).toEqual({
        base: null,
        shouldRelease: true,
        releaseAs: 'minor',
      })

      // Verify parseBatchedGitLog directly against empty string
      expect(parseBatchedGitLog('')).toEqual([])
    }
    finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })

  it.concurrent('trims indented subjects and bodies before classification while keeping filename tokens untouched', () => {
    const raw = formatBatchedCommits([
      {
        sha: 'indented-breaking',
        subject: '  feat!: indented  ',
        body: '\n  some details\n  BREAKING CHANGE: removed legacy API  \n',
        files: ['src/  leading-space.ts', 'src/trailing-space.ts '],
      },
      {
        sha: 'indented-autosync',
        subject: '   chore(auto-sync): update supabase schema and generated types  ',
        body: '  \n',
        files: ['backend/schemas/prod.sql'],
      },
    ])

    const parsed = parseBatchedGitLog(raw)
    expect(parsed).toEqual([
      {
        sha: 'indented-breaking',
        subject: 'feat!: indented',
        body: 'some details\n  BREAKING CHANGE: removed legacy API',
        files: ['src/  leading-space.ts', 'src/trailing-space.ts '],
      },
      {
        sha: 'indented-autosync',
        subject: 'chore(auto-sync): update supabase schema and generated types',
        body: '',
        files: ['backend/schemas/prod.sql'],
      },
    ])

    const runBreaking = gitStub({
      [`${GIT_LOG_PREFIX} base..head`]: formatBatchedCommits([
        { sha: 'head', subject: '  feat!: indented', files: ['src/main.ts'] },
      ]),
    })
    expect(resolveReleaseScope('capgo', 'base', 'head', runBreaking)).toEqual({
      shouldRelease: true,
      releaseAs: 'major',
    })

    const runFeat = gitStub({
      [`${GIT_LOG_PREFIX} base..head`]: formatBatchedCommits([
        { sha: 'head', subject: '\t  feat(console): indented feature  ', files: ['src/main.ts'] },
      ]),
    })
    expect(resolveReleaseScope('capgo', 'base', 'head', runFeat)).toEqual({
      shouldRelease: true,
      releaseAs: 'minor',
    })

    const runFix = gitStub({
      [`${GIT_LOG_PREFIX} base..head`]: formatBatchedCommits([
        { sha: 'head', subject: '  fix: indented bugfix', files: ['src/main.ts'] },
      ]),
    })
    expect(resolveReleaseScope('capgo', 'base', 'head', runFix)).toEqual({
      shouldRelease: true,
      releaseAs: 'patch',
    })

    const runAutoSync = gitStub({
      [`${GIT_LOG_PREFIX} base..head`]: formatBatchedCommits([
        {
          sha: 'head',
          subject: '  chore(auto-sync): update supabase schema and generated types',
          files: ['backend/schemas/prod.sql', 'src/types/database.types.ts'],
        },
      ]),
    })
    expect(resolveReleaseScope('capgo', 'base', 'head', runAutoSync)).toEqual({
      shouldRelease: false,
      releaseAs: 'patch',
    })
  })

  it.concurrent('classifies real git commits with indented subjects created with verbatim cleanup', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'release-scope-indented-'))
    const git = (args: string[]) => execFileSync('git', [
      '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false',
      '-c', 'core.quotepath=false', ...args,
    ], { cwd, encoding: 'utf8' }).trim()

    try {
      git(['init', '-q', '-b', 'main'])
      mkdirSync(join(cwd, 'src'), { recursive: true })
      writeFileSync(join(cwd, 'src/index.ts'), 'export const v = 0\n')
      git(['add', '-A'])
      git(['commit', '-qm', 'chore: base'])
      const baseSha = git(['rev-parse', 'HEAD'])

      // Indented auto-sync commit should be ignored
      writeFileSync(join(cwd, 'src/index.ts'), 'export const v = 1\n')
      git(['add', '-A'])
      git(['commit', '--cleanup=verbatim', '-qm', '  chore(auto-sync): sync types'])
      const autoSyncSha = git(['rev-parse', 'HEAD'])
      expect(resolveReleaseScope('capgo', baseSha, autoSyncSha, git)).toEqual({
        shouldRelease: false,
        releaseAs: 'patch',
      })

      // Indented fix -> patch
      writeFileSync(join(cwd, 'src/index.ts'), 'export const v = 2\n')
      git(['add', '-A'])
      git(['commit', '--cleanup=verbatim', '-qm', '  fix: indented fix'])
      const fixSha = git(['rev-parse', 'HEAD'])
      expect(resolveReleaseScope('capgo', autoSyncSha, fixSha, git)).toEqual({
        shouldRelease: true,
        releaseAs: 'patch',
      })

      // Indented feat -> minor
      writeFileSync(join(cwd, 'src/index.ts'), 'export const v = 3\n')
      git(['add', '-A'])
      git(['commit', '--cleanup=verbatim', '-qm', '  feat: indented feat'])
      const featSha = git(['rev-parse', 'HEAD'])
      expect(resolveReleaseScope('capgo', fixSha, featSha, git)).toEqual({
        shouldRelease: true,
        releaseAs: 'minor',
      })

      // Indented breaking -> major
      writeFileSync(join(cwd, 'src/index.ts'), 'export const v = 4\n')
      git(['add', '-A'])
      git(['commit', '--cleanup=verbatim', '-qm', '  feat!: indented'])
      const breakingSha = git(['rev-parse', 'HEAD'])
      expect(resolveReleaseScope('capgo', featSha, breakingSha, git)).toEqual({
        shouldRelease: true,
        releaseAs: 'major',
      })
    }
    finally {
      rmSync(cwd, { recursive: true, force: true })
    }
  })
})
