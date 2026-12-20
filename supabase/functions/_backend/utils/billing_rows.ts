/**
 * Row helpers for billing call sites that narrow a shared base (`utils/shared_queries/*.generated.ts`)
 * with `.extend(...)`. An extended query always resolves to a list, so these restore the cardinality
 * the replaced per-module query had.
 */
import type { PostgresClient } from 'reylo'
import { limit, where } from './reylo_clauses.ts'
import { atMostOne } from './reylo_rows.ts'
import { orgsBilling, plansFull, stripeInfoRef } from './shared_queries/billing.generated.ts'

/** The org's billing and policy columns, or `null`; several rows throw (`LIMIT 2` guard). */
export async function findOrgBillingRow(pg: PostgresClient, orgId: string): Promise<orgsBilling.Row | null> {
  return atMostOne(await orgsBilling.extend(where`${orgsBilling.$id} = ${orgId}`, limit(2)).run(pg))
}

/** The `stripe_info` row of this Stripe customer, or `null`; several rows throw (`LIMIT 2` guard). */
export async function findStripeInfoRow(pg: PostgresClient, customerId: string): Promise<stripeInfoRef.Row | null> {
  return atMostOne(await stripeInfoRef.extend(where`${stripeInfoRef.$customer_id} = ${customerId}`, limit(2)).run(pg))
}

/** Every plan named `name`, at most two (`LIMIT 2` guard): callers decide how to treat several. */
export function plansNamed(name: string) {
  return plansFull.extend(where`${plansFull.$name} = ${name}`, limit(2))
}
