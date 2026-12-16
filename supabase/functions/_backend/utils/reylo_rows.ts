/**
 * The single row of a `.extend()`ed shared base, with the `maybeOne` cardinality contract of a
 * generated query: `null` for no row, the row for one, and the same error a `maybeOne` query
 * throws when the statement returns more than one (`LIMIT 2` ambiguity guards rely on it).
 *
 * ```ts
 * const channel = atMostOne(await channelsRef.extend(where`...`, limit(2)).run(pg))
 * ```
 */
export function atMostOne<Row>(rows: readonly Row[]): Row | null {
  if (rows.length > 1)
    throw new Error(`Expected at most one row, got ${rows.length}`)
  return rows[0] ?? null
}
