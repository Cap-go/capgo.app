/**
 * Reylo's clause builders for `query.extend(...)`, typed as `reylo` types them but loaded from
 * the small generated runtime (`reylo_module.generated.js`), never from the root `reylo` entry,
 * which carries the whole SQL analyzer. Cloudflare Workers, Supabase Edge Functions, Bun and Node
 * all import clauses from here:
 *
 * ```ts
 * import { count, limit, orderBy, where } from '../utils/reylo_clauses.ts'
 *
 * const page = await listApps.extend(where`${listApps.$owner_org} = ${orgId}`, orderBy`${listApps.$name}`, limit(50)).run(pg, {})
 * const total = await listApps.extend(where`${listApps.$owner_org} = ${orgId}`, count()).run(pg, {})
 * ```
 */
import type {
  count as ReyloCount,
  limit as ReyloLimit,
  offset as ReyloOffset,
  orderBy as ReyloOrderBy,
  sql as ReyloSql,
  where as ReyloWhere,
} from 'reylo'
// The generated runtime is minified `@ts-nocheck` JavaScript, so TypeScript infers its exports from
// the minified code; each export is re-typed below with the exact signature `reylo` declares for it.
import * as runtime from './reylo_module.generated.js'

export type { Clause, Column, Fragment } from 'reylo'

/** Keeps the rows a filter holds true for: `where\`${query.$column} = ${value}\``. Several are joined with `and`. */
export const where = runtime.where as unknown as typeof ReyloWhere
/** Sorts the rows: `orderBy\`${query.$column} desc\``. */
export const orderBy = runtime.orderBy as unknown as typeof ReyloOrderBy
/** Keeps at most `n` rows. */
export const limit = runtime.limit as unknown as typeof ReyloLimit
/** Skips the first `n` rows. */
export const offset = runtime.offset as unknown as typeof ReyloOffset
/** Counts the rows instead of returning them; the extended query resolves to one number. */
export const count = runtime.count as unknown as typeof ReyloCount
/** A reusable SQL fragment to place inside `where` or `orderBy`. */
export const sql = runtime.sql as unknown as typeof ReyloSql
