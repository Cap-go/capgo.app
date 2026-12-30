// src/build/prescan/pbxproj-cache.ts
//
// Per-runPrescan() cache for locating and reading project.pbxproj once per scan.
// Strictly scoped to an active runPrescan(ctx, ...) invocation via a WeakMap on
// ScanContext and torn down in runPrescan's finally block, so modifying
// project.pbxproj on disk between two runPrescan() calls (even on the same ctx
// object, within the same millisecond, with the same byte size) always reads
// fresh content. Direct check invocations outside runPrescan() bypass the cache.
import type { ScanContext } from './types'
import { readPbxprojWithPath } from '../pbxproj-parser'

export interface CachedPbxprojFile {
  path: string | null
  content: string | null
}

interface ActiveScanCache {
  depth: number
  projectDir: string
  loaded: boolean
  result: CachedPbxprojFile
}

const activeScanCaches = new WeakMap<ScanContext, ActiveScanCache>()

export function beginPrescanPbxCache(ctx: ScanContext): void {
  const existing = activeScanCaches.get(ctx)
  if (existing) {
    existing.depth++
    return
  }
  activeScanCaches.set(ctx, {
    depth: 1,
    projectDir: ctx.projectDir,
    loaded: false,
    result: { path: null, content: null },
  })
}

export function endPrescanPbxCache(ctx: ScanContext): void {
  const existing = activeScanCaches.get(ctx)
  if (!existing)
    return
  existing.depth--
  if (existing.depth <= 0)
    activeScanCaches.delete(ctx)
}

/**
 * Locate and read `project.pbxproj` for `ctx`, memoized for the lifetime of an
 * active `runPrescan(ctx, ...)` call. Outside `runPrescan()`, reads fresh from disk.
 */
export function readPbxprojWithPathForScan(ctx: ScanContext): CachedPbxprojFile {
  const entry = activeScanCaches.get(ctx)
  if (!entry)
    return readPbxprojWithPath(ctx.projectDir)

  if (entry.loaded && entry.projectDir === ctx.projectDir)
    return entry.result

  const result = readPbxprojWithPath(ctx.projectDir)
  entry.projectDir = ctx.projectDir
  entry.result = result
  entry.loaded = true
  return result
}

/** Convenience: cached pbxproj content for the active scan, or null when absent. */
export function readPbxprojForScan(ctx: ScanContext): string | null {
  return readPbxprojWithPathForScan(ctx).content
}
