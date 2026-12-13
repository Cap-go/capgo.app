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
  it.concurrent.each(['cli/src/mcp/skill-catalog.ts', 'cli/src/mcp/skills.generated.json'])('releases both skill consumers for %s', (file) => {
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
    ['read-replica schema sync scripts', ['scripts/sync-read-replica-schema.ts', 'scripts/check-read-replica-hyperdrive-schema.sh'], 'capgo'],
    ['capgo deploy workflow', ['.github/workflows/build_and_deploy.yml', 'scripts/deploy-scope.ts', 'scripts/deploy-state.ts', 'scripts/deployment-state.ts', 'scripts/resolve-deploy-tag.ts', 'scripts/release-scope.ts', 'scripts/push-release-migrations.sh'], 'capgo'],
    ['inventory queue provisioning', ['scripts/ensure-r2-inventory-queues.ts'], 'capgo'],
    ['console runtime code', ['src/pages/index.vue'], 'capgo'],
    ['CLI runtime code', ['cli/src/index.ts'], 'cli'],
    ['notifications package', ['packages/capacitor-notifications/src/index.ts'], 'notifications'],
    ['unrelated docs', ['README.md'], null],
  ] as const)('scopes %s changes to %s only', (_name, files, component) => {
    for (const candidate of ['capgo', 'cli', 'notifications'] as const)
      expect(matchesComponent(candidate, [...files]), candidate).toBe(candidate === component)
  })

  it.concurrent.each([
    'scripts/push-release-migrations.sh',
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
      'rev-list --reverse release-parent..release-fix': 'release-fix',
      'show --format= --name-only --no-renames release-fix': files.join('\n'),
      'log -1 --format=%s release-fix': 'fix(release): scope release tooling to capgo',
      'log -1 --format=%b release-fix': '',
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
      'rev-list --reverse notifications-9.1.0..head': 'fix\nhead',
      'show --format= --name-only --no-renames fix': 'packages/capacitor-notifications/src/index.ts',
      'log -1 --format=%s fix': 'fix: handle notifications',
      'log -1 --format=%b fix': '',
      'show --format= --name-only --no-renames head': 'cli/src/index.ts\npackages/capacitor-notifications/README.md',
      'log -1 --format=%s head': 'feat(cli): support another Capacitor version',
      'log -1 --format=%b head': '',
    })
    expect(resolvePendingReleaseScope('notifications', 'head', false, run)).toEqual({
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
    expect(workflow).toContain('npm stage publish --tag next --provenance --access public --ignore-scripts')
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
      'rev-list --reverse capgo-12.0.0..auto-sync-head': 'auto-sync-head',
      'show --format= --name-only --no-renames auto-sync-head': 'supabase/schemas/prod.sql\nsrc/types/database.types.ts',
      'log -1 --format=%s auto-sync-head': 'chore(auto-sync): update supabase schema and generated types',
      'log -1 --format=%b auto-sync-head': '',
    })

    expect(resolvePendingReleaseScope('capgo', 'auto-sync-head', false, run)).toEqual({
      base: 'capgo-12.0.0',
      shouldRelease: false,
      releaseAs: 'patch',
    })
  })

  it.concurrent('lets an auto-sync run release earlier pending source changes', () => {
    const run = gitStub({
      'describe --tags --match capgo-[0-9]* --exclude capgo-*-alpha.* --abbrev=0 auto-sync-head': 'capgo-12.0.0',
      'rev-list --reverse capgo-12.0.0..auto-sync-head': 'feature-head\nauto-sync-head',
      'show --format= --name-only --no-renames feature-head': 'src/pages/index.vue',
      'show --format= --name-only --no-renames auto-sync-head': 'supabase/schemas/prod.sql\nsrc/types/database.types.ts',
      'log -1 --format=%s feature-head': 'feat: pending console change',
      'log -1 --format=%b feature-head': '',
      'log -1 --format=%s auto-sync-head': 'chore(auto-sync): update supabase schema and generated types',
      'log -1 --format=%b auto-sync-head': '',
    })

    expect(resolvePendingReleaseScope('capgo', 'auto-sync-head', false, run)).toEqual({
      base: 'capgo-12.0.0',
      shouldRelease: true,
      releaseAs: 'minor',
    })
  })

  it.concurrent('keeps earlier failed component changes pending after a later merge', () => {
    const run = gitStub({
      'describe --tags --match capgo-[0-9]* --exclude capgo-*-alpha.* --abbrev=0 head-cli-only': 'capgo-12.0.0',
      'rev-list --reverse capgo-12.0.0..head-cli-only': 'capgo-change\ncli-change',
      'show --format= --name-only --no-renames capgo-change': 'src/pages/index.vue',
      'show --format= --name-only --no-renames cli-change': 'cli/src/index.ts',
      'log -1 --format=%s capgo-change': 'feat: pending console change',
      'log -1 --format=%b capgo-change': '',
    })

    expect(resolvePendingReleaseScope('capgo', 'head-cli-only', false, run)).toEqual({
      base: 'capgo-12.0.0',
      shouldRelease: true,
      releaseAs: 'minor',
    })
  })

  it.concurrent('uses the latest stable component tag as the production baseline', () => {
    const calls: string[][] = []
    const run = gitStub({
      'describe --tags --match cli-[0-9]* --exclude cli-*-alpha.* --abbrev=0 head': 'cli-8.50.2',
      'rev-list --reverse cli-8.50.2..head': '',
    }, calls)

    expect(resolvePendingReleaseScope('cli', 'head', false, run)).toEqual({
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

  it.concurrent('uses the latest alpha component tag as the development baseline', () => {
    const calls: string[][] = []
    const run = gitStub({
      'describe --tags --match notifications-*-alpha.* --abbrev=0 head': 'notifications-0.2.0-alpha.3',
      'rev-list --reverse notifications-0.2.0-alpha.3..head': '',
    }, calls)

    expect(resolvePendingReleaseScope('notifications', 'head', true, run)).toEqual({
      base: 'notifications-0.2.0-alpha.3',
      shouldRelease: false,
      releaseAs: 'patch',
    })
    expect(calls).toContainEqual([
      'describe',
      '--tags',
      '--match',
      'notifications-*-alpha.*',
      '--abbrev=0',
      'head',
    ])
  })

  it.concurrent('rethrows unexpected git describe failures', () => {
    const run = () => {
      throw new Error('fatal: unable to access network')
    }

    expect(() => resolvePendingReleaseScope('capgo', 'head', false, run)).toThrow(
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
        'rev-list --reverse divergent-head': 'root\ndivergent-head',
        'show --format= --name-only --no-renames root': 'README.md',
        'show --format= --name-only --no-renames divergent-head': 'src/main.ts',
        'log -1 --format=%s divergent-head': 'fix: divergent release',
        'log -1 --format=%b divergent-head': '',
      }

      if (key in responses)
        return responses[key]

      throw new Error(`Unexpected git call: ${key}`)
    }

    expect(resolvePendingReleaseScope('capgo', 'divergent-head', false, run)).toEqual({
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
        'rev-list --reverse first-head': 'root\nfirst-head',
        'show --format= --name-only --no-renames root': 'README.md',
        'show --format= --name-only --no-renames first-head': 'src/main.ts',
        'log -1 --format=%s first-head': 'fix: first release',
        'log -1 --format=%b first-head': '',
      }

      if (key in responses) {
        return responses[key]
      }

      throw new Error(`Unexpected git call: ${key}`)
    }

    expect(resolvePendingReleaseScope('capgo', 'first-head', false, run)).toEqual({
      base: null,
      shouldRelease: true,
      releaseAs: 'patch',
    })
  })
})
