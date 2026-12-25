/**
 * `webhooks` lookups built on the shared `webhooksRef` / `webhooksFull` bases
 * (`utils/shared_queries/ops.generated.ts`). Each factory narrows a base with `.extend(...)`;
 * callers `.run(pg)` them. `webhooksRef` leaves out `secret` and `mcp_arguments`, `webhooksFull`
 * is the whole row (delivery signing and MCP matching need both).
 */
import { count, limit, where } from './reylo_clauses.ts'
import { webhooksFull, webhooksRef } from './shared_queries/ops.generated.ts'

/** The webhook with this id, without its secret. */
export function webhookById(webhookId: string) {
  return webhooksRef.extend(where`${webhooksRef.$id} = ${webhookId}`, limit(1))
}

/** The webhook with this id, every column (secret included). */
export function webhookFullById(webhookId: string) {
  return webhooksFull.extend(where`${webhooksFull.$id} = ${webhookId}`, limit(1))
}

/** Enabled console webhooks of the org subscribed to this table event. */
export function consoleWebhooksForEvent(orgId: string, tableName: string) {
  return webhooksFull.extend(
    where`${webhooksFull.$org_id} = ${orgId}`,
    where`${webhooksFull.$enabled} = ${true}`,
    where`COALESCE(${webhooksFull.$source}, 'console') = 'console'`,
    where`${webhooksFull.$events} @> ${[tableName]}`,
  )
}

/** Enabled, unexpired MCP subscriptions of the org for this event name. */
export function mcpWebhooksForEvent(orgId: string, eventName: string) {
  return webhooksFull.extend(
    where`${webhooksFull.$org_id} = ${orgId}`,
    where`${webhooksFull.$source} = 'mcp'`,
    where`${webhooksFull.$enabled} = ${true}`,
    where`${webhooksFull.$mcp_event} = ${eventName}`,
    where`(${webhooksFull.$expires_at} IS NULL OR ${webhooksFull.$expires_at} > now())`,
  )
}

/** The MCP subscription this user already holds for the same url, event and arguments. */
export function existingMcpSubscription(userId: string, url: string, eventName: string, mcpArguments: unknown) {
  return webhooksFull.extend(
    where`${webhooksFull.$source} = 'mcp'`,
    where`${webhooksFull.$created_by} = ${userId}`,
    where`${webhooksFull.$url} = ${url}`,
    where`${webhooksFull.$mcp_event} = ${eventName}`,
    where`${webhooksFull.$mcp_arguments} = ${JSON.stringify(mcpArguments)}::jsonb`,
    limit(1),
  )
}

/** How many enabled, unexpired MCP subscriptions the org holds, optionally not counting one of them. */
export function activeMcpSubscriptionCount(orgId: string, excludeId?: string) {
  return excludeId
    ? webhooksRef.extend(
        where`${webhooksRef.$org_id} = ${orgId}`,
        where`${webhooksRef.$source} = 'mcp'`,
        where`${webhooksRef.$enabled} = ${true}`,
        where`(${webhooksRef.$expires_at} IS NULL OR ${webhooksRef.$expires_at} > now())`,
        where`${webhooksRef.$id} <> ${excludeId}`,
        count(),
      )
    : webhooksRef.extend(
        where`${webhooksRef.$org_id} = ${orgId}`,
        where`${webhooksRef.$source} = 'mcp'`,
        where`${webhooksRef.$enabled} = ${true}`,
        where`(${webhooksRef.$expires_at} IS NULL OR ${webhooksRef.$expires_at} > now())`,
        count(),
      )
}
