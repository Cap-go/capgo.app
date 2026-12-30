import type { UploadReporter } from '../../src/bundle/reporter'
import type { OptionsUpload } from '../../src/bundle/upload_interface'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'bun:test'
import { checkIndexPosition, searchInDirectory } from '../../src/bundle/check'
import { runWithUploadReporter } from '../../src/bundle/reporter'
import { checkNotifyAppReady } from '../../src/bundle/upload'

const tempDirs: string[] = []

function makeTempDir(prefix = 'capgo-bundle-check-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function silentReporter(): UploadReporter {
  return {
    info: () => {},
    warn: () => {},
    error: () => {},
    success: () => {},
    intro: () => {},
    outro: () => {},
    spinner: () => ({
      start: () => {},
      message: () => {},
      stop: () => {},
      error: () => {},
    }),
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('searchInDirectory & checkIndexPosition', () => {
  it('fast-paths local script src references in root index.html (quoted, single-quoted, unquoted, query/hash, encoded)', () => {
    for (const [html, relFile] of [
      ['<script type="module" crossorigin src="/assets/index-abc.js"></script>', 'assets/index-abc.js'],
      ['<script defer src=\'./js/app.js?v=42#top\'></script>', 'js/app.js'],
      ['<script src=main.js></script>', 'main.js'],
      ['<script data-src="/assets/ignored.js" src="/assets/my%20app.js"></script>', 'assets/my app.js'],
    ] as const) {
      const dir = makeTempDir()
      const filePath = join(dir, relFile)
      mkdirSync(join(filePath, '..'), { recursive: true })
      writeFileSync(join(dir, 'index.html'), `<!doctype html><html><head>${html}</head></html>`)
      writeFileSync(filePath, 'window.CapacitorUpdater.notifyAppReady();')
      expect(searchInDirectory(dir, 'notifyAppReady')).toBe(true)
      expect(checkIndexPosition(dir)).toBe(true)
    }
  })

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

  it('ignores non-JS files even when referenced in index.html or containing the needle', () => {
    const dir = makeTempDir()
    writeFileSync(join(dir, 'index.html'), '<script src="/notes.txt"></script><p>notifyAppReady</p>')
    writeFileSync(join(dir, 'notes.txt'), 'notifyAppReady')
    writeFileSync(join(dir, 'app.js.map'), 'notifyAppReady')
    writeFileSync(join(dir, 'data.json'), '{"call":"notifyAppReady"}')

    expect(searchInDirectory(dir, 'notifyAppReady')).toBe(false)
  })

  it('falls back to recursive walk when index.html is missing or entry script does not contain the needle', () => {
    const dir = makeTempDir()
    mkdirSync(join(dir, 'assets', 'chunks'), { recursive: true })
    writeFileSync(join(dir, 'index.html'), '<script src="/assets/entry.js"></script>')
    writeFileSync(join(dir, 'assets', 'entry.js'), 'import("./chunks/lazy.js")')
    writeFileSync(join(dir, 'assets', 'chunks', 'lazy.js'), 'CapacitorUpdater.notifyAppReady()')

    expect(searchInDirectory(dir, 'notifyAppReady')).toBe(true)

    const noIndexDir = makeTempDir()
    mkdirSync(join(noIndexDir, 'deep'), { recursive: true })
    writeFileSync(join(noIndexDir, 'deep', 'bundle.js'), 'notifyAppReady()')
    expect(checkIndexPosition(noIndexDir)).toBe(false)
    expect(searchInDirectory(noIndexDir, 'notifyAppReady')).toBe(true)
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

  it('rejects mixed-case Index.html on case-insensitive volumes while still falling back during script search', async () => {
    for (const wrongCaseName of ['Index.html', 'INDEX.HTML']) {
      const dir = makeTempDir('capgo-case-index-')
      writeFileSync(join(dir, wrongCaseName), '<script src="/main.js"></script>')
      writeFileSync(join(dir, 'main.js'), 'window.CapacitorUpdater.notifyAppReady();')

      expect(checkIndexPosition(dir)).toBe(false)
      expect(searchInDirectory(dir, 'notifyAppReady')).toBe(true)
      await expect(runWithUploadReporter(silentReporter(), () => checkNotifyAppReady(
        {} as OptionsUpload,
        dir,
        false,
      ))).rejects.toThrow(`index.html is missing in the root folder of ${dir}`)
    }
  })

  it('maintains parity across a 5,000-file bundle for fast-path hit, fallback hit, and miss', () => {
    const dir = makeTempDir('capgo-5k-bundle-')
    const assetsDir = join(dir, 'assets')
    const chunksDir = join(dir, 'assets', 'chunks')
    mkdirSync(chunksDir, { recursive: true })

    // Create 4,950 non-JS assets and 49 JS chunks without the needle.
    for (let i = 0; i < 4_950; i++) {
      writeFileSync(join(assetsDir, `img-${i}.png`), 'PNG')
    }
    for (let i = 0; i < 49; i++) {
      writeFileSync(join(chunksDir, `chunk-${i}.js`), `export const chunk${i} = ${i};`)
    }
    const entryPath = join(assetsDir, 'index-main.js')
    writeFileSync(entryPath, 'console.log("boot");')
    writeFileSync(join(dir, 'index.html'), '<script type="module" src="/assets/index-main.js"></script>')

    // Miss across all 5,000 files
    expect(searchInDirectory(dir, 'notifyAppReady')).toBe(false)
    expect(checkIndexPosition(dir)).toBe(true)

    // Fallback hit in last nested chunk
    writeFileSync(join(chunksDir, 'chunk-48.js'), 'export const init = () => CapacitorUpdater.notifyAppReady();')
    expect(searchInDirectory(dir, 'notifyAppReady')).toBe(true)

    // Fast-path hit directly in index.html entry script
    writeFileSync(join(chunksDir, 'chunk-48.js'), 'export const chunk48 = 48;')
    writeFileSync(entryPath, 'CapacitorUpdater.notifyAppReady();')
    expect(searchInDirectory(dir, 'notifyAppReady')).toBe(true)
  })
})

describe('checkNotifyAppReady', () => {
  it('scans the bundle directory once (not twice) when notifyAppReady is already present', async () => {
    let searchCalls = 0
    let recoveryCalls = 0
    let indexCalls = 0

    await runWithUploadReporter(silentReporter(), () => checkNotifyAppReady(
      {} as OptionsUpload,
      '/fake/dist',
      false,
      {
        searchInDirectory: () => {
          searchCalls++
          return true
        },
        ensureNotifyAppReadyInBuildFolder: async () => {
          recoveryCalls++
          return 'recovered'
        },
        checkIndexPosition: () => {
          indexCalls++
          return true
        },
      },
    ))

    expect(searchCalls).toBe(1)
    expect(recoveryCalls).toBe(0)
    expect(indexCalls).toBe(1)
  })

  it('runs recovery and rescans once when the initial scan misses', async () => {
    let searchCalls = 0
    let recoveryCalls = 0

    await runWithUploadReporter(silentReporter(), () => checkNotifyAppReady(
      {} as OptionsUpload,
      '/fake/dist',
      true,
      {
        searchInDirectory: () => {
          searchCalls++
          return searchCalls >= 2
        },
        ensureNotifyAppReadyInBuildFolder: async () => {
          recoveryCalls++
          return 'recovered'
        },
        checkIndexPosition: () => true,
      },
    ))

    expect(searchCalls).toBe(2)
    expect(recoveryCalls).toBe(1)
  })

  it('skips the second scan when recovery returns skipped and throws when still missing after recovery', async () => {
    let searchCalls = 0
    await runWithUploadReporter(silentReporter(), () => checkNotifyAppReady(
      {} as OptionsUpload,
      '/fake/dist',
      true,
      {
        searchInDirectory: () => {
          searchCalls++
          return false
        },
        ensureNotifyAppReadyInBuildFolder: async () => 'skipped',
        checkIndexPosition: () => false,
      },
    ))
    expect(searchCalls).toBe(1)

    searchCalls = 0
    await expect(runWithUploadReporter(silentReporter(), () => checkNotifyAppReady(
      {} as OptionsUpload,
      '/fake/dist',
      false,
      {
        searchInDirectory: () => {
          searchCalls++
          return false
        },
        ensureNotifyAppReadyInBuildFolder: async () => 'recovered',
        checkIndexPosition: () => true,
      },
    ))).rejects.toThrow('notifyAppReady() is missing')
    expect(searchCalls).toBe(2)
  })
})
