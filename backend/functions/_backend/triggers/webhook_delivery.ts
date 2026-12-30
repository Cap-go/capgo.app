import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { WebhookDeliveryPayload } from '../utils/webhook.ts'
import { Hono } from 'hono/tiny'
import { BRES, middlewareAPISecret, quickError } from '../utils/hono.ts'
import { cloudlog, cloudlogErr, serializeError } from '../utils/logging.ts'
import { sendNotifOrg } from '../utils/notifications.ts'
import { closeClient, getPgClient, getPgExecutor } from '../utils/pg.ts'
import { backgroundTask } from '../utils/utils.ts'
import {
  completeWebhookDelivery,
  deliverWebhook,
  getWebhookLogUrlMetadata,
  getWebhookPayloadEvent,
  getWebhookPayloadEventId,
  getWebhookRetryDelaySeconds,
  normalizeWebhookDeliveryVersion,
  prepareWebhookDeliveryAttempt,
  sanitizePostgresText,
  WEBHOOK_MAX_ATTEMPTS,
} from '../utils/webhook.ts'

export const app = new Hono<MiddlewareKeyVariables>()

interface DeliveryMessage {
  delivery_id: string
  webhook_id: string
  url: string
  payload: WebhookDeliveryPayload
}

/**
 * Webhook Delivery Handler
 *
 * This trigger processes individual webhook deliveries.
 *
 * Flow:
 * 1. Pre-HTTP (1 PG connection, closed before outbound HTTP): load delivery +
 *    webhook (+ org management_email), skip if already succeeded, and atomically
 *    increment attempt_count.
 * 2. Deliver the webhook to the user's endpoint (zero PG connections held).
 * 3. Post-HTTP (1 PG connection): write final delivery state in a single UPDATE
 *    and, on the same connection/transaction, enqueue pgmq retry (hard max
 *    WEBHOOK_MAX_ATTEMPTS = 5) or disable the webhook on 410 / max retries.
 * 4. After max retries: send notification via Bento.
 */
app.post('/', middlewareAPISecret, async (c) => {
  try {
    const body = await c.req.json<Partial<DeliveryMessage> & { payload?: DeliveryMessage }>()

    // queue_consumer posts the queue payload directly, while direct trigger calls may
    // still send the full pgmq envelope. Only unwrap when the delivery envelope is
    // not already present on the body.
    const deliveryData: DeliveryMessage = body?.delivery_id && body?.webhook_id && body?.url
      ? body as DeliveryMessage
      : (body?.payload || body as DeliveryMessage)
    const urlInfo = getWebhookLogUrlMetadata(typeof deliveryData?.url === 'string' ? deliveryData.url : '')

    cloudlog({
      requestId: c.get('requestId'),
      message: 'Webhook delivery handler received',
      deliveryId: deliveryData.delivery_id,
      webhookId: deliveryData.webhook_id,
      urlInfo,
    })

    if (!deliveryData.delivery_id || !deliveryData.webhook_id || !deliveryData.url || !deliveryData.payload) {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'Invalid delivery data',
        hasDeliveryId: Boolean(deliveryData.delivery_id),
        hasWebhookId: Boolean(deliveryData.webhook_id),
        hasUrl: Boolean(deliveryData.url),
        hasPayload: Boolean(deliveryData.payload),
        urlInfo,
      })
      return c.json(BRES)
    }

    // Pre-HTTP (1 PG connection, closed before outbound HTTP fetch)
    const prepared = await prepareWebhookDeliveryAttempt(c, deliveryData.delivery_id, deliveryData.webhook_id)
    if (prepared.kind === 'delivery_not_found') {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'Delivery record not found',
        deliveryId: deliveryData.delivery_id,
      })
      return c.json(BRES)
    }

    if (prepared.kind === 'already_succeeded') {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'Delivery already successful, skipping',
        deliveryId: deliveryData.delivery_id,
      })
      return c.json(BRES)
    }

    if (prepared.kind === 'not_claimable') {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'Delivery is not pending or has reached max attempts, skipping',
        deliveryId: deliveryData.delivery_id,
      })
      return c.json(BRES)
    }

    if (prepared.kind === 'webhook_not_found') {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'Webhook not found for delivery',
        webhookId: deliveryData.webhook_id,
      })
      return c.json(BRES)
    }

    const { delivery, webhook, attemptCount } = prepared
    const deliveryVersion = normalizeWebhookDeliveryVersion(delivery.delivery_version ?? webhook.delivery_version)

    // Attempt delivery with signature (no PG connection held across outbound HTTP)
    const result = await deliverWebhook(
      c,
      deliveryData.delivery_id,
      deliveryData.url,
      deliveryData.payload,
      webhook.secret,
      deliveryVersion,
      webhook.source === 'mcp' ? deliveryData.webhook_id : undefined,
    )

    const responseStatus = result.status || null
    const sanitizedResponseBody = result.body ? sanitizePostgresText(result.body) : ''
    const responseBody = sanitizedResponseBody || null
    const durationMs = result.duration || 0

    if (result.success) {
      await completeWebhookDelivery(c, {
        deliveryId: deliveryData.delivery_id,
        responseStatus,
        responseBody,
        durationMs,
        outcome: { kind: 'success' },
      })

      cloudlog({
        requestId: c.get('requestId'),
        message: 'Webhook delivered successfully',
        deliveryId: deliveryData.delivery_id,
        status: result.status,
        duration: result.duration,
      })
      return c.json(BRES)
    }

    // 410 Gone is an explicit opt-out: disable the endpoint and stop retrying.
    if (result.status === 410) {
      await completeWebhookDelivery(c, {
        deliveryId: deliveryData.delivery_id,
        responseStatus,
        responseBody,
        durationMs,
        outcome: { kind: 'disable', webhookId: deliveryData.webhook_id },
      })

      cloudlog({
        requestId: c.get('requestId'),
        message: 'Webhook endpoint disabled after 410 Gone response',
        deliveryId: deliveryData.delivery_id,
        webhookId: deliveryData.webhook_id,
      })

      return c.json(BRES)
    }

    // Handle failure
    // HARD RULE: never more than WEBHOOK_MAX_ATTEMPTS (matches MAX_QUEUE_READS).
    const maxAttempts = Math.min(delivery.max_attempts || WEBHOOK_MAX_ATTEMPTS, WEBHOOK_MAX_ATTEMPTS)

    if (attemptCount < maxAttempts) {
      const retryDelaySeconds = getWebhookRetryDelaySeconds(attemptCount, result.retryAfter, result.status ?? null)
      const nextRetryAt = new Date(Date.now() + retryDelaySeconds * 1000).toISOString()

      await completeWebhookDelivery(c, {
        deliveryId: deliveryData.delivery_id,
        responseStatus,
        responseBody,
        durationMs,
        outcome: {
          kind: 'retry',
          attemptCount,
          retryDelaySeconds,
          nextRetryAt,
          webhookId: deliveryData.webhook_id,
          url: deliveryData.url,
          payload: deliveryData.payload,
        },
      })

      cloudlog({
        requestId: c.get('requestId'),
        message: 'Scheduling webhook retry',
        deliveryId: deliveryData.delivery_id,
        attemptCount,
        maxAttempts,
        retryDelaySeconds,
      })
    }
    else {
      // Max retries reached, mark as permanently failed and disable webhook
      await completeWebhookDelivery(c, {
        deliveryId: deliveryData.delivery_id,
        responseStatus,
        responseBody,
        durationMs,
        outcome: { kind: 'disable', webhookId: deliveryData.webhook_id },
      })

      cloudlog({
        requestId: c.get('requestId'),
        message: 'Webhook delivery permanently failed',
        deliveryId: deliveryData.delivery_id,
        attemptCount,
        maxAttempts,
      })

      // Send failure notification via Bento (webhook already fetched above).
      // Keep notification best-effort so a Bento blip never triggers a retry
      // after the terminal delivery failure and webhook disable already committed.
      let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
      try {
        pgClient = await getPgClient(c, true)
        const pgDb = getPgExecutor(pgClient)
        await backgroundTask(c, sendNotifOrg(
          c,
          'webhook:delivery_failed',
          {
            webhook_name: webhook.name,
            webhook_id: webhook.id,
            webhook_url_info: getWebhookLogUrlMetadata(webhook.url),
            event_type: getWebhookPayloadEvent(deliveryData.payload),
            attempts: attemptCount,
            last_error: sanitizedResponseBody.slice(0, 500) || 'Unknown error',
            delivery_id: deliveryData.delivery_id,
          },
          webhook.org_id,
          `webhook_failure_${webhook.id}_${getWebhookPayloadEventId(deliveryData.payload)}`,
          '0 0 * * *', // Rate limit to once per day per webhook+event
          webhook.orgs.management_email,
          pgDb,
        ))

        cloudlog({
          requestId: c.get('requestId'),
          message: 'Sent webhook failure notification',
          webhookId: webhook.id,
          webhookName: webhook.name,
          orgId: webhook.org_id,
        })
      }
      catch (notifError) {
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'Error sending webhook failure notification',
          webhookId: webhook.id,
          deliveryId: deliveryData.delivery_id,
          error: serializeError(notifError),
        })
      }
      finally {
        if (pgClient)
          closeClient(c, pgClient)
      }
    }

    return c.json(BRES)
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Webhook delivery handler error',
      error: serializeError(error),
    })
    return quickError(500, 'webhook_delivery_failed', 'Webhook delivery handler error', {}, error)
  }
})
