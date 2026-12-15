/**
 * Row helpers for billing call sites that narrow a shared base (`utils/shared_queries/*.generated.ts`)
 * with `.extend(...)`. An extended query always resolves to a list, so these restore the cardinality
 * the replaced per-module query had.
 */
import type { PostgresClient } from 'reylo'
import { limit, where } from './reylo_clauses.ts'
import { orgsBilling, plansFull, stripeInfoRef } from './shared_queries/billing.generated.ts'

/**
 * At most one row, like a generated `maybeOne` query: `null` for none, the row for one, and the same
 * error Reylo throws for several. Pair it with `limit(2)` to keep a former `LIMIT 2` guard.
 */
export function atMostOneRow<T>(rows: readonly T[]): T | null {
  if (rows.length > 1)
    throw new Error(`Expected at most one row, got ${rows.length}`)
  return rows[0] ?? null
}

/** The org's billing and policy columns, or `null`; several rows throw (`LIMIT 2` guard). */
export async function findOrgBillingRow(pg: PostgresClient, orgId: string): Promise<orgsBilling.Row | null> {
  return atMostOneRow(await orgsBilling.extend(where`${orgsBilling.$id} = ${orgId}`, limit(2)).run(pg))
}

/** The `stripe_info` row of this Stripe customer, or `null`; several rows throw (`LIMIT 2` guard). */
export async function findStripeInfoRow(pg: PostgresClient, customerId: string): Promise<stripeInfoRef.Row | null> {
  return atMostOneRow(await stripeInfoRef.extend(where`${stripeInfoRef.$customer_id} = ${customerId}`, limit(2)).run(pg))
}

/** Every plan named `name`, at most two (`LIMIT 2` guard): callers decide how to treat several. */
export function plansNamed(name: string) {
  return plansFull.extend(where`${plansFull.$name} = ${name}`, limit(2))
}
