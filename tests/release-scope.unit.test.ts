import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import {
  capReleaseAs,
  matchesComponent,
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
})
