import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type {
  PreparedWebhookDeliveryAttempt,
  PreparedWebhookInfo,
  WebhookDeliveryPayload,
  WebhookDeliveryPostHttpOutcome,
} from '../utils/webhook.ts'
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

type DeliveryContext = Context<MiddlewareKeyVariables>
type NonReadyAttempt = Exclude<PreparedWebhookDeliveryAttempt, { kind: 'ready' }>

const INTERRUPTED_ATTEMPT_ERROR
  = 'Webhook delivery was interrupted. The delivery outcome is unknown.'

interface DeliveryMessage {
  delivery_id: string
  webhook_id: string
  url: string
  payload: WebhookDeliveryPayload
  expire_attempt?: number
  lease_deadline?: string
  for_attempt?: number
  rescheduled?: boolean
}

interface PostHttpPlan {
  outcome: WebhookDeliveryPostHttpOutcome
  staleMessage: string
  appliedMessage: string
  extraFields: Record<string, unknown>
  notifyTerminal?: boolean
}

const SKIP_ATTEMPT_MESSAGES = {
  already_succeeded: 'Delivery already successful, skipping',
  reconciled_stranded: 'Reconciled stranded exhausted webhook delivery to failed, skipping outbound HTTP',
  not_claimable: 'Delivery is not pending or has reached max attempts, skipping',
} as const

function logDelivery(
  c: DeliveryContext,
  deliveryId: string | undefined,
  message: string,
  fields?: Record<string, unknown>,
  isError = false,
) {
  const entry: Record<string, unknown> = {
    requestId: c.get('requestId'),
    message,
    ...(deliveryId !== undefined ? { deliveryId } : {}),
    ...fields,
  }
  if (isError)
    cloudlogErr(entry)
  else
    cloudlog(entry)
}

async function handleNonReadyAttempt(
  c: DeliveryContext,
  deliveryData: DeliveryMessage,
  prepared: NonReadyAttempt,
): Promise<Response> {
  switch (prepared.kind) {
    case 'delivery_not_found':
      logDelivery(c, deliveryData.delivery_id, 'Delivery record not found', undefined, true)
      return c.json(BRES)
    case 'webhook_not_found':
      logDelivery(c, undefined, 'Webhook not found for delivery', { webhookId: deliveryData.webhook_id }, true)
      return c.json(BRES)
    case 'already_succeeded':
    case 'not_claimable':
      logDelivery(c, deliveryData.delivery_id, SKIP_ATTEMPT_MESSAGES[prepared.kind])
      return c.json(BRES)
    case 'reconciled_stranded':
      logDelivery(c, deliveryData.delivery_id, SKIP_ATTEMPT_MESSAGES.reconciled_stranded)
      await sendTerminalFailureNotification(
        c,
        deliveryData,
        prepared.webhook,
        prepared.attemptCount,
        INTERRUPTED_ATTEMPT_ERROR,
      )
      return c.json(BRES)
    case 'in_flight':
      logDelivery(c, deliveryData.delivery_id, 'Webhook delivery claim is still in flight, deferring via queue retry')
      return quickError(500, 'webhook_delivery_in_flight', 'Webhook delivery attempt is still in flight')
    case 'retry_scheduled': {
      const { attemptCount, retryDelaySeconds } = prepared
      const forAttempt = typeof deliveryData.for_attempt === 'number' ? deliveryData.for_attempt : undefined
      const logRetry = (message: string, extra?: Record<string, unknown>) =>
        logDelivery(c, deliveryData.delivery_id, message, { attemptCount, ...extra })

      if (forAttempt !== undefined && forAttempt <= attemptCount) {
        logRetry('Webhook delivery retry is already scheduled for later, skipping stale duplicate', { forAttempt })
        return c.json(BRES)
      }

      if (deliveryData.rescheduled === true) {
        if (forAttempt !== undefined && forAttempt > attemptCount) {
          logRetry('Rescheduled webhook delivery arrived before retry due time, deferring via queue retry', { forAttempt, retryDelaySeconds })
          return quickError(500, 'webhook_delivery_retry_not_due', 'Rescheduled webhook delivery retry is not due yet')
        }
        logRetry('Rescheduled webhook delivery is no longer actionable, skipping')
        return c.json(BRES)
      }

      // Untagged message (e.g. legacy old-worker immediate fallback during rollout
      // or an early duplicate of the original attempt-1 message) or a non-rescheduled
      // future-attempt message arriving before next_retry_at: re-enqueue ONCE as a
      // delayed message for the next attempt so a legacy immediate fallback is never
      // lost, while marking rescheduled: true to prevent any re-enqueue loop.
      const nextAttempt = attemptCount + 1
      await queueWebhookDeliveryWithDelay(
        c,
        deliveryData.delivery_id,
        deliveryData.webhook_id,
        deliveryData.url,
        deliveryData.payload,
        retryDelaySeconds,
        {
          for_attempt: nextAttempt,
          rescheduled: true,
        },
      )

      logRetry('Rescheduled early webhook delivery message for scheduled retry time', { nextAttempt, retryDelaySeconds })
      return c.json(BRES)
    }
  }
}

function buildPostHttpPlan(
  deliveryData: DeliveryMessage,
  deliveryMaxAttempts: number,
  attemptCount: number,
  result: Awaited<ReturnType<typeof deliverWebhook>>,
): PostHttpPlan {
  if (result.success) {
    return {
      outcome: { kind: 'success' },
      staleMessage: 'Webhook delivery attempt superseded before finalization, skipping',
      appliedMessage: 'Webhook delivered successfully',
      extraFields: { status: result.status, duration: result.duration },
    }
  }

  // 410 Gone is an explicit opt-out: disable the endpoint and stop retrying.
  if (result.status === 410) {
    return {
      outcome: { kind: 'disable', webhookId: deliveryData.webhook_id },
      staleMessage: 'Webhook delivery attempt superseded before 410 disable, skipping',
      appliedMessage: 'Webhook endpoint disabled after 410 Gone response',
      extraFields: { webhookId: deliveryData.webhook_id },
    }
  }

  // Handle failure
  // HARD RULE: never more than WEBHOOK_MAX_ATTEMPTS (matches MAX_QUEUE_READS).
  const maxAttempts = getEffectiveWebhookMaxAttempts(deliveryMaxAttempts)
  if (attemptCount < maxAttempts) {
    const retryDelaySeconds = getWebhookRetryDelaySeconds(attemptCount, result.retryAfter, result.status ?? null)
    return {
      outcome: {
        kind: 'retry',
        retryDelaySeconds,
        webhookId: deliveryData.webhook_id,
        url: deliveryData.url,
        payload: deliveryData.payload,
      },
      staleMessage: 'Webhook delivery attempt superseded before retry scheduling, skipping',
      appliedMessage: 'Scheduling webhook retry',
      extraFields: { attemptCount, maxAttempts, retryDelaySeconds },
    }
  }

  return {
    outcome: result.leaseSkipped ? { kind: 'not_dispatched' } : { kind: 'disable', webhookId: deliveryData.webhook_id },
    staleMessage: 'Webhook delivery attempt superseded before terminal failure, skipping',
    appliedMessage: 'Webhook delivery permanently failed',
    extraFields: { attemptCount, maxAttempts },
    notifyTerminal: true,
  }
}

async function sendTerminalFailureNotification(
  c: DeliveryContext,
  deliveryData: DeliveryMessage,
  webhook: PreparedWebhookInfo,
  attemptCount: number,
  sanitizedResponseBody: string,
): Promise<void> {
  // Send failure notification via Bento (webhook already fetched above).
  // Keep notification best-effort so a Bento blip never triggers a retry
  // after the terminal delivery failure has committed.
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

    logDelivery(c, undefined, 'Sent webhook failure notification', {
      webhookId: webhook.id,
      webhookName: webhook.name,
      orgId: webhook.org_id,
    })
  }
  catch (notifError) {
    logDelivery(
      c,
      deliveryData.delivery_id,
      'Error sending webhook failure notification',
      { webhookId: webhook.id, error: serializeError(notifError) },
      true,
    )
  }
  finally {
    if (pgClient)
      closeClient(c, pgClient)
  }
}

function unwrapDelivery(body: Partial<DeliveryMessage> & { payload?: DeliveryMessage }): DeliveryMessage {
  // queue_consumer posts the queue payload directly, while direct trigger calls may
  // still send the full pgmq envelope. Only unwrap when the delivery envelope is
  // not already present on the body.
  return body?.delivery_id && body?.webhook_id && (body?.url || body.expire_attempt !== undefined)
    ? body as DeliveryMessage
    : (body?.payload ?? body as DeliveryMessage)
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

    const deliveryData = unwrapDelivery(body)
    const urlInfo = getWebhookLogUrlMetadata(typeof deliveryData?.url === 'string' ? deliveryData.url : '')

    logDelivery(c, deliveryData.delivery_id, 'Webhook delivery handler received', {
      webhookId: deliveryData.webhook_id,
      urlInfo,
    })

    if (!deliveryData.delivery_id || !deliveryData.webhook_id || (!deliveryData.url && deliveryData.expire_attempt === undefined) || !deliveryData.payload) {
      logDelivery(
        c,
        undefined,
        'Invalid delivery data',
        {
          hasDeliveryId: Boolean(deliveryData.delivery_id),
          hasWebhookId: Boolean(deliveryData.webhook_id),
          hasUrl: Boolean(deliveryData.url),
          hasPayload: Boolean(deliveryData.payload),
          urlInfo,
        },
        true,
      )
      return c.json(BRES)
    }

    // Pre-HTTP (1 PG connection, closed before outbound HTTP fetch)
    const allowLegacyFailedRetry = typeof deliveryData.for_attempt !== 'number' && deliveryData.rescheduled !== true
    const readCount = c.req.header('x-capgo-queue-read-count')
    const finalRead = c.req.header('x-capgo-queue-name') === 'webhook_delivery'
      && readCount && readCount === c.req.header('x-capgo-queue-max-reads')
    const prepared = await prepareWebhookDeliveryAttempt(
      c,
      deliveryData.delivery_id,
      deliveryData.webhook_id,
      {
        allowLegacyFailedRetry,
        forAttempt: deliveryData.for_attempt,
        expireAttempt: deliveryData.expire_attempt,
        leaseDeadline: deliveryData.lease_deadline,
        finalRead: finalRead ? deliveryData.payload : undefined,
      },
    )
    if (prepared.kind !== 'ready')
      return await handleNonReadyAttempt(c, deliveryData, prepared)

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
      {
        mcpSubscriptionId: webhook.source === 'mcp' ? deliveryData.webhook_id : undefined,
        leaseDeadline: prepared.leaseDeadline,
      },
    )

    const responseStatus = result.status || null
    const sanitizedResponseBody = result.body ? sanitizePostgresText(result.body) : ''
    const responseBody = sanitizedResponseBody || null
    const durationMs = result.duration || 0

    const finalizeAndLog = async (
      outcome: WebhookDeliveryPostHttpOutcome,
      staleMessage: string,
      appliedMessage: string,
      extraFields: Record<string, unknown>,
    ): Promise<boolean> => {
      const completion = await completeWebhookDelivery(c, {
        leaseDeadline: prepared.leaseDeadline,
        deliveryId: deliveryData.delivery_id,
        attemptCount,
        responseStatus,
        responseBody,
        durationMs,
        outcome,
      })
      if (completion === 'stale') {
        logDelivery(c, deliveryData.delivery_id, staleMessage, { attemptCount })
        return false
      }
      logDelivery(c, deliveryData.delivery_id, appliedMessage, extraFields)
      return true
    }

    const plan = buildPostHttpPlan(deliveryData, delivery.max_attempts, attemptCount, result)
    const applied = await finalizeAndLog(
      plan.outcome,
      plan.staleMessage,
      plan.appliedMessage,
      plan.extraFields,
    )
    if (applied && plan.notifyTerminal)
      await sendTerminalFailureNotification(c, deliveryData, webhook, attemptCount, sanitizedResponseBody)

    return c.json(BRES)
  }
  catch (error) {
    if (error instanceof HTTPException)
      throw error
    logDelivery(c, undefined, 'Webhook delivery handler error', { error: serializeError(error) }, true)
    return quickError(500, 'webhook_delivery_failed', 'Webhook delivery handler error', {}, error)
  }
})
