import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { AuditLogData, FailedWebhookDeliveryTarget, WebhookDeliveryTarget } from '../utils/webhook.ts'
import { Hono } from 'hono/tiny'
import { BRES, middlewareAPISecret, quickError } from '../utils/hono.ts'
import { cloudlog, cloudlogErr, serializeError } from '../utils/logging.ts'
import { backgroundTask } from '../utils/utils.ts'
import { dispatchMcpEventsFromAudit } from '../utils/mcp_events.ts'
import {
  buildWebhookPayload,
  createAndQueueWebhookDeliveries,
  createFailedWebhookDeliveries,
  findWebhooksForEvent,
  getWebhookPublicUrlValidationError,
  normalizeWebhookDeliveryVersion,
} from '../utils/webhook.ts'

export const app = new Hono<MiddlewareKeyVariables>()

/**
 * Webhook Dispatcher
 *
 * This trigger receives audit_log events and dispatches them to all
 * enabled webhooks for the organization that subscribe to the event type.
 *
 * Flow:
 * 1. Receive audit_log data from queue
 * 2. Find all enabled webhooks for the org that subscribe to this table
 * 3. For each webhook, create a delivery record
 * 4. Queue individual delivery messages for processing
 */
app.post('/', middlewareAPISecret, async (c) => {
  let body: (AuditLogData & { payload?: AuditLogData }) | undefined
  try {
    body = await c.req.raw.clone().json<AuditLogData & { payload?: AuditLogData }>()
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Invalid webhook dispatcher JSON body',
      error: serializeError(error),
    })
    return c.json(BRES)
  }

  try {
    // Extract audit log data from the queue message
    const auditLogData: AuditLogData = body?.payload || body

    cloudlog({
      requestId: c.get('requestId'),
      message: 'Webhook dispatcher received event',
      tableName: auditLogData.table_name,
      operation: auditLogData.operation,
      orgId: auditLogData.org_id,
      recordId: auditLogData.record_id,
    })

    if (!auditLogData.org_id || !auditLogData.table_name || !auditLogData.operation) {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'Invalid audit log data',
        auditLogData,
      })
      return c.json(BRES)
    }

    // Find all enabled webhooks for this org that subscribe to this table
    const webhooks = await findWebhooksForEvent(c, auditLogData.org_id, auditLogData.table_name)

    if (webhooks.length === 0) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'No webhooks found for event',
        tableName: auditLogData.table_name,
        orgId: auditLogData.org_id,
      })
      await backgroundTask(c, dispatchMcpEventsFromAudit(c, auditLogData))
      return c.json(BRES)
    }

    cloudlog({
      requestId: c.get('requestId'),
      message: 'Found webhooks for event',
      count: webhooks.length,
      tableName: auditLogData.table_name,
    })

    // Build the webhook payload
    const payload = buildWebhookPayload(auditLogData)
    const eventType = `${auditLogData.table_name}.${auditLogData.operation}`

    // Validate webhook URLs (deduplicating DoH lookups by hostname within this single dispatch),
    // then batch-insert & queue valid deliveries and batch-record invalid/blocked ones.
    // Run directly (not via backgroundTask) so a failed DB/queue batch returns 500 for pgmq retry
    // instead of silently acknowledging the queue message with 200.
    const hostValidationCache = new Map<string, Promise<string | null>>()
    const validTargets: WebhookDeliveryTarget[] = []
    const failedTargets: FailedWebhookDeliveryTarget[] = []
    const webhookNameById = new Map<string, string>()

    const validationResults = await Promise.all(webhooks.map(async (webhook) => {
      try {
        const deliveryVersion = normalizeWebhookDeliveryVersion(webhook.delivery_version)
        const urlError = await getWebhookPublicUrlValidationError(c, webhook.url, hostValidationCache)
        return { webhook, deliveryVersion, urlError, errored: false as const }
      }
      catch (error) {
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'Error processing webhook',
          webhookId: webhook.id,
          error: serializeError(error),
        })
        return { webhook, deliveryVersion: normalizeWebhookDeliveryVersion(webhook.delivery_version), urlError: null, errored: true as const }
      }
    }))

    for (const result of validationResults) {
      if (result.errored)
        continue

      if (result.urlError) {
        failedTargets.push({
          webhookId: result.webhook.id,
          orgId: result.webhook.org_id,
          deliveryVersion: result.deliveryVersion,
          responseBody: `Error: ${result.urlError}`,
        })
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'Webhook URL failed validation',
          webhookId: result.webhook.id,
          error: result.urlError,
        })
        continue
      }

      webhookNameById.set(result.webhook.id, result.webhook.name)
      validTargets.push({
        webhookId: result.webhook.id,
        orgId: result.webhook.org_id,
        url: result.webhook.url,
        deliveryVersion: result.deliveryVersion,
      })
    }

    // Commit and queue valid deliveries before writing failed-validation rows or MCP events:
    // if the valid batch fails, it rolls back cleanly and returns 500 so pgmq retries without
    // duplicating secondary writes.
    const queued = validTargets.length > 0
      ? await createAndQueueWebhookDeliveries(
          c,
          validTargets,
          eventType,
          payload,
          'legacy',
          auditLogData.audit_log_id,
          { throwOnError: true },
        )
      : []

    for (const delivery of queued) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'Queued webhook delivery',
        deliveryId: delivery.id,
        webhookId: delivery.webhook_id,
        webhookName: webhookNameById.get(delivery.webhook_id),
      })
    }

    if (failedTargets.length > 0) {
      await createFailedWebhookDeliveries(
        c,
        failedTargets,
        eventType,
        payload,
        auditLogData.audit_log_id,
        // Once valid deliveries have already committed and been queued, do not fail the
        // request on secondary failed-record writes or pgmq retry would duplicate them.
        { throwOnError: validTargets.length === 0 },
      )
    }

    await backgroundTask(c, dispatchMcpEventsFromAudit(c, auditLogData))

    return c.json(BRES)
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Webhook dispatcher error',
      error: serializeError(error),
    })
    return quickError(500, 'webhook_dispatch_failed', 'Failed to dispatch webhook deliveries', {}, error)
  }
})
