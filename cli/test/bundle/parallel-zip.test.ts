import { describe, expect, it } from 'bun:test'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import { buildZipBufferParallel, computeCrc32, zipFolderParallel } from '../../src/shared/parallel-zip'
import { zipFile } from '../../src/utils'

describe('async parallel zip compression', () => {
  it('computes standard IEEE 802.3 CRC32 values', () => {
    expect(computeCrc32(Buffer.alloc(0))).toBe(0x00000000)
    expect(computeCrc32(Buffer.from('123456789', 'ascii'))).toBe(0xCBF43926)
    expect(computeCrc32(Buffer.from('hello', 'ascii'))).toBe(0x3610A686)
  })

  it('produces AdmZip- and unzip-compatible archives with nested dirs, empty files, UTF-8 names, and binary payloads', async () => {
    const root = await mkdtemp(join(tmpdir(), 'capgo-parallel-zip-'))
    try {
      const srcDir = join(root, 'web')
      await mkdir(join(srcDir, 'assets', 'nested', 'empty-dir'), { recursive: true })
      await mkdir(join(srcDir, 'i18n', 'café'), { recursive: true })

      const files = new Map<string, Buffer>([
        ['index.html', Buffer.from('<!doctype html><html><body>Capgo</body></html>', 'utf-8')],
        ['empty.txt', Buffer.alloc(0)],
        ['assets/app.js', Buffer.from('console.log("capgo-parallel-zip");\n'.repeat(500), 'utf-8')],
        ['assets/nested/random.bin', randomBytes(24 * 1024)],
        ['i18n/café/résumé.json', Buffer.from('{"ok":true,"label":"héllo"}\n', 'utf-8')],
      ])

      for (const [relPath, content] of files) {
        await writeFile(join(srcDir, relPath), content)
      }

      const zipBuf = await zipFile(srcDir)
      const parsed = new AdmZip(zipBuf)
      const entries = parsed.getEntries()

      // Every entry path must be POSIX compliant (no backslashes).
      for (const entry of entries) {
        expect(entry.entryName).not.toContain('\\')
      }

      // Empty directory is preserved.
      const emptyDirEntry = parsed.getEntry('assets/nested/empty-dir/')
      expect(emptyDirEntry).not.toBeNull()
      expect(emptyDirEntry!.isDirectory).toBe(true)
      expect(emptyDirEntry!.header.method).toBe(0)

      // Every file unpacks bit-identically with valid CRC32 and expected method.
      for (const [relPath, expectedBytes] of files) {
        const entry = parsed.getEntry(relPath)
        expect(entry).not.toBeNull()
        expect(entry!.isDirectory).toBe(false)
        expect(entry!.getData()).toEqual(expectedBytes)
        expect(entry!.header.method).toBe(expectedBytes.length === 0 ? 0 : 8)
      }

      // Verify with system `unzip -t` when available.
      const unzipCheck = spawnSync('unzip', ['-v'], { encoding: 'utf-8' })
      if (unzipCheck.status === 0) {
        const zipPath = join(root, 'out.zip')
        await writeFile(zipPath, zipBuf)
        const testRes = spawnSync('unzip', ['-t', zipPath], { encoding: 'utf-8' })
        expect(testRes.status).toBe(0)
      }
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('stores only large, incompressible videos when zipping web folders', async () => {
    const root = await mkdtemp(join(tmpdir(), 'capgo-zip-video-'))
    try {
      const mp4 = randomBytes(4 * 1024 * 1024)
      mp4.write('ftypisom', 4)
      const webm = randomBytes(mp4.length)
      webm.writeUInt32BE(0x1A45DFA3)
      // Even modest, distributed savings are worth keeping on slow links.
      const lightlyCompressible = Buffer.from(mp4)
      for (let offset = 8192; offset < mp4.length; offset += 8192)
        lightlyCompressible.fill(0, offset, offset + 128)

      // Interrupt the padding so the halves of each 2 KiB block differ.
      const interrupted = Buffer.from(mp4)
      interrupted.fill(0, 40 * 1024, 64 * 1024)
      for (let offset = 40 * 1024; offset < 64 * 1024; offset += 2048)
        interrupted[offset] = 1

      // Unique headers hide compressible payloads from prefix probes and
      // prevent adjacent 1 KiB blocks from matching. Keep the narrow sample
      // before the records so it cannot detect the payload on its own.
      const padded = Buffer.from(mp4)
      const counters = Buffer.from(webm)
      padded.writeUInt16LE(0, 32 * 1024)
      counters.writeUInt16LE(0, 32 * 1024)
      let counter = 0
      for (let offset = 40 * 1024; offset < 64 * 1024; offset += 1024) {
        padded.fill(0, offset + 64, offset + 1024)
        for (let i = offset + 64; i < offset + 1024; i += 3)
          counters.writeUIntLE(counter++, i, 3)
      }

      // Repeated binary records with unique 256-byte headers. Each payload
      // has plenty of distinct bytes, but identical copies compress well.
      const records = Buffer.from(webm)
      const record = randomBytes(413)
      for (let start = 32 * 1024; start < 220 * 1024; start += 32 * 1024 + 256) {
        records.writeUInt16LE(4096, start)
        records.fill(record, start + 256, start + 256 + 32 * 1024)
      }

      const files = new Map<string, Buffer>([
        ['intro.MP4', mp4],
        ['movie.webm', webm],
        ['small.mp4', mp4.subarray(0, -1)],
        ['other.bin', mp4],
        ['mislabeled.mp4', webm],
        ['repetitive.mp4', Buffer.from(mp4).fill(0, 32)],
        ['padding.webm', Buffer.from(webm).fill(0, webm.length - 6 * 1024)],
        ['light.mp4', lightlyCompressible],
        ['mixed.mp4', Buffer.from(mp4).fill(0, mp4.length / 4, mp4.length / 2)],
        // Between two of the original 31 probe windows, with random edges.
        ['gap.mp4', Buffer.from(mp4).fill(0, 2056 * 1024, 2168 * 1024)],
        // Unaligned padding entirely between the narrow interior slices.
        ['free.mp4', Buffer.from(mp4).fill(0, 40001, 40001 + 4096)],
        ['fill.webm', Buffer.from(webm).fill(0xFF, 48001, 48001 + 4096)],
        ['interrupted.mp4', interrupted],
        ['padded.mp4', padded],
        ['counters.webm', counters],
        ['pattern.webm', Buffer.from(webm).fill('abc', 40001, 41801)],
        ['records.webm', records],
      ])
      for (const [name, data] of files)
        await writeFile(join(root, name), data)

      const parsed = new AdmZip(await zipFolderParallel(root))
      for (const [name, data] of files) {
        const entry = parsed.getEntry(name)!
        expect(entry.header.method).toBe(name === 'intro.MP4' || name === 'movie.webm' ? 0 : 8)
        expect(entry.header.crc).toBe(computeCrc32(data))
        expect(entry.getData().equals(data)).toBe(true)
      }

      // The generic writer also handles native build archives.
      const direct = new AdmZip(await buildZipBufferParallel([
        { name: 'intro.MP4', localPath: join(root, 'intro.MP4') },
        { name: 'movie.webm', data: webm, store: false },
      ]))
      expect(direct.getEntries().map(entry => entry.header.method)).toEqual([8, 8])
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('deflates a single copy of a block at distances not divisible by three', async () => {
    for (const distance of [9001, 16001]) {
      const data = randomBytes(4 * 1024 * 1024)
      data.write('ftypisom', 4)
      // Place both blocks between compression samples.
      data.writeUInt16LE(0, 32 * 1024)
      const start = 32 * 1024 + 256
      data.copy(data, start + distance, start, start + distance)
      const zip = await buildZipBufferParallel([{ name: 'video.mp4', data, store: 'probe-video' }])
      const entry = new AdmZip(zip).getEntry('video.mp4')!
      expect(entry.header.method).toBe(8)
      expect(entry.getData().equals(data)).toBe(true)
    }
  })

  it('deflates sparse copies that add up across the video', async () => {
    const data = randomBytes(4 * 1024 * 1024)
    data.write('ftypisom', 4)
    // A single short copy per 96 KiB saves about 4% across the file.
    const distance = 30001
    const length = 4000
    for (let start = 32 * 1024; start + distance + length <= data.length - 32 * 1024; start += 96 * 1024)
      data.copy(data, start + distance, start, start + length)

    const zip = await buildZipBufferParallel([{ name: 'video.mp4', data, store: 'probe-video' }])
    const entry = new AdmZip(zip).getEntry('video.mp4')!
    expect(entry.header.method).toBe(8)
    expect(entry.getData().equals(data)).toBe(true)
  })

  it('counts ZIP metadata against the video budget and preserves explicit STORE entries', async () => {
    const data = randomBytes(4 * 1024 * 1024)
    data.write('ftypisom', 4)
    data.fill(0, 32, 3 * 1024)
    const entries = [
      { name: 'assets/intro.mp4', data, store: 'probe-video' as const },
      { name: 'files/0', data: Buffer.from('keep stored'), store: true },
    ]
    const stored = await buildZipBufferParallel(entries)
    expect(new AdmZip(stored).getEntry('assets/intro.mp4')!.header.method).toBe(0)
    const exact = await buildZipBufferParallel(entries, { videoStoreLimit: stored.length })
    expect(exact.length).toBe(stored.length)
    const smaller = await buildZipBufferParallel(entries, { videoStoreLimit: stored.length - 1 })
    expect(smaller.length).toBeLessThan(stored.length)
    const parsed = new AdmZip(smaller)
    expect(parsed.getEntry('assets/intro.mp4')!.header.method).toBe(8)
    expect(parsed.getEntry('assets/intro.mp4')!.getData().equals(data)).toBe(true)
    expect(parsed.getEntry('files/0')!.header.method).toBe(0)
    expect(parsed.getEntry('files/0')!.getData().toString()).toBe('keep stored')
  })

  it('normalizes Windows separators and supports STORE mode and custom POSIX attributes', async () => {
    const payload = Buffer.from('pre-compressed-or-encrypted-bytes')
    const zipBuf = await buildZipBufferParallel([
      { name: 'dir\\sub\\file.txt', data: Buffer.from('hello windows path', 'utf-8') },
      { name: 'files/0', data: payload, store: true },
      {
        name: 'Frameworks/Foo.framework/Current',
        data: Buffer.from('A', 'utf-8'),
        madeBy: (3 << 8) | 20,
        externalAttr: ((0o120755 & 0xFFFF) << 16) >>> 0,
      },
    ])

    const parsed = new AdmZip(zipBuf)
    expect(parsed.getEntry('dir/sub/file.txt')?.getData().toString('utf-8')).toBe('hello windows path')
    const stored = parsed.getEntry('files/0')
    expect(stored?.header.method).toBe(0)
    expect(stored?.getData()).toEqual(payload)
    const link = parsed.getEntry('Frameworks/Foo.framework/Current')
    expect(link?.header.made >>> 8).toBe(3)
    expect((link?.header.attr >>> 16) & 0o170000).toBe(0o120000)
    expect(link?.getData().toString('utf-8')).toBe('A')
  })

  it('does not recurse infinitely on directory symlink cycles', async () => {
    const root = await mkdtemp(join(tmpdir(), 'capgo-zip-cycle-'))
    try {
      await mkdir(join(root, 'sub'), { recursive: true })
      await writeFile(join(root, 'sub', 'a.txt'), 'ok')
      await symlink(root, join(root, 'sub', 'loop'))

      const zipBuf = await zipFolderParallel(root)
      const parsed = new AdmZip(zipBuf)
      expect(parsed.getEntry('sub/a.txt')?.getData().toString('utf-8')).toBe('ok')
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('archives sibling directory symlink aliases under both paths while still breaking true cycles', async () => {
    const root = await mkdtemp(join(tmpdir(), 'capgo-zip-alias-'))
    try {
      await mkdir(join(root, 'z-assets'), { recursive: true })
      await writeFile(join(root, 'z-assets', 'app.js'), 'console.log(1)')
      await symlink(join(root, 'z-assets'), join(root, 'a-assets'))
      await symlink(root, join(root, 'z-assets', 'loop'))

      const zipBuf = await zipFolderParallel(root)
      const parsed = new AdmZip(zipBuf)
      expect(parsed.getEntry('a-assets/app.js')?.getData().toString('utf-8')).toBe('console.log(1)')
      expect(parsed.getEntry('z-assets/app.js')?.getData().toString('utf-8')).toBe('console.log(1)')
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('uses STORE (method 0) for pre-compressed media/archive formats and DEFLATE (method 8) for compressible files with valid CRC32', async () => {
    const precompressedExts = [
      '.png',
      '.jpg',
      '.jpeg',
      '.webp',
      '.gif',
      '.avif',
      '.woff2',
      '.mov',
      '.mp3',
      '.aac',
      '.ogg',
      '.m4a',
      '.flac',
      '.zip',
      '.jar',
      '.aar',
      '.gz',
      '.br',
      '.7z',
      '.PNG',
      '.JPG',
    ]

    const payloads = new Map<string, Buffer>()
    const inputs = precompressedExts.map((ext, i) => {
      const name = `media/asset-${i}${ext}`
      const data = randomBytes(4096 + i * 37)
      payloads.set(name, data)
      return { name, data }
    })

    const compressibleFiles: Array<[string, Buffer]> = [
      ['app/main.js', Buffer.from('console.log("capgo");\n'.repeat(200), 'utf-8')],
      ['app/style.css', Buffer.from('body { color: #fff; }\n'.repeat(200), 'utf-8')],
      ['app/index.html', Buffer.from('<!doctype html><html><body>Hi</body></html>', 'utf-8')],
      ['app/dir.png/readme.txt', Buffer.from('extension belongs to parent dir, not file\n'.repeat(20), 'utf-8')],
      ['native/NoExtensionBinary', randomBytes(2048)],
      ['override/deflated.png', Buffer.from('forced-deflate-payload-'.repeat(50), 'utf-8')],
    ]
    for (const [name, data] of compressibleFiles) {
      payloads.set(name, data)
      inputs.push({
        name,
        data,
        ...(name === 'override/deflated.png' ? { store: false } : {}),
      })
    }

    const zipBuf = await buildZipBufferParallel(inputs)
    const parsed = new AdmZip(zipBuf)

    for (const ext of precompressedExts) {
      const idx = precompressedExts.indexOf(ext)
      const name = `media/asset-${idx}${ext}`
      const entry = parsed.getEntry(name)
      const expected = payloads.get(name)!
      expect(entry).not.toBeNull()
      expect(entry!.header.method).toBe(0)
      expect(entry!.header.size).toBe(expected.length)
      expect(entry!.header.compressedSize).toBe(expected.length)
      expect(entry!.header.crc >>> 0).toBe(computeCrc32(expected))
      expect(entry!.getData()).toEqual(expected)
    }

    for (const [name, expected] of compressibleFiles) {
      const entry = parsed.getEntry(name)
      expect(entry).not.toBeNull()
      expect(entry!.header.method).toBe(8)
      expect(entry!.header.size).toBe(expected.length)
      expect(entry!.header.crc >>> 0).toBe(computeCrc32(expected))
      expect(entry!.getData()).toEqual(expected)
    }

    // Native/generic writer keeps main's later video compression: mp4/webm stay
    // DEFLATE unless the web-folder walker opts into probe-video.
    for (const name of ['clip.mp4', 'clip.webm'] as const) {
      const data = randomBytes(4096)
      const zip = await buildZipBufferParallel([{ name, data }])
      const entry = new AdmZip(zip).getEntry(name)!
      expect(entry.header.method).toBe(8)
      expect(entry.getData()).toEqual(data)
    }

    // Verify with system `unzip -t` when available.
    const unzipCheck = spawnSync('unzip', ['-v'], { encoding: 'utf-8' })
    if (unzipCheck.status === 0) {
      const root = await mkdtemp(join(tmpdir(), 'capgo-store-zip-'))
      try {
        const zipPath = join(root, 'mixed.zip')
        await writeFile(zipPath, zipBuf)
        const testRes = spawnSync('unzip', ['-t', zipPath], { encoding: 'utf-8' })
        expect(testRes.status).toBe(0)
      }
      finally {
        await rm(root, { recursive: true, force: true })
      }
    }
  })

  it('zipFolderParallel uses STORE for pre-compressed files, DEFLATE for text, and handles file/dir symlinks', async () => {
    const root = await mkdtemp(join(tmpdir(), 'capgo-zip-folder-store-'))
    try {
      await mkdir(join(root, 'assets', 'nested'), { recursive: true })
      const pngData = randomBytes(8192)
      const woffData = randomBytes(4096)
      const jsData = Buffer.from('export const ok = true;\n'.repeat(100), 'utf-8')
      const emptyPng = Buffer.alloc(0)

      await writeFile(join(root, 'assets', 'logo.png'), pngData)
      await writeFile(join(root, 'assets', 'nested', 'font.woff2'), woffData)
      await writeFile(join(root, 'assets', 'empty.png'), emptyPng)
      await writeFile(join(root, 'app.js'), jsData)
      await symlink(join(root, 'app.js'), join(root, 'app-link.js'))

      const zipBuf = await zipFolderParallel(root)
      const parsed = new AdmZip(zipBuf)

      const logo = parsed.getEntry('assets/logo.png')
      expect(logo?.header.method).toBe(0)
      expect(logo?.header.crc >>> 0).toBe(computeCrc32(pngData))
      expect(logo?.getData()).toEqual(pngData)

      const font = parsed.getEntry('assets/nested/font.woff2')
      expect(font?.header.method).toBe(0)
      expect(font?.getData()).toEqual(woffData)

      const empty = parsed.getEntry('assets/empty.png')
      expect(empty?.header.method).toBe(0)
      expect(empty?.getData()).toEqual(emptyPng)

      const appJs = parsed.getEntry('app.js')
      expect(appJs?.header.method).toBe(8)
      expect(appJs?.getData()).toEqual(jsData)

      const linkedJs = parsed.getEntry('app-link.js')
      expect(linkedJs?.header.method).toBe(8)
      expect(linkedJs?.getData()).toEqual(jsData)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
