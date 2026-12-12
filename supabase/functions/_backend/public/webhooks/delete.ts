import type { ReyloRows } from '../../reylo.generated.ts'
import type { Context } from 'hono'
import type { AuthInfo, MiddlewareKeyVariables } from '../../utils/hono.ts'
import { z } from 'zod'
import { getErrorCode } from '../../utils/errors.ts'
import { quickError, simpleError } from '../../utils/hono.ts'
import { closeClient, getPgClient } from '../../utils/pg.ts'
import { safeParseSchema } from '../../utils/schema_validation.ts'
import { checkWebhookPermissionV2 } from './index.ts'

const bodySchema = z.object({
  orgId: z.string().trim().min(1),
  webhookId: z.string().trim().min(1),
})

export async function deleteWebhook(c: Context<MiddlewareKeyVariables>, bodyRaw: unknown, auth: AuthInfo): Promise<Response> {
  const bodyParsed = safeParseSchema(bodySchema, bodyRaw)
  if (!bodyParsed.success) {
    throw simpleError('invalid_body', 'Invalid body', { error: bodyParsed.error })
  }
  const body = bodyParsed.data

  await checkWebhookPermissionV2(c, body.orgId, auth)

  const pg = await getPgClient(c)
  try {
    // Atomic scoped delete: avoids stale Hyperdrive SELECT reads and cross-org races.
    let deleted: { id: string } | undefined
    try {
      const result = await pg.query<ReyloRows['deleteWebhook']>(
        'DELETE FROM public.webhooks WHERE id = $1 AND org_id = $2 RETURNING id',
        [body.webhookId, body.orgId],
      )
      deleted = result.rows[0]
    }
    catch (error) {
      if (getErrorCode(error) === '22P02') {
        throw simpleError('webhook_not_found', 'Webhook not found', { webhookId: body.webhookId })
      }
      throw quickError(500, 'cannot_delete_webhook', 'Cannot delete webhook', { webhookId: body.webhookId }, error)
    }

    if (!deleted) {
      throw simpleError('webhook_not_found', 'Webhook not found', { webhookId: body.webhookId })
    }
  }
  finally {
    await closeClient(c, pg)
  }

  return c.json({
    status: 'Webhook deleted',
    webhookId: body.webhookId,
  })
}
