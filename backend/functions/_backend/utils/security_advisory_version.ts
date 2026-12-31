import type { Range, SemVer } from '@std/semver'
import { parseRange, satisfies } from '@std/semver'

const MAX_PARSED_RANGE_CACHE_ENTRIES = 512
const MAX_CACHED_RANGE_LENGTH = 256

type ParsedRangeClause =
  | { ok: true, range: Range }
  | { ok: false, error: unknown }

interface LazyParsedInterval {
  raw: string
  cursor: number
  clauses: ParsedRangeClause[]
  done: boolean
}

export type ParsedGhsaAffectedRange =
  | { kind: 'empty' }
  | { kind: 'valid', intervals: readonly (readonly Range[])[] }
  | { kind: 'fallible', intervals: readonly (readonly ParsedRangeClause[])[] }
  | { kind: 'lazy', raw: string, cursor: number, intervals: LazyParsedInterval[], done: boolean }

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

type LazyParsedGhsaAffectedRange = Extract<ParsedGhsaAffectedRange, { kind: 'lazy' }>

function getLazyInterval(
  parsed: LazyParsedGhsaAffectedRange,
  index: number,
): LazyParsedInterval | undefined {
  while (parsed.intervals.length <= index && !parsed.done) {
    if (parsed.cursor >= parsed.raw.length) {
      parsed.done = true
      break
    }
    const nextSep = parsed.raw.indexOf('||', parsed.cursor)
    let rawSegment: string
    if (nextSep === -1) {
      rawSegment = parsed.raw.slice(parsed.cursor)
      parsed.cursor = parsed.raw.length
      parsed.done = true
    }
    else {
      rawSegment = parsed.raw.slice(parsed.cursor, nextSep)
      parsed.cursor = nextSep + 2
    }
    const trimmed = rawSegment.trim()
    if (trimmed.length > 0) {
      parsed.intervals.push({
        raw: trimmed,
        cursor: 0,
        clauses: [],
        done: false,
      })
    }
  }
  return parsed.intervals[index]
}

function getLazyClause(
  interval: LazyParsedInterval,
  index: number,
): ParsedRangeClause | undefined {
  while (interval.clauses.length <= index && !interval.done) {
    if (interval.cursor >= interval.raw.length) {
      interval.done = true
      break
    }
    const nextSep = interval.raw.indexOf(',', interval.cursor)
    let rawSegment: string
    if (nextSep === -1) {
      rawSegment = interval.raw.slice(interval.cursor)
      interval.cursor = interval.raw.length
      interval.done = true
    }
    else {
      rawSegment = interval.raw.slice(interval.cursor, nextSep)
      interval.cursor = nextSep + 1
    }
    const trimmed = rawSegment.trim()
    if (trimmed.length > 0) {
      try {
        interval.clauses.push({ ok: true, range: parseRange(trimmed) })
      }
      catch (error) {
        interval.clauses.push({ ok: false, error })
      }
    }
  }
  return interval.clauses[index]
}

/**
 * Pre-parse a GHSA affected range string with bounded memoization so repeated
 * evaluations avoid re-splitting and calling `@std/semver` `parseRange` per app.
 * Ranges longer than `MAX_CACHED_RANGE_LENGTH` stay uncached and evaluate lazily
 * per `||` branch and `,` clause so an early match skips parsing trailing clauses.
 */
export function parseGhsaAffectedRange(affectedRange: string): ParsedGhsaAffectedRange {
  if (affectedRange.length > MAX_CACHED_RANGE_LENGTH) {
    return {
      kind: 'lazy',
      raw: affectedRange,
      cursor: 0,
      intervals: [],
      done: false,
    }
  }

  const cached = parsedRangeCache.get(affectedRange)
  if (cached)
    return cached

  const compiled = compileGhsaAffectedRange(affectedRange)
  if (parsedRangeCache.size >= MAX_PARSED_RANGE_CACHE_ENTRIES) {
    const oldestKey = parsedRangeCache.keys().next().value
    if (oldestKey !== undefined)
      parsedRangeCache.delete(oldestKey)
  }
  parsedRangeCache.set(affectedRange, compiled)
  return compiled
}

export function satisfiesParsedGhsaAffectedRange(version: SemVer, parsed: ParsedGhsaAffectedRange): boolean {
  if (parsed.kind === 'empty')
    throw new Error('Empty advisory affected range')

  if (parsed.kind === 'lazy') {
    let sawInterval = false
    for (let i = 0; ; i++) {
      const interval = getLazyInterval(parsed, i)
      if (!interval)
        break
      sawInterval = true
      let sawClause = false
      let allMatch = true
      for (let j = 0; ; j++) {
        const clause = getLazyClause(interval, j)
        if (!clause)
          break
        sawClause = true
        if (!clause.ok)
          throw clause.error
        if (!satisfies(version, clause.range)) {
          allMatch = false
          break
        }
      }
      if (sawClause && allMatch)
        return true
    }
    if (!sawInterval)
      throw new Error('Empty advisory affected range')
    return false
  }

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
