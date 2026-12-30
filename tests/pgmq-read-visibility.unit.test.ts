import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const previous = readFileSync(new URL('../backend/migrations/20261215180000_fix_cron_scheduler_and_stat_app_queue.sql', import.meta.url), 'utf8')
const patch = readFileSync(new URL('../backend/migrations/20261230062507_bound_pgmq_read_visibility.sql', import.meta.url), 'utf8')

describe('pgmq.read visibility bound', () => {
  let db: PGlite
  beforeAll(async () => {
    db = await PGlite.create()
  }, 30_000)

  // Install the real pre-migration function for each supported pgmq layout.
  async function installRead(headers: boolean, conditional: boolean) {
    await db.exec(`
      CREATE SCHEMA pgmq;
      CREATE TYPE pgmq.message_record AS (
        msg_id bigint, read_ct integer, enqueued_at timestamptz, vt timestamptz, message jsonb
        ${headers ? ', headers jsonb' : ''}
      );
      CREATE TABLE pgmq.q_cron_sync_sub OF pgmq.message_record (
        msg_id WITH OPTIONS PRIMARY KEY,
        read_ct WITH OPTIONS DEFAULT 0, enqueued_at WITH OPTIONS DEFAULT now()
      );
      CREATE FUNCTION pgmq.format_table_name(text, text) RETURNS text LANGUAGE sql
        SET search_path = '' AS $$ SELECT $2 || '_' || $1 $$;
      CREATE FUNCTION pgmq.read(queue_name text, vt integer, qty integer${conditional ? ', conditional jsonb' : ''})
        RETURNS SETOF pgmq.message_record LANGUAGE sql SET search_path = ''
        AS 'SELECT NULL::pgmq.message_record WHERE false';
      ${previous.slice(previous.lastIndexOf('DO $$'))}
      REVOKE EXECUTE ON FUNCTION pgmq.read FROM PUBLIC;
    `)
  }

  beforeEach(async () => {
    await db.exec('BEGIN')
  })
  afterEach(async () => {
    await db.exec('ROLLBACK')
  })
  afterAll(async () => db?.close?.())

  async function metadata() {
    const { rows } = await db.query<{ definition: string }>(`
      SELECT oid, proowner, proacl, proconfig, prosecdef, pg_catalog.pg_get_functiondef(oid) AS definition
      FROM pg_catalog.pg_proc WHERE pronamespace = 'pgmq'::regnamespace AND proname = 'read'
    `)
    expect(rows).toHaveLength(1)
    return rows[0]!
  }

  it.each([
    { headers: true, conditional: true },
    { headers: false, conditional: true },
    { headers: false, conditional: false },
  ])('preserves leases, ordering and privileges with %o', async ({ headers, conditional }) => {
    await installRead(headers, conditional)
    const before = await metadata()
    const definition = before.definition.replace('WHERE vt <= pg_catalog.clock_timestamp()', 'WHERE vt <= (SELECT pg_catalog.clock_timestamp())')
    expect(definition).not.toBe(before.definition)
    await db.exec(patch)
    await db.exec(patch)
    expect(await metadata()).toEqual({ ...before, definition })

    await db.exec(`
      INSERT INTO pgmq.q_cron_sync_sub (msg_id, vt, message) VALUES
        (1, now() + interval '1 day', '{"kind":"due"}'),
        (2, now() - interval '1 minute', '{"kind":"later"}'),
        (3, now() - interval '2 minutes', '{"kind":"first"}'),
        (4, now() - interval '2 minutes', '{"kind":"due"}');
    `)
    if (headers)
      await db.exec(`UPDATE pgmq.q_cron_sync_sub SET headers = '{"test":true}'`)

    const { rows } = await db.query(`
      SELECT message, read_ct, vt BETWEEN statement_timestamp() + interval '120 seconds'
        AND clock_timestamp() + interval '120 seconds' AS leased ${headers ? ', headers' : ''}
      FROM pgmq.read('cron_sync_sub', 120, 1)
    `)
    expect(rows).toEqual([{ message: { kind: 'first' }, read_ct: 1, leased: true, ...(headers ? { headers: { test: true } } : {}) }])
    if (conditional) {
      expect((await db.query(`SELECT message FROM pgmq.read('cron_sync_sub', 120, 25, '{"kind":"due"}')`)).rows)
        .toEqual([{ message: { kind: 'due' } }])
    }
    expect((await db.query(`SELECT message->>'kind' AS kind FROM pgmq.read('cron_sync_sub', 120, 25) ORDER BY msg_id`)).rows)
      .toEqual(conditional ? [{ kind: 'later' }] : [{ kind: 'later' }, { kind: 'due' }])
    expect((await db.query(`SELECT * FROM pgmq.read('cron_sync_sub', 120, 25)`)).rows).toEqual([])
    await db.exec(`UPDATE pgmq.q_cron_sync_sub SET vt = now() WHERE message->>'kind' = 'first'`)
    expect((await db.query(`SELECT read_ct FROM pgmq.read('cron_sync_sub', 120, 25)`)).rows).toEqual([{ read_ct: 2 }])
  })

  it('leaves custom implementations containing the old predicate alone', async () => {
    await installRead(true, true)
    const original = await metadata()
    await db.exec(original.definition.replace('LIMIT $1', 'LIMIT LEAST($1, 10)'))
    const custom = await metadata()
    expect(custom).not.toEqual(original)
    await db.exec(patch)
    expect(await metadata()).toEqual(custom)
  })
})
