import type { Context } from 'hono'
import type { AuthInfo, MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { WebhookDeliveryPayload } from '../../utils/webhook.ts'
import { z } from 'zod'
import { integerLikeSchema, safeParseSchema } from '../../utils/schema_validation.ts'
import { simpleError } from '../../utils/hono.ts'
import { closeClient, getPgClient } from '../../utils/pg.ts'
import {
  getDeliveryById,
  getWebhookById,
  getWebhookLogUrlMetadata,
  getWebhookPublicUrlValidationError,
  queueWebhookDelivery,
} from '../../utils/webhook.ts'
import { webhookById } from '../../utils/webhook_lookups.ts'
import {
  countWebhookDeliveries,
  countWebhookDeliveriesByStatus,
  listWebhookDeliveries,
  listWebhookDeliveriesByStatus,
  resetFailedWebhookDelivery,
  rollbackWebhookDeliveryToFailed,
} from '../queries.generated.ts'
import { checkWebhookPermissionV2 } from './index.ts'

const nonNegativePageSchema = integerLikeSchema.refine(
  value => Number.isSafeInteger(value) && value >= 0,
  { message: 'Page must be a non-negative integer' },
)

const getDeliveriesSchema = z.object({
  orgId: z.string(),
  webhookId: z.string(),
  page: nonNegativePageSchema.optional(),
  status: z.string().optional(),
})

const retryDeliverySchema = z.object({
  orgId: z.string(),
  deliveryId: z.string(),
})

const DELIVERIES_PER_PAGE = 50

export async function getDeliveries(c: Context<MiddlewareKeyVariables>, bodyRaw: unknown, auth: AuthInfo): Promise<Response> {
  const bodyParsed = safeParseSchema(getDeliveriesSchema, bodyRaw)
  if (!bodyParsed.success) {
    throw simpleError('invalid_body', 'Invalid body', { error: bodyParsed.error })
  }
  const body = bodyParsed.data

  await checkWebhookPermissionV2(c, body.orgId, auth)

  // Direct RLS access to webhook tables is intentionally denied; use service-role only after explicit permission checks.
  const pg = await getPgClient(c)
  try {
    // Verify webhook belongs to org
    const webhook = await Promise.resolve()
      .then(() => webhookById(body.webhookId).run(pg))
      .then(rows => rows[0] ?? null)
      .catch(() => null)

    if (!webhook) {
      throw simpleError('webhook_not_found', 'Webhook not found', { webhookId: body.webhookId })
    }

    if (webhook.org_id !== body.orgId) {
      throw simpleError('no_permission', 'Webhook does not belong to this organization', { webhookId: body.webhookId })
    }

    // Build query
    const page = body.page ?? 0
    const from = page * DELIVERIES_PER_PAGE

    let rows: Record<string, unknown>[]
    try {
      const rawRows = body.status
        ? await listWebhookDeliveriesByStatus.run(pg, {
            webhookId: body.webhookId,
            status: body.status,
            limit: DELIVERIES_PER_PAGE + 1,
            offset: from,
          })
        : await listWebhookDeliveries.run(pg, {
            webhookId: body.webhookId,
            limit: DELIVERIES_PER_PAGE + 1,
            offset: from,
          })
      rows = rawRows.map(row => ({
        ...row,
        audit_log_id: row.audit_log_id === null ? null : Number(row.audit_log_id),
      }))
    }
    catch (error) {
      throw simpleError('cannot_get_deliveries', 'Cannot get deliveries', { error })
    }

    const hasMoreFromQuery = rows.length > DELIVERIES_PER_PAGE
    const deliveries = rows.slice(0, DELIVERIES_PER_PAGE)

    // Get total count for pagination (include status filter)
    const count = await (body.status
      ? countWebhookDeliveriesByStatus.run(pg, { webhookId: body.webhookId, status: body.status })
      : countWebhookDeliveries.run(pg, { webhookId: body.webhookId }))
      .then(row => row.count ?? null)
      .catch(() => null)

    const nextPageStart = (page + 1) * DELIVERIES_PER_PAGE
    const isEmptyOutOfRangePage = page > 0 && deliveries.length === 0
    let totalCount: number | null
    if (count !== null) {
      totalCount = count
    }
    else if (isEmptyOutOfRangePage) {
      totalCount = null
    }
    else {
      totalCount = from + deliveries.length + (hasMoreFromQuery ? 1 : 0)
    }
    const totalIsEstimated = count === null && hasMoreFromQuery
    const hasMore = count === null ? hasMoreFromQuery : nextPageStart < count

    return c.json({
      deliveries,
      pagination: {
        page,
        per_page: DELIVERIES_PER_PAGE,
        total: totalCount,
        total_is_estimated: totalIsEstimated,
        has_more: hasMore,
      },
    })
  }
  finally {
    closeClient(c, pg)
  }
}

export async function retryDelivery(c: Context<MiddlewareKeyVariables>, bodyRaw: unknown, auth: AuthInfo): Promise<Response> {
  const bodyParsed = safeParseSchema(retryDeliverySchema, bodyRaw)
  if (!bodyParsed.success) {
    throw simpleError('invalid_body', 'Invalid body', { error: bodyParsed.error })
  }
  const body = bodyParsed.data

  await checkWebhookPermissionV2(c, body.orgId, auth)

  // Get delivery
  const delivery = await getDeliveryById(c, body.deliveryId)
  if (!delivery) {
    throw simpleError('delivery_not_found', 'Delivery not found', { deliveryId: body.deliveryId })
  }

  if (delivery.org_id !== body.orgId) {
    throw simpleError('no_permission', 'Delivery does not belong to this organization', { deliveryId: body.deliveryId })
  }

  // Can only retry failed deliveries. Pending deliveries are already queued or in flight.
  if (delivery.status !== 'failed') {
    throw simpleError('delivery_not_failed', 'Only failed deliveries can be retried', {
      deliveryId: body.deliveryId,
      status: delivery.status,
    })
  }

  // Get webhook for URL
  const webhook = await getWebhookById(c, delivery.webhook_id)
  if (!webhook) {
    throw simpleError('webhook_not_found', 'Associated webhook not found')
  }

  if (!webhook.enabled) {
    throw simpleError('webhook_disabled', 'Webhook is disabled')
  }

  const urlError = await getWebhookPublicUrlValidationError(c, webhook.url)
  if (urlError)
    throw simpleError('invalid_url', urlError, { urlInfo: getWebhookLogUrlMetadata(webhook.url) })

  // Reset delivery status atomically so concurrent retries cannot double-enqueue.
  const pg = await getPgClient(c)
  let updatedCount = 0
  try {
    const reset = await resetFailedWebhookDelivery.run(pg, {
      deliveryId: body.deliveryId,
      orgId: body.orgId,
    })
    updatedCount = reset ? 1 : 0
  }
  catch (updateError) {
    throw simpleError('cannot_reset_delivery', 'Cannot reset delivery for retry', {
      deliveryId: body.deliveryId,
      error: updateError,
    })
  }
  finally {
    closeClient(c, pg)
  }

  if (updatedCount === 0) {
    throw simpleError('delivery_not_failed', 'Only failed deliveries can be retried', {
      deliveryId: body.deliveryId,
    })
  }

  // Queue for immediate delivery; roll back to failed if queueing throws so the row is not wedged in pending.
  try {
    await queueWebhookDelivery(
      c,
      delivery.id,
      webhook.id,
      webhook.url,
      delivery.request_payload as WebhookDeliveryPayload,
    )
  }
  catch (queueError) {
    const rollbackPg = await getPgClient(c).catch(() => null)
    if (rollbackPg) {
      try {
        await rollbackWebhookDeliveryToFailed.run(rollbackPg, {
          deliveryId: body.deliveryId,
          orgId: body.orgId,
          attemptCount: delivery.attempt_count,
          responseStatus: delivery.response_status ?? null,
          responseBody: delivery.response_body ?? null,
          completedAt: delivery.completed_at ?? null,
          durationMs: delivery.duration_ms ?? null,
          nextRetryAt: delivery.next_retry_at ?? null,
        })
      }
      catch {
        // Best-effort rollback; preserve the original queue error.
      }
      finally {
        closeClient(c, rollbackPg)
      }
    }
    throw queueError
  }

  return c.json({
    status: 'Delivery queued for retry',
    deliveryId: body.deliveryId,
  })
}
