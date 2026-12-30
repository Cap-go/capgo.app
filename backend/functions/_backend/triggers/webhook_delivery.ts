import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { WebhookDeliveryPayload, WebhookDeliveryPostHttpOutcome } from '../utils/webhook.ts'
import { HTTPException } from 'hono/http-exception'
import { Hono } from 'hono/tiny'
import { BRES, middlewareAPISecret, quickError } from '../utils/hono.ts'
import { cloudlog, cloudlogErr, serializeError } from '../utils/logging.ts'
import { sendNotifOrg } from '../utils/notifications.ts'
import { closeClient, getPgClient, getPgExecutor } from '../utils/pg.ts'
import { backgroundTask } from '../utils/utils.ts'
import {
  completeWebhookDelivery,
  deliverWebhook,
  getEffectiveWebhookMaxAttempts,
  getWebhookLogUrlMetadata,
  getWebhookPayloadEvent,
  getWebhookPayloadEventId,
  getWebhookRetryDelaySeconds,
  normalizeWebhookDeliveryVersion,
  prepareWebhookDeliveryAttempt,
  queueWebhookDeliveryWithDelay,
  sanitizePostgresText,
} from '../utils/webhook.ts'

export const app = new Hono<MiddlewareKeyVariables>()

interface DeliveryMessage {
  delivery_id: string
  webhook_id: string
  url: string
  payload: WebhookDeliveryPayload
  for_attempt?: number
  rescheduled?: boolean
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
    if (prepared.kind === 'delivery_not_found' || prepared.kind === 'webhook_not_found') {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: prepared.kind === 'delivery_not_found' ? 'Delivery record not found' : 'Webhook not found for delivery',
        ...(prepared.kind === 'delivery_not_found'
          ? { deliveryId: deliveryData.delivery_id }
          : { webhookId: deliveryData.webhook_id }),
      })
      return c.json(BRES)
    }

    if (prepared.kind === 'already_succeeded' || prepared.kind === 'reconciled_stranded' || prepared.kind === 'not_claimable') {
      const skipMessages = {
        already_succeeded: 'Delivery already successful, skipping',
        reconciled_stranded: 'Reconciled stranded exhausted webhook delivery to failed, skipping outbound HTTP',
        not_claimable: 'Delivery is not pending or has reached max attempts, skipping',
      } as const
      cloudlog({
        requestId: c.get('requestId'),
        message: skipMessages[prepared.kind],
        deliveryId: deliveryData.delivery_id,
      })
      return c.json(BRES)
    }

    if (prepared.kind === 'in_flight') {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'Webhook delivery claim is still in flight, deferring via queue retry',
        deliveryId: deliveryData.delivery_id,
      })
      return quickError(500, 'webhook_delivery_in_flight', 'Webhook delivery attempt is still in flight')
    }

    if (prepared.kind === 'retry_scheduled') {
      const forAttempt = typeof deliveryData.for_attempt === 'number' ? deliveryData.for_attempt : undefined

      if (forAttempt !== undefined && forAttempt <= prepared.attemptCount) {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'Webhook delivery retry is already scheduled for later, skipping stale duplicate',
          deliveryId: deliveryData.delivery_id,
          attemptCount: prepared.attemptCount,
          forAttempt,
        })
        return c.json(BRES)
      }

      if (deliveryData.rescheduled === true) {
        if (forAttempt !== undefined && forAttempt > prepared.attemptCount) {
          cloudlog({
            requestId: c.get('requestId'),
            message: 'Rescheduled webhook delivery arrived before retry due time, deferring via queue retry',
            deliveryId: deliveryData.delivery_id,
            attemptCount: prepared.attemptCount,
            forAttempt,
            retryDelaySeconds: prepared.retryDelaySeconds,
          })
          return quickError(500, 'webhook_delivery_retry_not_due', 'Rescheduled webhook delivery retry is not due yet')
        }
        cloudlog({
          requestId: c.get('requestId'),
          message: 'Rescheduled webhook delivery is no longer actionable, skipping',
          deliveryId: deliveryData.delivery_id,
          attemptCount: prepared.attemptCount,
        })
        return c.json(BRES)
      }

      // Untagged message (e.g. legacy old-worker immediate fallback during rollout
      // or an early duplicate of the original attempt-1 message) or a non-rescheduled
      // future-attempt message arriving before next_retry_at: re-enqueue ONCE as a
      // delayed message for the next attempt so a legacy immediate fallback is never
      // lost, while marking rescheduled: true to prevent any re-enqueue loop.
      const nextAttempt = prepared.attemptCount + 1
      await queueWebhookDeliveryWithDelay(
        c,
        deliveryData.delivery_id,
        deliveryData.webhook_id,
        deliveryData.url,
        deliveryData.payload,
        prepared.retryDelaySeconds,
        {
          for_attempt: nextAttempt,
          rescheduled: true,
        },
      )

      cloudlog({
        requestId: c.get('requestId'),
        message: 'Rescheduled early webhook delivery message for scheduled retry time',
        deliveryId: deliveryData.delivery_id,
        attemptCount: prepared.attemptCount,
        nextAttempt,
        retryDelaySeconds: prepared.retryDelaySeconds,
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

    const finalizeOutcome = async (
      outcome: WebhookDeliveryPostHttpOutcome,
      staleMessage: string,
    ): Promise<boolean> => {
      const completion = await completeWebhookDelivery(c, {
        deliveryId: deliveryData.delivery_id,
        attemptCount,
        responseStatus,
        responseBody,
        durationMs,
        outcome,
      })
      if (completion === 'stale') {
        cloudlog({
          requestId: c.get('requestId'),
          message: staleMessage,
          deliveryId: deliveryData.delivery_id,
          attemptCount,
        })
        return false
      }
      return true
    }

    if (result.success) {
      if (await finalizeOutcome(
        { kind: 'success' },
        'Webhook delivery attempt superseded before finalization, skipping',
      )) {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'Webhook delivered successfully',
          deliveryId: deliveryData.delivery_id,
          status: result.status,
          duration: result.duration,
        })
      }
      return c.json(BRES)
    }

    // 410 Gone is an explicit opt-out: disable the endpoint and stop retrying.
    if (result.status === 410) {
      if (await finalizeOutcome(
        { kind: 'disable', webhookId: deliveryData.webhook_id },
        'Webhook delivery attempt superseded before 410 disable, skipping',
      )) {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'Webhook endpoint disabled after 410 Gone response',
          deliveryId: deliveryData.delivery_id,
          webhookId: deliveryData.webhook_id,
        })
      }
      return c.json(BRES)
    }

    // Handle failure
    // HARD RULE: never more than WEBHOOK_MAX_ATTEMPTS (matches MAX_QUEUE_READS).
    const maxAttempts = getEffectiveWebhookMaxAttempts(delivery.max_attempts)

    if (attemptCount < maxAttempts) {
      const retryDelaySeconds = getWebhookRetryDelaySeconds(attemptCount, result.retryAfter, result.status ?? null)

      if (await finalizeOutcome({
        kind: 'retry',
        retryDelaySeconds,
        webhookId: deliveryData.webhook_id,
        url: deliveryData.url,
        payload: deliveryData.payload,
      }, 'Webhook delivery attempt superseded before retry scheduling, skipping')) {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'Scheduling webhook retry',
          deliveryId: deliveryData.delivery_id,
          attemptCount,
          maxAttempts,
          retryDelaySeconds,
        })
      }
    }
    else {
      // Max retries reached, mark as permanently failed and disable webhook
      if (!await finalizeOutcome(
        { kind: 'disable', webhookId: deliveryData.webhook_id },
        'Webhook delivery attempt superseded before terminal failure, skipping',
      ))
        return c.json(BRES)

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
    if (error instanceof HTTPException)
      throw error
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Webhook delivery handler error',
      error: serializeError(error),
    })
    return quickError(500, 'webhook_delivery_failed', 'Webhook delivery handler error', {}, error)
  }
})
