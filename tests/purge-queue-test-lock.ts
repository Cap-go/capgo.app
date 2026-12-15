import type { PoolClient } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'

/**
 * Test files that claim from the shared updates cache purge queue (its global
 * advisory lock and its single throttle row) hold this session lock for their
 * whole run, so a parallel `test:all` never interleaves them.
 */
const PURGE_QUEUE_TEST_LOCK = 'test:updates_cache_purge_queue'

export async function lockPurgeQueueTests(client: PoolClient): Promise<void> {
  await client.query('SELECT pg_advisory_lock(hashtext($1))', [PURGE_QUEUE_TEST_LOCK])
}

export async function unlockPurgeQueueTests(client: PoolClient): Promise<void> {
  await client.query('SELECT pg_advisory_unlock(hashtext($1))', [PURGE_QUEUE_TEST_LOCK])
}
