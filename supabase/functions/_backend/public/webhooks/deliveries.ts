import type { ReyloRows } from '../../reylo.generated.ts'
import type { Context } from 'hono'
import type { AuthInfo, MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { WebhookDeliveryPayload } from '../../utils/webhook.ts'
import { z } from 'zod'
import { integerLikeSchema, safeParseSchema } from '../../utils/schema_validation.ts'
import { simpleError } from '../../utils/hono.ts'
import { closeClient, getPgClient } from '../../utils/pg.ts'
import { queryJson, queryJsonOne } from '../../utils/pg_rls.ts'
import {
  getDeliveryById,
  getWebhookById,
  getWebhookLogUrlMetadata,
  getWebhookPublicUrlValidationError,
  queueWebhookDelivery,
} from '../../utils/webhook.ts'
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
    const webhook = await pg.query<ReyloRows['getDeliveries.webhook']>('SELECT id, org_id FROM public.webhooks WHERE id = $1', [body.webhookId])
      .then(result => result.rows[0] ?? null)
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

    // Apply status filter before ordering and pagination
    const where = body.status ? 'webhook_id = $1 AND status = $2' : 'webhook_id = $1'
    const filterParams: unknown[] = body.status ? [body.webhookId, body.status] : [body.webhookId]

    let rows: unknown[]
    try {
      rows = await queryJson(
        pg,
        `SELECT * FROM public.webhook_deliveries WHERE ${where} ORDER BY created_at DESC LIMIT $${filterParams.length + 1} OFFSET $${filterParams.length + 2}`,
        [...filterParams, DELIVERIES_PER_PAGE + 1, from],
      )
    }
    catch (error) {
      throw simpleError('cannot_get_deliveries', 'Cannot get deliveries', { error })
    }

    const hasMoreFromQuery = rows.length > DELIVERIES_PER_PAGE
    const deliveries = rows.slice(0, DELIVERIES_PER_PAGE)

    // Get total count for pagination (include status filter)
    const count = await queryJsonOne<{ count: number }>(pg, `SELECT count(*)::int AS count FROM public.webhook_deliveries WHERE ${where}`, filterParams)
      .then(row => row?.count ?? null)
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
    const result = await pg.query<ReyloRows['retryDelivery']>(
      `UPDATE public.webhook_deliveries
       SET status = 'pending', attempt_count = 0, response_status = NULL, response_body = NULL, completed_at = NULL, duration_ms = NULL, next_retry_at = NULL
       WHERE id = $1 AND org_id = $2 AND status = 'failed'
       RETURNING id`,
      [body.deliveryId, body.orgId],
    )
    updatedCount = result.rowCount ?? result.rows.length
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
        await rollbackPg.query(
          `UPDATE public.webhook_deliveries
           SET status = 'failed', attempt_count = $3, response_status = $4, response_body = $5, completed_at = $6, duration_ms = $7, next_retry_at = $8
           WHERE id = $1 AND org_id = $2 AND status = 'pending'`,
          [
            body.deliveryId,
            body.orgId,
            delivery.attempt_count,
            delivery.response_status,
            delivery.response_body,
            delivery.completed_at,
            delivery.duration_ms,
            delivery.next_retry_at,
          ],
        )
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
