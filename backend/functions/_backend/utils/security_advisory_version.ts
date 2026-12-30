import type { Range, SemVer } from '@std/semver'
import { parseRange, satisfies } from '@std/semver'

const MAX_PARSED_RANGE_CACHE_ENTRIES = 512

type ParsedRangeClause =
  | { ok: true, range: Range }
  | { ok: false, error: unknown }

export type ParsedGhsaAffectedRange =
  | { kind: 'empty' }
  | { kind: 'valid', intervals: readonly (readonly Range[])[] }
  | { kind: 'fallible', intervals: readonly (readonly ParsedRangeClause[])[] }

const parsedRangeCache = new Map<string, ParsedGhsaAffectedRange>()

/** Strip a leading v and trim; returns null when empty. */
export function normalizeVersionString(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed)
    return null
  return trimmed.replace(/^v/i, '')
}

function compileGhsaAffectedRange(affectedRange: string): ParsedGhsaAffectedRange {
  const rawIntervals = affectedRange.split('||').map(part => part.trim()).filter(Boolean)
  if (rawIntervals.length === 0)
    return { kind: 'empty' }

  const validIntervals: Range[][] = []
  let fallibleIntervals: ParsedRangeClause[][] | null = null

  for (const interval of rawIntervals) {
    const rawClauses = interval.split(',').map(part => part.trim()).filter(Boolean)
    if (fallibleIntervals) {
      const clauses: ParsedRangeClause[] = []
      for (const clause of rawClauses) {
        try {
          clauses.push({ ok: true, range: parseRange(clause) })
        }
        catch (error) {
          clauses.push({ ok: false, error })
        }
      }
      fallibleIntervals.push(clauses)
      continue
    }

    const validClauses: Range[] = []
    let failedIndex = -1
    let firstError: unknown
    for (let i = 0; i < rawClauses.length; i++) {
      try {
        validClauses.push(parseRange(rawClauses[i]!))
      }
      catch (error) {
        failedIndex = i
        firstError = error
        break
      }
    }

    if (failedIndex === -1) {
      validIntervals.push(validClauses)
    }
    else {
      fallibleIntervals = validIntervals.map(clauses => clauses.map(range => ({ ok: true as const, range })))
      const currentClauses: ParsedRangeClause[] = validClauses.map(range => ({ ok: true as const, range }))
      currentClauses.push({ ok: false, error: firstError })
      for (let i = failedIndex + 1; i < rawClauses.length; i++) {
        try {
          currentClauses.push({ ok: true, range: parseRange(rawClauses[i]!) })
        }
        catch (error) {
          currentClauses.push({ ok: false, error })
        }
      }
      fallibleIntervals.push(currentClauses)
    }
  }

  if (fallibleIntervals)
    return { kind: 'fallible', intervals: fallibleIntervals }

  return { kind: 'valid', intervals: validIntervals }
}

/**
 * Pre-parse a GHSA affected range string with bounded memoization so repeated
 * evaluations avoid re-splitting and calling `@std/semver` `parseRange` per app.
 */
export function parseGhsaAffectedRange(affectedRange: string): ParsedGhsaAffectedRange {
  const cached = parsedRangeCache.get(affectedRange)
  if (cached)
    return cached

  const compiled = compileGhsaAffectedRange(affectedRange)
  if (affectedRange.length <= 256) {
    if (parsedRangeCache.size >= MAX_PARSED_RANGE_CACHE_ENTRIES) {
      const oldestKey = parsedRangeCache.keys().next().value
      if (oldestKey !== undefined)
        parsedRangeCache.delete(oldestKey)
    }
    parsedRangeCache.set(affectedRange, compiled)
  }
  return compiled
}

export function satisfiesParsedGhsaAffectedRange(version: SemVer, parsed: ParsedGhsaAffectedRange): boolean {
  if (parsed.kind === 'empty')
    throw new Error('Empty advisory affected range')

  if (parsed.kind === 'valid') {
    for (let i = 0; i < parsed.intervals.length; i++) {
      const clauses = parsed.intervals[i]!
      if (clauses.length === 0)
        continue
      let allMatch = true
      for (let j = 0; j < clauses.length; j++) {
        if (!satisfies(version, clauses[j]!)) {
          allMatch = false
          break
        }
      }
      if (allMatch)
        return true
    }
    return false
  }

  for (let i = 0; i < parsed.intervals.length; i++) {
    const clauses = parsed.intervals[i]!
    if (clauses.length === 0)
      continue
    let allMatch = true
    for (let j = 0; j < clauses.length; j++) {
      const clause = clauses[j]!
      if (!clause.ok)
        throw clause.error
      if (!satisfies(version, clause.range)) {
        allMatch = false
        break
      }
    }
    if (allMatch)
      return true
  }
  return false
}

/**
 * GHSA ranges use comma-separated AND clauses per interval, with `||` between intervals.
 * Example: `>= 7.0.0, < 7.2.1 || >= 6.0.0, < 6.2.0`
 */
export function satisfiesGhsaAffectedRange(version: SemVer, affectedRange: string): boolean {
  return satisfiesParsedGhsaAffectedRange(version, parseGhsaAffectedRange(affectedRange))
}
