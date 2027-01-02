import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { checkIndexPosition, searchInDirectory } from '../../src/bundle/check'

const tempDirs: string[] = []

function makeTempDir(prefix = 'capgo-bundle-check-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('searchInDirectory & checkIndexPosition', () => {
  it('blocks path traversal and external URLs in index.html script tags', () => {
    const parent = makeTempDir('capgo-traversal-parent-')
    const webDir = join(parent, 'dist')
    mkdirSync(join(webDir, 'assets'), { recursive: true })
    writeFileSync(join(parent, 'outside.js'), 'CapacitorUpdater.notifyAppReady()')
    writeFileSync(
      join(webDir, 'index.html'),
      [
        '<script src="../outside.js"></script>',
        '<script src="/../outside.js"></script>',
        '<script src="/%2e%2e/outside.js"></script>',
        '<script src="/assets/../../outside.js"></script>',
        '<script src="https://cdn.example.com/app.js"></script>',
        '<script src="//cdn.example.com/app.js"></script>',
        '<script src="file:///etc/passwd.js"></script>',
        '<script src="/assets/missing.js"></script>',
      ].join('\n'),
    )
    writeFileSync(join(webDir, 'assets', 'clean.js'), 'console.log("no updater call")')

    expect(searchInDirectory(webDir, 'notifyAppReady')).toBe(false)
  })

  it('handles valid symlinks, broken symlinks, and cyclic directory symlinks without crashing or looping', () => {
    const dir = makeTempDir()
    const external = makeTempDir('capgo-symlink-target-')
    mkdirSync(join(dir, 'sub'), { recursive: true })
    writeFileSync(join(external, 'linked.js'), 'CapacitorUpdater.notifyAppReady()')

    // Broken symlink + cyclic directory symlinks
    symlinkSync(join(dir, 'does-not-exist.js'), join(dir, 'broken.js'))
    symlinkSync(dir, join(dir, 'sub', 'loop-root'))
    symlinkSync(join(dir, 'sub'), join(dir, 'sub', 'loop-self'))

    expect(searchInDirectory(dir, 'notifyAppReady')).toBe(false)

    // Valid symlink to a JS file
    symlinkSync(join(external, 'linked.js'), join(dir, 'sub', 'linked.js'))
    expect(searchInDirectory(dir, 'notifyAppReady')).toBe(true)

    // Valid symlink to a directory containing a JS file
    const dir2 = makeTempDir()
    symlinkSync(dir2, join(dir2, 'cycle'))
    symlinkSync(external, join(dir2, 'linked-dir'))
    expect(searchInDirectory(dir2, 'notifyAppReady')).toBe(true)
  })
})
