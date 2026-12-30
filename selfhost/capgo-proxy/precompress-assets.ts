// Build-time precompression for selfhost/capgo-proxy console static assets.
// Runs in the Dockerfile builder stage so Caddy serves static .zst and .gz sidecars directly via
// `file_server { precompressed zstd gzip }` without re-compressing immutable /assets/* on every request.
//
// Usage: bun selfhost/capgo-proxy/precompress-assets.ts

import type { Dirent } from 'node:fs'
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

export const MIN_COMPRESS_BYTES = 1024
export const GZIP_LEVEL = 9
export const ZSTD_LEVEL = 19

// Already-compressed media/fonts (.png, .jpg, .webp, .avif, .woff2, .gz, .zst, ...) are excluded.
export const COMPRESSIBLE_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.css',
  '.svg',
  '.json',
  '.wasm',
  '.html',
  '.txt',
  '.xml',
  '.webmanifest',
])

export interface PrecompressSummary {
  scanned: number
  eligible: number
  gzWritten: number
  zstWritten: number
  rawBytes: number
  gzBytes: number
  zstBytes: number
}

export function isCompressibleAsset(filePath: string): boolean {
  return COMPRESSIBLE_EXTENSIONS.has(path.extname(filePath).toLowerCase())
}

function writeSidecarIfSmaller(filePath: string, suffix: '.gz' | '.zst', rawLength: number, compressed: Buffer): boolean {
  const sidecarPath = `${filePath}${suffix}`
  if (compressed.byteLength < rawLength) {
    writeFileSync(sidecarPath, compressed)
    return true
  }
  rmSync(sidecarPath, { force: true })
  return false
}

function compressAssetFile(fullPath: string, minBytes: number, summary: PrecompressSummary): void {
  const size = statSync(fullPath).size
  if (size < minBytes)
    return

  const raw = readFileSync(fullPath)
  summary.eligible += 1
  summary.rawBytes += raw.byteLength

  const gz = zlib.gzipSync(raw, { level: GZIP_LEVEL })
  if (writeSidecarIfSmaller(fullPath, '.gz', raw.byteLength, gz)) {
    summary.gzWritten += 1
    summary.gzBytes += gz.byteLength
  }

  const zst = zlib.zstdCompressSync(raw, {
    params: {
      [zlib.constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL,
    },
  })
  if (writeSidecarIfSmaller(fullPath, '.zst', raw.byteLength, zst)) {
    summary.zstWritten += 1
    summary.zstBytes += zst.byteLength
  }
}

function processDirEntry(currentDir: string, entry: Dirent, minBytes: number, stack: string[], summary: PrecompressSummary): void {
  if (entry.isSymbolicLink())
    return
  const fullPath = path.join(currentDir, entry.name)
  if (entry.isDirectory()) {
    stack.push(fullPath)
    return
  }
  if (!entry.isFile())
    return

  summary.scanned += 1
  if (isCompressibleAsset(entry.name))
    compressAssetFile(fullPath, minBytes, summary)
}

export function precompressAssetsDir(rootDir: string, options: { minBytes?: number } = {}): PrecompressSummary {
  const minBytes = options.minBytes ?? MIN_COMPRESS_BYTES
  const rootStat = statSync(rootDir, { throwIfNoEntry: false })
  if (!rootStat?.isDirectory())
    throw new Error(`Assets directory does not exist or is not a directory: ${rootDir}`)

  const summary: PrecompressSummary = {
    scanned: 0,
    eligible: 0,
    gzWritten: 0,
    zstWritten: 0,
    rawBytes: 0,
    gzBytes: 0,
    zstBytes: 0,
  }

  const stack = [rootDir]
  while (stack.length > 0) {
    const currentDir = stack.pop()!
    for (const entry of readdirSync(currentDir, { withFileTypes: true }))
      processDirEntry(currentDir, entry, minBytes, stack, summary)
  }

  return summary
}

const isDirectExecution = process.argv[1]
  ? path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
  : false

if (isDirectExecution) {
  const targetDir = path.resolve(process.cwd(), 'dist', 'assets')
  const summary = precompressAssetsDir(targetDir)
  console.log(
    `precompressed ${summary.eligible}/${summary.scanned} assets in ${targetDir}: `
    + `${summary.zstWritten} .zst (${summary.zstBytes} B), ${summary.gzWritten} .gz (${summary.gzBytes} B) from ${summary.rawBytes} B raw`,
  )
}
