import { expect, it } from 'vitest'
import { createMigratedPgliteDatabase } from './pglite-migrated-snapshot.ts'

it('paces scheduled and direct email wakes even with a large report backlog', async () => {
  const { database } = await createMigratedPgliteDatabase()
  try {
    const { rows } = await database.query(`
      SELECT name, second_interval, batch_size FROM public.cron_tasks
      WHERE task_type = 'function_queue' AND target::jsonb ? 'cron_email' AND enabled
    `)
    expect(rows).toEqual([{ name: 'email_queue', second_interval: 10, batch_size: 4 }])

    await database.exec(`
      SELECT pgmq.create('cron_email');
      CREATE OR REPLACE FUNCTION public.get_db_url() RETURNS text LANGUAGE sql SET search_path = '' AS $$ SELECT 'https://example.com'::text $$;
      CREATE OR REPLACE FUNCTION public.get_apikey() RETURNS text LANGUAGE sql SET search_path = '' AS $$ SELECT 'test'::text $$;
      SELECT public.process_function_queue('cron_email');
      SELECT pgmq.send('cron_email', '{}'::jsonb) FROM generate_series(1, 100);
      SELECT public.process_function_queue(ARRAY['cron_email'], 4);
      SELECT public.process_function_queue('cron_email');
      SELECT public.process_function_queue('cron_email', 2);
    `)
    const dispatches = await database.query(`
      SELECT calls, body->'batch_size' AS size, body->'wait_for_completion' AS awaited
      FROM public.http_dispatch_outbox WHERE target = 'cron_email' ORDER BY id
    `)
    expect(dispatches.rows).toEqual([
      { calls: 1, size: 4, awaited: false },
      { calls: 1, size: 4, awaited: false },
      { calls: 1, size: 2, awaited: false },
    ])
  }
  finally {
    await database.close()
  }
}, 60_000)
