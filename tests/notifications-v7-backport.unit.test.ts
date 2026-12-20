import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { backport, nextV7Version } from '../scripts/backport-notifications-v7.ts'

const PACKAGE = 'packages/capacitor-notifications'

interface Step { name?: string, if?: string, run?: string }

describe('notifications plugin backport to Capacitor 7', () => {
  it.concurrent('mirrors main and never goes back to a published version', () => {
    expect(nextV7Version('9.2.0', '7.1.0')).toBe('7.2.0')
    expect(nextV7Version('9.2.1', '7.2.0')).toBe('7.2.1')
    expect(nextV7Version('9.10.0', '7.9.3')).toBe('7.10.0')
    expect(nextV7Version('9.1.0', '7.1.0')).toBe('7.1.1')
    expect(nextV7Version('10.0.0', '7.8.2')).toBe('7.8.3')
  })

  it.concurrent('copies the sources and keeps the Capacitor 7 files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'notifications-v7-'))
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir })
    const read = (path: string) => readFileSync(join(dir, PACKAGE, path), 'utf8')
    try {
      for (const path of ['README.md', 'tsconfig.json', 'src', 'ios/Sources', 'android/src', 'android/consumer-rules.pro'])
        cpSync(join(PACKAGE, path), join(dir, PACKAGE, path), { recursive: true })
      const main = JSON.parse(readFileSync(join(PACKAGE, 'package.json'), 'utf8'))
      const ranges = { peerDependencies: { '@capacitor/core': '^7.0.0' }, devDependencies: { '@capacitor/ios': '^7.0.0' } }
      writeFileSync(join(dir, PACKAGE, 'package.json'), `${JSON.stringify({ ...main, ...ranges, version: '7.0.0' }, null, 2)}\n`)
      writeFileSync(join(dir, PACKAGE, 'src/version.ts'), `export const PLUGIN_VERSION = '7.0.0'\n`)
      writeFileSync(join(dir, PACKAGE, 'Package.swift'), 'capacitor 7')
      git('init', '-q')
      git('add', '-A')
      git('commit', '-qm', 'v7')

      expect(backport('.', dir)).toBeNull()
      expect(JSON.parse(read('package.json')).version).toBe('7.0.0')

      writeFileSync(join(dir, PACKAGE, 'README.md'), 'old docs')
      git('commit', '-qam', 'old docs')
      expect(backport('.', dir)).toBeNull()
      expect(JSON.parse(read('package.json')).version).toBe('7.0.0')
      expect(read('README.md')).toBe('old docs')

      writeFileSync(join(dir, PACKAGE, 'src/index.ts'), 'old')
      git('commit', '-qam', 'old source')
      const version = nextV7Version(main.version, '7.0.0')
      expect(backport('.', dir)).toBe(version)
      expect(JSON.parse(read('package.json'))).toMatchObject({ ...ranges, version, files: main.files })
      expect(read('src/version.ts')).toContain(version)
      expect(read('src/index.ts')).toBe(readFileSync(join(PACKAGE, 'src/index.ts'), 'utf8'))
      expect(read('README.md')).toBe(readFileSync(join(PACKAGE, 'README.md'), 'utf8'))
      expect(read('Package.swift')).toBe('capacitor 7')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.concurrent('publishes 7.x only under the lts-v7 tag', () => {
    const workflow = parse(readFileSync('.github/workflows/publish_notifications.yml', 'utf8'))
    const publish = (workflow.jobs.publish_notifications.steps as Step[]).filter(step => step.run?.includes('npm stage publish'))
    const is7 = `startsWith(github.ref, 'refs/tags/notifications-7.')`

    expect(publish).toHaveLength(2)
    const steps = workflow.jobs.publish_notifications.steps as Step[]
    expect(steps[0].if).toContain(is7)
    expect(steps[0].run).toContain(String.raw`^notifications-7\.[0-9]+\.[0-9]+$`)
    for (const step of publish)
      expect(step.if?.includes(`!${is7}`)).toBe(!step.run?.includes('--tag lts-v7'))
  })
})
