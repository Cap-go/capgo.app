import type { Context } from 'hono'
import { quickError } from './hono.ts'
import { isTransientPgError } from './pg_errors.ts'

export type PgAuthLookupResult<T> =
  | { kind: 'ok', value: T }
  | { kind: 'not_found' }
  | { kind: 'db_error', error: unknown }

function parseTimestampMs(value: Date | string): number {
  return value instanceof Date ? value.getTime() : Date.parse(value)
}

/**
 * Mirrors SQL `expires_at IS NULL OR expires_at > now()` in TypeScript so API key
 * lookups omit `now()` and stay eligible for Hyperdrive's query cache.
 * Null/undefined means never expires; unparseable timestamps fail closed (expired).
 */
export function isApiKeyExpired(
  expiresAt: Date | string | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (expiresAt === null || expiresAt === undefined)
    return false
  const expiresAtMs = parseTimestampMs(expiresAt)
  return !Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs
}

/**
 * Mirrors SQL `expires_at > now()` in TypeScript for rows with a required expiry
 * (such as `platform_impersonation_sessions`) so reads stay Hyperdrive-cacheable.
 * Missing, null, or unparseable timestamps fail closed.
 */
export function isTimestampAfterNow(
  expiresAt: Date | string | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (expiresAt === null || expiresAt === undefined)
    return false
  const expiresAtMs = parseTimestampMs(expiresAt)
  return Number.isFinite(expiresAtMs) && expiresAtMs > nowMs
}

export function throwDatabaseUnavailable(c: Context, _source: string, _error: unknown, moreInfo: Record<string, unknown> = {}): never {
  quickError(
    503,
    'database_unavailable',
    'Database temporarily unavailable',
    { retryAfterSeconds: 2, ...moreInfo },
    undefined,
    { alert: false },
  )
}

/**
 * Transient connection/timeout failures become a quiet retryable 503.
 * Anything else (schema drift, bad query) keeps alerting so bugs are not muted.
 */
export function throwDatabaseLookupError(c: Context, source: string, error: unknown, moreInfo: Record<string, unknown> = {}): never {
  if (isTransientPgError(error))
    throwDatabaseUnavailable(c, source, error, moreInfo)
  quickError(503, 'upstream_unavailable', 'Database lookup failed', { source, ...moreInfo }, error)
}
