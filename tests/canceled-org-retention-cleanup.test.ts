import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Client } from '../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { executeSQL, POSTGRES_URL } from './test-utils.ts'

const USER_ID = '6aa76066-55ef-4238-ade6-0b32334a4097'
const PRODUCT_ID = 'prod_LQIregjtNduh4q'

interface RetentionFixture {
  appId: string
  customerId: string
  orgId: string
}

async function createCanceledOrg(canceledDaysAgo: number, appCreatedDaysAgo: number, orgIdPrefix?: string): Promise<RetentionFixture> {
  const suffix = randomUUID().replace(/-/g, '')
  const fixture = {
    appId: `com.test.retention.${suffix.slice(0, 12)}`,
    customerId: `cus_retention_${suffix.slice(0, 16)}`,
    orgId: orgIdPrefix ? `${orgIdPrefix}${randomUUID().slice(8)}` : randomUUID(),
  }
  await executeSQL(
    `INSERT INTO public.stripe_info (
      customer_id, status, product_id, trial_at, is_good_plan,
      subscription_anchor_start, subscription_anchor_end, canceled_at
    ) VALUES (
      $1, 'canceled', $2, now() - interval '300 days', false,
      now() - interval '300 days', now() - make_interval(days => $3), now() - make_interval(days => $3)
    )`,
    [fixture.customerId, PRODUCT_ID, canceledDaysAgo],
  )
  await executeSQL(
    `INSERT INTO public.orgs (id, created_by, name, management_email, customer_id, has_usage_credits)
     VALUES ($1::uuid, $2::uuid, 'Retention Test Org ' || $3, 'retention@example.com', $3, false)`,
    [fixture.orgId, USER_ID, fixture.customerId],
  )
  await executeSQL(
    `INSERT INTO public.apps (app_id, icon_url, owner_org, name, user_id, created_at)
     VALUES ($1, '', $2::uuid, 'Retention App', $3::uuid, now() - make_interval(days => $4))`,
    [fixture.appId, fixture.orgId, USER_ID, appCreatedDaysAgo],
  )
  return fixture
}

async function cleanupFixture({ orgId, customerId }: RetentionFixture) {
  await executeSQL(
    `DELETE FROM pgmq.q_canceled_org_retention_alerts
     WHERE message -> 'payload' ->> 'org_id' = $1`,
    [orgId],
  ).catch(() => undefined)
  await executeSQL('DELETE FROM public.notifications WHERE owner_org = $1::uuid', [orgId])
  await executeSQL('DELETE FROM public.old_apps WHERE owner_org = $1::uuid', [orgId])
  await executeSQL('DELETE FROM public.apps WHERE owner_org = $1::uuid', [orgId])
  await executeSQL('DELETE FROM public.orgs WHERE id = $1::uuid', [orgId])
  await executeSQL('DELETE FROM public.stripe_info WHERE customer_id = $1', [customerId])
}

async function insertAppWarning(orgId: string, suffix: string, daysAgo: number) {
  await executeSQL(
    `INSERT INTO public.notifications (owner_org, event, uniq_id, created_at, last_send_at)
     VALUES (
       $1::uuid,
       'org:apps_will_be_deleted',
       public.canceled_org_retention_uniq_id($1::uuid, 'app_deletion_warning') || $2,
       now() - make_interval(days => $3),
       now() - make_interval(days => $3)
     )`,
    [orgId, suffix, daysAgo],
  )
}

async function appWarningMeetsLeadTime(orgId: string) {
  const rows = await executeSQL<{ ok: boolean }>(
    `SELECT public.canceled_org_retention_warning_meets_lead_time($1::uuid, 'app_deletion_warning', 5) AS ok`,
    [orgId],
  )
  return rows[0]?.ok
}

async function appExists(appId: string) {
  const rows = await executeSQL<{ app_id: string }>('SELECT app_id FROM public.apps WHERE app_id = $1', [appId])
  return rows.length === 1
}

async function insertAuditLogs(orgId: string, count: number, sameTimestamp = false) {
  await executeSQL(
    `INSERT INTO public.audit_logs (created_at, table_name, record_id, operation, org_id)
     SELECT now() - interval '2 days' + CASE WHEN $3 THEN interval '0' ELSE make_interval(secs => g) END,
            'retention_cleanup_test', g::text, 'UPDATE', $1::uuid
     FROM generate_series(1, $2::int) AS g`,
    [orgId, count, sameTimestamp],
  )
}

async function remainingAuditLogs(orgId: string) {
  const rows = await executeSQL<{ record_id: string }>(
    `SELECT record_id FROM public.audit_logs
     WHERE org_id = $1::uuid AND table_name = 'retention_cleanup_test'
     ORDER BY created_at, id`,
    [orgId],
  )
  return rows.map(row => Number(row.record_id))
}

async function deleteAuditLogs(orgId: string) {
  await executeSQL('DELETE FROM public.audit_logs WHERE org_id = $1::uuid', [orgId])
}

async function withClients<T>(run: (cleanup: Client, blocker: Client) => Promise<T>) {
  const cleanup = new Client({ connectionString: POSTGRES_URL })
  const blocker = new Client({ connectionString: POSTGRES_URL })
  await Promise.all([cleanup.connect(), blocker.connect()])
  try {
    return await run(cleanup, blocker)
  }
  finally {
    await Promise.all([cleanup.end(), blocker.end()])
  }
}

async function waitUntilBlockedBy(blocker: Client, pid: number) {
  await expect.poll(async () => {
    const { rows } = await blocker.query<{ blocked: boolean }>(
      'SELECT pg_backend_pid() = ANY (pg_blocking_pids($1)) AS blocked',
      [pid],
    )
    return rows[0]!.blocked
  }, { timeout: 4000, interval: 50 }).toBe(true)
}

function runAuditCleanup(client: Client, maxBatches: number, batchSize: number) {
  return client
    .query<{ deleted: string }>('SELECT public.cleanup_audit_logs_for_long_canceled_orgs($1, $2) AS deleted', [maxBatches, batchSize])
    .then(result => Number(result.rows[0]!.deleted))
}

describe('canceled org retention cleanup', () => {
  it('extends the retention anchor from recent app activity and keeps the app', async () => {
    const fixture = await createCanceledOrg(200, 30)
    try {
      const anchor = await executeSQL<{ anchor: string }>(
        'SELECT public.canceled_org_retention_anchor($1::uuid) AS anchor',
        [fixture.orgId],
      )
      expect(new Date(anchor[0]!.anchor).getTime()).toBeGreaterThan(Date.now() - 35 * 86400 * 1000)

      const pastGrace = await executeSQL<{ org_id: string }>(
        `SELECT grace.org_id
         FROM public.canceled_org_ids_past_grace(95) AS grace(org_id)
         WHERE grace.org_id = $1::uuid`,
        [fixture.orgId],
      )
      expect(pastGrace).toHaveLength(0)

      await executeSQL('SELECT public.delete_apps_for_long_canceled_orgs(10)')
      expect(await appExists(fixture.appId)).toBe(true)
    }
    finally {
      await cleanupFixture(fixture)
    }
  })

  it('queues a catch-up app warning and deletes only after a delivered warning is 5 days old', async () => {
    const fixture = await createCanceledOrg(120, 150)
    try {
      await executeSQL(`SELECT public.queue_canceled_org_retention_alerts('app_deletion_warning', 90, 500)`)
      const queued = await executeSQL<{ days_until_deletion: number }>(
        `SELECT (message -> 'payload' ->> 'days_until_deletion')::int AS days_until_deletion
         FROM pgmq.q_canceled_org_retention_alerts
         WHERE message -> 'payload' ->> 'org_id' = $1
           AND message -> 'payload' ->> 'alert_type' = 'app_deletion_warning'`,
        [fixture.orgId],
      )
      expect(queued).toHaveLength(1)
      // Past day 95 already, but deletion still waits for the 5-day lead time.
      expect(queued[0]!.days_until_deletion).toBe(5)

      await executeSQL('SELECT public.delete_apps_for_long_canceled_orgs(500)')
      expect(await appExists(fixture.appId)).toBe(true)

      // No-recipient claims and a bare recipient claim (the send may have
      // failed) are not delivered warnings.
      await insertAppWarning(fixture.orgId, ':no_recipients', 10)
      await insertAppWarning(fixture.orgId, ':recipienthash', 10)
      expect(await appWarningMeetsLeadTime(fixture.orgId)).toBe(false)

      await insertAppWarning(fixture.orgId, ':recipienthash:delivered', 10)
      expect(await appWarningMeetsLeadTime(fixture.orgId)).toBe(true)

      await executeSQL('SELECT public.delete_apps_for_long_canceled_orgs(500)')
      expect(await appExists(fixture.appId)).toBe(false)
      const archived = await executeSQL<{ app_id: string }>(
        'SELECT app_id FROM public.old_apps WHERE app_id = $1 AND owner_org = $2::uuid',
        [fixture.appId, fixture.orgId],
      )
      expect(archived).toHaveLength(1)
    }
    finally {
      await cleanupFixture(fixture)
    }
  })

  it('deletes audit logs oldest first across batches, orgs and equal timestamps', async () => {
    const first = await createCanceledOrg(200, 300, '00000000')
    const second = await createCanceledOrg(200, 300, '00000001')
    const recent = await createCanceledOrg(30, 300, '00000002')
    try {
      await Promise.all([first, second, recent].map(({ orgId }) => deleteAuditLogs(orgId)))
      await insertAuditLogs(first.orgId, 7, true)
      await insertAuditLogs(second.orgId, 5)
      await insertAuditLogs(recent.orgId, 3)

      await withClients(async (cleanup) => {
        // Two batches of 4: all of the first org, then the oldest row of the second.
        expect(await runAuditCleanup(cleanup, 2, 4)).toBe(8)
        expect(await remainingAuditLogs(first.orgId)).toEqual([])
        expect(await remainingAuditLogs(second.orgId)).toEqual([2, 3, 4, 5])

        await runAuditCleanup(cleanup, 1000000, 3)
        expect(await remainingAuditLogs(second.orgId)).toEqual([])
        expect(await remainingAuditLogs(recent.orgId)).toEqual([1, 2, 3])
      })
    }
    finally {
      await Promise.all([first, second, recent].map(({ orgId }) => deleteAuditLogs(orgId)))
      await cleanupFixture(first)
      await cleanupFixture(second)
      await cleanupFixture(recent)
    }
  })

  it('stops after 50 batches by default and continues on the next run', async () => {
    const fixture = await createCanceledOrg(200, 300, '00000000')
    // The nightly task passes no arguments; batches of one row keep the test small.
    const nightlyRun = () => executeSQL('SELECT public.cleanup_audit_logs_for_long_canceled_orgs(batch_size => 1)')
    try {
      await deleteAuditLogs(fixture.orgId)
      await insertAuditLogs(fixture.orgId, 52)

      await nightlyRun()
      expect(await remainingAuditLogs(fixture.orgId)).toEqual([51, 52])
      await nightlyRun()
      expect(await remainingAuditLogs(fixture.orgId)).toEqual([])
    }
    finally {
      await deleteAuditLogs(fixture.orgId)
      await cleanupFixture(fixture)
    }
  })

  it('keeps the audit logs of orgs that resubscribe while the cleanup runs', async () => {
    const current = await createCanceledOrg(200, 300, '00000000')
    const later = await createCanceledOrg(200, 300, '00000001')
    const canceled = await createCanceledOrg(200, 300, '00000002')
    try {
      await Promise.all([current, later, canceled].map(({ orgId }) => deleteAuditLogs(orgId)))
      await insertAuditLogs(current.orgId, 6)
      await insertAuditLogs(later.orgId, 3)
      await insertAuditLogs(canceled.orgId, 3)

      await withClients(async (cleanup, blocker) => {
        // Hold the second batch, so the org list is already computed.
        await blocker.query('BEGIN')
        await blocker.query(
          `SELECT 1 FROM public.audit_logs
           WHERE org_id = $1::uuid AND table_name = 'retention_cleanup_test' AND record_id = '3' FOR UPDATE`,
          [current.orgId],
        )
        const { rows } = await cleanup.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
        const run = runAuditCleanup(cleanup, 1000000, 2)
        try {
          await waitUntilBlockedBy(blocker, rows[0]!.pid)
          await executeSQL(
            `UPDATE public.stripe_info SET status = 'succeeded', canceled_at = NULL WHERE customer_id = ANY ($1)`,
            [[current.customerId, later.customerId]],
          )
        }
        finally {
          await blocker.query('COMMIT')
          await run
        }
      })

      // The batch already running finishes; every later one sees the resubscription.
      expect(await remainingAuditLogs(current.orgId)).toEqual([5, 6])
      expect(await remainingAuditLogs(later.orgId)).toEqual([1, 2, 3])
      expect(await remainingAuditLogs(canceled.orgId)).toEqual([])
    }
    finally {
      await Promise.all([current, later, canceled].map(({ orgId }) => deleteAuditLogs(orgId)))
      await cleanupFixture(current)
      await cleanupFixture(later)
      await cleanupFixture(canceled)
    }
  })

  it('stops on a lock timeout, keeps the finished batches and returns their count', async () => {
    const fixture = await createCanceledOrg(200, 300, '00000000')
    try {
      await deleteAuditLogs(fixture.orgId)
      await insertAuditLogs(fixture.orgId, 6)

      await withClients(async (cleanup, blocker) => {
        await blocker.query('BEGIN')
        await blocker.query(
          `SELECT 1 FROM public.audit_logs
           WHERE org_id = $1::uuid AND table_name = 'retention_cleanup_test' AND record_id = '5' FOR UPDATE`,
          [fixture.orgId],
        )
        expect(await runAuditCleanup(cleanup, 1000000, 2)).toBe(4)
        await blocker.query('ROLLBACK')
      })
      expect(await remainingAuditLogs(fixture.orgId)).toEqual([5, 6])
    }
    finally {
      await deleteAuditLogs(fixture.orgId)
      await cleanupFixture(fixture)
    }
  })
})
