import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const migration = new URL('../backend/migrations/20261230201500_webhook_expiry_ack.sql', import.meta.url)
const deliveryId = '00000000-0000-4000-8000-000000000001'
const webhookId = '00000000-0000-4000-8000-000000000002'
const deadline = '2020-01-01 00:00:00.123456+00'

describe('webhook expiry acknowledgement during worker rollback', () => {
  let db: PGlite

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(`
      CREATE SCHEMA private;
      CREATE SCHEMA pgmq;
      CREATE TABLE pgmq.q_webhook_delivery (message jsonb, headers jsonb);
      CREATE TABLE public.webhook_deliveries (
        id uuid PRIMARY KEY, webhook_id uuid, status text, attempt_count integer,
        completed_at timestamptz, next_retry_at timestamptz, duration_ms integer,
        response_status integer, response_body text, response_headers jsonb
      );
    `)
    await db.exec(readFileSync(migration, 'utf8'))
  })

  afterAll(async () => db.close())

  it('only closes the matching expired lease when a legacy worker deletes the message', async () => {
    await db.query(`INSERT INTO public.webhook_deliveries
      (id, webhook_id, status, attempt_count, next_retry_at, duration_ms)
      VALUES ($1, $2, 'pending', 1, $3, 10)`, [deliveryId, webhookId, deadline])

    async function acknowledge(fields: Record<string, unknown>) {
      const payload = { delivery_id: deliveryId, webhook_id: webhookId, ...fields }
      const headers = fields.expire_attempt ? { webhook_expiry: true } : null
      await db.query('INSERT INTO pgmq.q_webhook_delivery VALUES ($1, $2)', [JSON.stringify({ function_name: 'webhook_delivery', payload }), headers])
      // pgmq.delete removes the source row even if the worker skipped the body.
      await db.exec('DELETE FROM pgmq.q_webhook_delivery')
      return (await db.query('SELECT status, duration_ms FROM public.webhook_deliveries')).rows[0]
    }

    const expiry = { expire_attempt: 1, lease_deadline: deadline }
    for (const fields of [
      { url: 'https://example.com' },
      { ...expiry, delivery_id: 'invalid' },
      { ...expiry, expire_attempt: 2 },
      { ...expiry, lease_deadline: '2020-01-01 00:00:00.123455+00' },
    ]) {
      expect(await acknowledge(fields)).toEqual({ status: 'pending', duration_ms: 10 })
    }
    expect(await acknowledge(expiry)).toEqual({ status: 'failed', duration_ms: null })
    expect(await acknowledge(expiry)).toEqual({ status: 'failed', duration_ms: null })
  })
})
