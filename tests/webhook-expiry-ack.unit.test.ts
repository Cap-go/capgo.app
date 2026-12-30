import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const migration = new URL('../backend/migrations/20261230201500_webhook_expiry_ack.sql', import.meta.url)
// Bind the production claim SQL directly in PGlite without the pg driver.
const claimTemplate = readFileSync(new URL('../backend/functions/_backend/utils/queries/webhook/increment_webhook_delivery_attempt_count.sql', import.meta.url), 'utf8')
  .replaceAll(':claimLeaseSeconds', '30')
  .replaceAll(':deliveryId', '$1')
  .replaceAll(':forAttempt::nullable(int4)', '$2::int4')
  .replaceAll(':messageId::nullable(text)', '$3::text')
const claimSql = claimTemplate.replaceAll(':allowLegacyFailedRetry', 'false')
const legacyClaimSql = claimTemplate.replaceAll(':allowLegacyFailedRetry', 'true')
const reconcileSql = readFileSync(new URL('../backend/functions/_backend/utils/queries/webhook/reconcile_stranded_webhook_delivery.sql', import.meta.url), 'utf8')
  .replaceAll(':deliveryId', '$1')
  .replaceAll(':effectiveMaxAttempts', '5')
  .replaceAll(':forAttempt::nullable(int4)', 'NULL::int4')
  .replaceAll(':maxRetryDelaySeconds', '7200')
  .replaceAll(':messageId::nullable(text)', 'NULL::text')
const expireSql = readFileSync(new URL('../backend/functions/_backend/utils/queries/webhook/expire_webhook_delivery_claim.sql', import.meta.url), 'utf8')
  .replaceAll(':deliveryId', '$1')
  .replaceAll(':webhookId', '$2')
  .replaceAll(':attemptCount', '$3')
  .replaceAll(':leaseDeadline', '$4')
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
      CREATE TABLE pgmq.q_webhook_delivery (msg_id bigint GENERATED ALWAYS AS IDENTITY, message jsonb, headers jsonb, read_ct integer DEFAULT 1, vt timestamptz DEFAULT now(), enqueued_at timestamptz DEFAULT now());
      CREATE FUNCTION pgmq.send(text, jsonb, jsonb, integer) RETURNS bigint
      LANGUAGE sql SET search_path = '' AS $$
        INSERT INTO pgmq.q_webhook_delivery (message, headers, vt, read_ct)
        VALUES ($2, $3, now() + make_interval(secs => $4), 0) RETURNING msg_id
      $$;
      CREATE TABLE public.webhooks (id uuid PRIMARY KEY, enabled boolean);
      CREATE TABLE public.webhook_deliveries (
        max_attempts integer DEFAULT 5, event_type text,
        id uuid PRIMARY KEY, webhook_id uuid, status text, attempt_count integer,
        completed_at timestamptz, next_retry_at timestamptz, duration_ms integer,
        response_status integer, response_body text, response_headers jsonb
      );
    `)
    await db.exec(readFileSync(migration, 'utf8'))
  })

  afterAll(async () => db.close())

  it.each(['claim', 'interrupted', 'completed'])('keeps only the current attempt response on %s', async (phase) => {
    await db.exec('TRUNCATE public.webhook_deliveries, pgmq.q_webhook_delivery')
    await db.query(`INSERT INTO public.webhook_deliveries
      (id, webhook_id, status, attempt_count, completed_at, next_retry_at, response_status, response_body, response_headers, duration_ms)
      VALUES ($1, $2, 'pending', $3, CASE WHEN $4 THEN NULL ELSE now() END, now() - interval '1 minute', 503, 'unavailable', '{"x-test":"old"}', 42)`,
    [deliveryId, webhookId, phase === 'claim' ? 4 : 5, phase === 'interrupted'])
    if (phase === 'claim')
      await db.query(claimSql, [deliveryId, 5, null])
    else
      await db.query(reconcileSql, [deliveryId])
    const result = await db.query('SELECT status, attempt_count, response_status, response_body, response_headers, duration_ms FROM public.webhook_deliveries')
    const recorded = phase === 'completed'
    expect(result.rows).toEqual([{
      status: phase === 'claim' ? 'pending' : 'failed',
      attempt_count: 5,
      response_status: recorded ? 503 : null,
      response_body: recorded ? 'unavailable' : null,
      response_headers: recorded ? { 'x-test': 'old' } : null,
      duration_ms: recorded ? 42 : null,
    }])
  })

  it('starts the lease at claim time even in a delayed final-read transaction', async () => {
    await db.exec('TRUNCATE public.webhook_deliveries, pgmq.q_webhook_delivery')
    await db.query("INSERT INTO public.webhook_deliveries (id, webhook_id, status, attempt_count) VALUES ($1, $2, 'pending', 0)", [deliveryId, webhookId])
    await db.exec('BEGIN')
    try {
      await new Promise(resolve => setTimeout(resolve, 100))
      await db.exec('CREATE TEMP TABLE before_claim AS SELECT clock_timestamp() AS started')
      const claim = await db.query(claimSql, [deliveryId, null, null])
      expect(claim.rows).toMatchObject([{ attempt_count: 1 }])
      const result = await db.query(`SELECT next_retry_at >= started + interval '30 seconds' AS full_lease
        FROM public.webhook_deliveries CROSS JOIN before_claim`)
      expect(result.rows).toEqual([{ full_lease: true }])
    }
    finally {
      await db.exec('ROLLBACK')
    }
  })

  it('only closes the matching expired lease when a legacy worker deletes the message', async () => {
    await db.exec('TRUNCATE public.webhook_deliveries')
    await db.query(`INSERT INTO public.webhook_deliveries
      (id, webhook_id, status, attempt_count, next_retry_at, duration_ms)
      VALUES ($1, $2, 'pending', 1, $3, 10)`, [deliveryId, webhookId, deadline])

    async function acknowledge(fields: Record<string, unknown>) {
      const payload = { delivery_id: deliveryId, webhook_id: webhookId, ...fields }
      const headers = fields.expire_attempt ? { webhook_expiry: true } : null
      await db.query('INSERT INTO pgmq.q_webhook_delivery (message, headers) VALUES ($1, $2)', [JSON.stringify({ function_name: 'webhook_delivery', payload }), headers])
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

  it.each(['worker', 'ack'])('protects a hidden retry during %s expiry without extending exhausted budgets', async (path) => {
    await db.exec('TRUNCATE public.webhook_deliveries, pgmq.q_webhook_delivery')
    const ids = { delivery_id: deliveryId, webhook_id: webhookId }
    const source = JSON.stringify({ function_name: 'webhook_delivery', payload: { ...ids, url: 'https://example.com', for_attempt: 2 } })
    const expire = async () => {
      if (path === 'worker') {
        await db.query(expireSql, [deliveryId, webhookId, 2, deadline])
        return
      }
      const payload = { ...ids, expire_attempt: 2, lease_deadline: deadline }
      await db.query(`INSERT INTO pgmq.q_webhook_delivery (message, headers) VALUES ($1, '{"webhook_expiry":true}')`, [
        JSON.stringify({ function_name: 'webhook_delivery', payload }),
      ])
      await db.exec("DELETE FROM pgmq.q_webhook_delivery WHERE headers ? 'webhook_expiry'")
    }
    await db.query(`INSERT INTO public.webhook_deliveries (id, webhook_id, status, attempt_count, next_retry_at)
      VALUES ($1, $2, 'pending', 2, $3)`, [deliveryId, webhookId, deadline])
    await db.query(`INSERT INTO pgmq.q_webhook_delivery (message, read_ct, vt)
      VALUES ($1, 5, now() + interval '90 seconds'), ($1, 4, now() + interval '90 seconds')`, [source])
    await db.exec(`UPDATE pgmq.q_webhook_delivery SET headers = jsonb_build_object(
      'webhook_claim_attempt', 2, 'webhook_claim_deadline', (SELECT next_retry_at::text FROM public.webhook_deliveries)
    ) WHERE read_ct = 5`)
    await expire()
    const status = async () => (await db.query('SELECT status FROM public.webhook_deliveries')).rows[0]
    expect(await status()).toEqual({ status: 'pending' })
    // pgmq increments read_ct before dispatch. Expiry races the new handler.
    const sibling = await db.query<{ msg_id: bigint }>('UPDATE pgmq.q_webhook_delivery SET read_ct = 5 WHERE read_ct = 4 RETURNING msg_id')
    await expire()
    expect(await status()).toEqual({ status: 'pending' })
    await db.exec('BEGIN')
    const claimed = await db.query(claimSql, [deliveryId, 2, String(sibling.rows[0].msg_id)])
    await db.exec('ROLLBACK')
    expect(claimed.rows).toMatchObject([{ attempt_count: 3 }])
    await db.query('DELETE FROM pgmq.q_webhook_delivery WHERE msg_id = $1', [sibling.rows[0].msg_id])
    await expire()
    expect(await status()).toEqual({ status: 'failed' })
    await db.exec('DELETE FROM pgmq.q_webhook_delivery')
  })

  it.each([
    { reads: 0, prior: 1, tag: 2, completed: true },
    { reads: 5, prior: 1, tag: 2, completed: true },
    { reads: 1, prior: 1, tag: undefined, completed: true },
    { reads: 0, prior: 2, tag: 2, completed: false },
    { reads: 1, prior: 2, tag: 1, completed: false },
  ])('preserves a recoverable source with tag $tag after $prior attempts (read count $reads)', async ({ reads, prior, tag, completed }) => {
    await db.exec('TRUNCATE public.webhook_deliveries, pgmq.q_webhook_delivery')
    await db.query(`INSERT INTO public.webhook_deliveries
      (id, webhook_id, status, attempt_count, completed_at, next_retry_at)
      VALUES ($1, $2, 'pending', $3, CASE WHEN $4 THEN now() - interval '1 minute' END, $5)`, [deliveryId, webhookId, prior, completed, deadline])
    const payload = { delivery_id: deliveryId, webhook_id: webhookId, url: 'https://example.com', for_attempt: tag }
    const source = JSON.stringify({ function_name: 'webhook_delivery', payload: { ...payload, for_attempt: tag ?? prior + 1 } })
    const message = JSON.stringify({ function_name: 'webhook_delivery', payload })
    const { rows } = await db.query<{ msg_id: bigint }>(`INSERT INTO pgmq.q_webhook_delivery (message, read_ct, headers)
      SELECT $1::jsonb, 6, jsonb_build_object('webhook_claim_attempt', attempt_count, 'webhook_claim_deadline', next_retry_at::text)
      FROM public.webhook_deliveries RETURNING msg_id`, [source])
    const sibling = await db.query<{ msg_id: bigint }>("INSERT INTO pgmq.q_webhook_delivery (message, read_ct, enqueued_at) VALUES ($1, $2, now() - interval '1 hour') RETURNING msg_id", [message, reads])
    await db.query('DELETE FROM pgmq.q_webhook_delivery WHERE msg_id = $1', [rows[0].msg_id])
    const claimed = await db.query(claimSql, [deliveryId, tag ?? null, String(sibling.rows[0].msg_id)])
    expect(claimed.rows).toMatchObject([{ attempt_count: prior + 1 }])
    await db.exec('DELETE FROM pgmq.q_webhook_delivery')
  })

  it.each([1, 3, 'invalid'])('ignores an ineligible sibling tag %s for a completed attempt', async (tag) => {
    await db.exec('TRUNCATE public.webhook_deliveries, pgmq.q_webhook_delivery')
    await db.query(`INSERT INTO public.webhook_deliveries
      (id, webhook_id, status, attempt_count, completed_at, next_retry_at)
      VALUES ($1, $2, 'pending', 1, now() - interval '1 minute', now() - interval '1 second')`, [deliveryId, webhookId])
    const message = (attempt: string | number) => JSON.stringify({
      function_name: 'webhook_delivery',
      payload: { delivery_id: deliveryId, webhook_id: webhookId, url: 'https://example.com', for_attempt: attempt },
    })
    await db.query('INSERT INTO pgmq.q_webhook_delivery (message, read_ct) VALUES ($1, 6), ($2, 0)', [message(2), message(tag)])
    await db.exec('DELETE FROM pgmq.q_webhook_delivery WHERE read_ct = 6')
    expect((await db.query('SELECT status FROM public.webhook_deliveries')).rows).toEqual([{ status: 'failed' }])
    await db.exec('DELETE FROM pgmq.q_webhook_delivery')
  })

  it.each([
    { tags: [2, null], completed: true },
    { tags: [null, 2], completed: true },
    { tags: [1, null], completed: false },
    { tags: [null, 1], completed: false },
  ])('settles only after both eligible sources exhaust their reads ($tags, completed=$completed)', async ({ tags, completed }) => {
    await db.exec('TRUNCATE public.webhook_deliveries, pgmq.q_webhook_delivery')
    await db.query(`INSERT INTO public.webhook_deliveries
      (id, webhook_id, status, attempt_count, completed_at, next_retry_at)
      VALUES ($1, $2, 'pending', 1, CASE WHEN $3 THEN now() - interval '1 minute' END, now() - interval '1 second')`, [deliveryId, webhookId, completed])
    const ids = []
    for (const tag of tags) {
      const payload = { delivery_id: deliveryId, webhook_id: webhookId, url: 'https://example.com', for_attempt: tag ?? undefined }
      const result = await db.query<{ msg_id: bigint }>(`INSERT INTO pgmq.q_webhook_delivery (message, read_ct, enqueued_at)
        VALUES ($1, 5, now() - interval '1 hour') RETURNING msg_id`, [JSON.stringify({ function_name: 'webhook_delivery', payload })])
      ids.push(result.rows[0].msg_id)
    }
    for (const [index, id] of ids.entries()) {
      await db.exec("BEGIN; ALTER TABLE pgmq.q_webhook_delivery ADD CONSTRAINT reject_expiry CHECK (NOT (headers ? 'webhook_expiry'))")
      const claim = await db.query(claimSql, [deliveryId, tags[index], null])
      expect(claim.rows).toMatchObject([{ attempt_count: 2 }])
      await expect(db.exec(`INSERT INTO pgmq.q_webhook_delivery (message, headers)
        VALUES ('{}', '{"webhook_expiry":true}')`)).rejects.toThrow(/reject_expiry/)
      await db.exec('ROLLBACK')
      await db.query('UPDATE pgmq.q_webhook_delivery SET read_ct = 6 WHERE msg_id = $1', [id])
      await db.query('DELETE FROM pgmq.q_webhook_delivery WHERE msg_id = $1', [id])
      expect((await db.query('SELECT status FROM public.webhook_deliveries')).rows).toEqual([{ status: index === 0 ? 'pending' : 'failed' }])
    }
  })

  it.each([
    { live: false, sibling: false, expected: 'failed' },
    { live: false, sibling: true, expected: 'pending' },
    { live: true, sibling: true, expected: 'pending' },
    { live: true, sibling: false, expected: 'pending' },
  ])('archives an early fallback with live=$live and sibling=$sibling', async ({ live, sibling, expected }) => {
    await db.exec('TRUNCATE public.webhook_deliveries, pgmq.q_webhook_delivery')
    await db.query(`INSERT INTO public.webhook_deliveries
      (id, webhook_id, status, attempt_count, completed_at, next_retry_at)
      VALUES ($1, $2, 'pending', 1, CASE WHEN $3 THEN NULL ELSE now() END, now() + interval '2 hours')`, [deliveryId, webhookId, live])
    const event = { event: 'app_versions.INSERT', event_id: 'event-1' }
    const payload = { delivery_id: deliveryId, webhook_id: webhookId, url: 'https://example.com', payload: { ...event, data: 'omitted' } }
    const message = JSON.stringify({ function_name: 'webhook_delivery', payload })
    await db.query('INSERT INTO pgmq.q_webhook_delivery (message, read_ct) VALUES ($1, 5)', [message])
    if (sibling) {
      await db.query('INSERT INTO pgmq.q_webhook_delivery (message, read_ct) VALUES ($1, 0)', [
        JSON.stringify({ function_name: 'webhook_delivery', payload: { ...payload, for_attempt: 2 } }),
      ])
    }
    // A replacement failure rolls back the source deletion on the final read.
    await db.exec('BEGIN; DELETE FROM pgmq.q_webhook_delivery WHERE read_ct = 5; ROLLBACK')
    if (live && !sibling) {
      await db.exec("BEGIN; ALTER TABLE pgmq.q_webhook_delivery ADD CONSTRAINT reject_expiry CHECK (NOT (headers ? 'webhook_expiry'))")
      await expect(db.exec('UPDATE pgmq.q_webhook_delivery SET read_ct = 6; DELETE FROM pgmq.q_webhook_delivery')).rejects.toThrow(/reject_expiry/)
      await db.exec('ROLLBACK')
      expect((await db.query('SELECT read_ct FROM pgmq.q_webhook_delivery')).rows).toEqual([{ read_ct: 5 }])
    }
    await db.exec('UPDATE pgmq.q_webhook_delivery SET read_ct = 6 WHERE read_ct = 5; DELETE FROM pgmq.q_webhook_delivery WHERE read_ct = 6')
    const result = await db.query('SELECT status, next_retry_at IS NULL AS cleared FROM public.webhook_deliveries')
    expect(result.rows).toEqual([{ status: expected, cleared: expected === 'failed' }])
    const expiry = await db.query<{ deadline: string }>(`SELECT message, vt > next_retry_at AS delayed, next_retry_at::text AS deadline
      FROM pgmq.q_webhook_delivery CROSS JOIN public.webhook_deliveries WHERE headers @> '{"webhook_expiry":true}'`)
    if (live && !sibling) {
      expect(expiry.rows).toEqual([{
        delayed: true,
        deadline: expect.any(String),
        message: {
          function_name: 'webhook_delivery',
          function_type: 'cloudflare',
          payload: { delivery_id: deliveryId, webhook_id: webhookId, expire_attempt: 1, lease_deadline: expiry.rows[0]?.deadline, payload: event },
        },
      }])
    }
    else {
      expect(expiry.rows).toHaveLength(0)
    }
    await db.exec('DELETE FROM pgmq.q_webhook_delivery')
  })

  it.each([0, 1])('settles a rolled-back fifth claim after %i prior attempts without taking another lease', async (prior) => {
    await db.exec('TRUNCATE public.webhook_deliveries')
    await db.query(`INSERT INTO public.webhook_deliveries
      (id, webhook_id, status, attempt_count) VALUES ($1, $2, 'pending', 0)`, [deliveryId, webhookId])
    if (prior)
      await db.query(`UPDATE public.webhook_deliveries SET attempt_count = 1, completed_at = $1, next_retry_at = now() - interval '1 second',
        event_type = 'app_versions.INSERT', response_status = 503, response_body = 'unavailable', response_headers = '{"retry-after":"60"}', duration_ms = 42`, [deadline])
    const payload = { delivery_id: deliveryId, webhook_id: webhookId, url: 'https://example.com' }
    await db.query('INSERT INTO pgmq.q_webhook_delivery (message, read_ct) VALUES ($1, 5)', [JSON.stringify({ function_name: 'webhook_delivery', payload })])
    await db.exec(`BEGIN;
      ALTER TABLE pgmq.q_webhook_delivery ADD CONSTRAINT reject_expiry CHECK (NOT (headers ? 'webhook_expiry'));
      UPDATE public.webhook_deliveries SET attempt_count = attempt_count + 1, completed_at = NULL, next_retry_at = now() + interval '30 seconds';
    `)
    await expect(db.exec(`INSERT INTO pgmq.q_webhook_delivery (message, headers)
      VALUES ('{}', '{"webhook_expiry":true}')`)).rejects.toThrow(/reject_expiry/)
    await db.exec('ROLLBACK')
    await db.exec(`DROP TABLE IF EXISTS archive; CREATE TEMP TABLE archive AS SELECT * FROM pgmq.q_webhook_delivery WITH NO DATA;
      UPDATE pgmq.q_webhook_delivery SET read_ct = 6;
      WITH archived AS (DELETE FROM pgmq.q_webhook_delivery RETURNING *)
      INSERT INTO archive SELECT * FROM archived;`)
    const status = async () => (await db.query('SELECT status FROM public.webhook_deliveries')).rows[0]
    expect(await status()).toEqual({ status: 'failed' })
    if (prior) {
      const result = await db.query(`SELECT completed_at = $1 AS original_time, response_status, response_body, response_headers, duration_ms
        FROM public.webhook_deliveries`, [deadline])
      expect(result.rows).toEqual([{
        original_time: true,
        response_status: 503,
        response_body: 'unavailable',
        response_headers: { 'retry-after': '60' },
        duration_ms: null,
      }])
      await db.query('INSERT INTO public.webhooks (id, enabled) VALUES ($1, true)', [webhookId])
      expect((await db.query(legacyClaimSql, [deliveryId, null, null])).rows).toEqual([])
      await db.exec('TRUNCATE public.webhooks')
    }
    await db.query("UPDATE public.webhook_deliveries SET status = 'pending', completed_at = NULL, attempt_count = 1, next_retry_at = $1", [deadline])
    // Keep an actual retry source queued while the exhausted duplicate is removed.
    await db.query('INSERT INTO pgmq.q_webhook_delivery (message, read_ct) VALUES ($1, 1)', [
      JSON.stringify({ function_name: 'webhook_delivery', payload: { ...payload, for_attempt: 2 } }),
    ])
    await db.exec('INSERT INTO pgmq.q_webhook_delivery OVERRIDING SYSTEM VALUE SELECT * FROM archive; DELETE FROM pgmq.q_webhook_delivery WHERE read_ct = 6')
    expect(await status()).toEqual({ status: 'pending' })
    await db.exec(`UPDATE public.webhook_deliveries SET completed_at = now() - interval '1 second', next_retry_at = now();
      UPDATE archive SET enqueued_at = now() - interval '1 hour';
      INSERT INTO pgmq.q_webhook_delivery OVERRIDING SYSTEM VALUE SELECT * FROM archive;
      DELETE FROM pgmq.q_webhook_delivery WHERE read_ct = 6;`)
    expect(await status()).toEqual({ status: 'pending' })
    await db.exec('DELETE FROM pgmq.q_webhook_delivery')
  })
})
