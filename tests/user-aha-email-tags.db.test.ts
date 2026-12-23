import type { PoolClient } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { randomUUID } from 'node:crypto'
import { Pool } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { afterAll, describe, expect, it } from 'vitest'
import {
  backoffSweptUserAhaEmailSyncLease,
  claimExpiredUserAhaEmailSyncLease,
  claimUserAhaEmailSyncLease,
  releaseSweptUserAhaEmailSyncLease,
  releaseUserAhaEmailSyncLease,
} from '../supabase/functions/_backend/utils/billing_queries.generated.ts'
import { POSTGRES_URL } from './test-utils.ts'

const pool = new Pool({ connectionString: POSTGRES_URL, max: 3 })

afterAll(async () => pool.end())

function compareStrings(a: string, b: string) {
  return a.localeCompare(b)
}

async function inTransaction(run: (client: PoolClient) => Promise<void>) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await run(client)
  }
  finally {
    await client.query('ROLLBACK')
    client.release()
  }
}

async function seedUser(client: PoolClient, email: string, onboarding: Record<string, unknown>, id = randomUUID()) {
  await client.query('INSERT INTO auth.users(id, email) VALUES ($1, $2)', [id, email])
  await client.query('INSERT INTO public.users(id, email, onboarding) VALUES ($1, $2, $3::jsonb)', [id, email, JSON.stringify(onboarding)])
  return id
}

async function seedLease(client: PoolClient, leaseKey: string, userId: string, aliases: string[], expiresAt: string) {
  await client.query(
    'INSERT INTO public.user_aha_email_sync_leases(lease_key, user_id, aliases, expires_at) VALUES ($1, $2, $3::text[], $4::timestamptz)',
    [leaseKey, userId, aliases, expiresAt],
  )
}

async function readOnboarding(client: PoolClient, id: string) {
  const row = (await client.query<{ onboarding: Record<string, unknown> }>('SELECT onboarding FROM public.users WHERE id = $1', [id])).rows[0]
  return row?.onboarding ?? {}
}

async function readLeaseKeys(client: PoolClient, userId: string) {
  const rows = await client.query<{ lease_key: string }>(
    'SELECT lease_key FROM public.user_aha_email_sync_leases WHERE user_id = $1 ORDER BY lease_key',
    [userId],
  )
  return rows.rows.map(row => row.lease_key).sort(compareStrings)
}

async function readLeaseAliases(client: PoolClient, leaseKey: string) {
  const row = (await client.query<{ aliases: string[] }>(
    'SELECT aliases FROM public.user_aha_email_sync_leases WHERE lease_key = $1',
    [leaseKey],
  )).rows[0]
  return row?.aliases
}

async function readLeaseRow(client: PoolClient, leaseKey: string) {
  return (await client.query<{
    lease_key: string
    user_id: string
    aliases: string[]
    expires_at: Date
    sweep_token: string | null
    last_backoff_token: string | null
    sweep_attempts: number
    revision: string
  }>(
    'SELECT lease_key, user_id, aliases, expires_at, sweep_token, last_backoff_token, sweep_attempts, revision::text AS revision FROM public.user_aha_email_sync_leases WHERE lease_key = $1',
    [leaseKey],
  )).rows[0]
}

describe('user Aha email tag lease CTE queries', () => {
  it('deduplicates case-variant eligible owners across claim and release for both existing and deleted users', async () => {
    await inTransaction(async (client) => {
      const suffix = randomUUID()
      const emailA = `lease-a-${suffix}@example.com`
      const emailB = `lease-b-${suffix}@example.com`
      const emailOld = `lease-old-${suffix}@example.com`
      const emailLegacy = `lease-leg-${suffix}@example.com`
      const emailSib = `lease-sib-${suffix}@example.com`
      const nowIso = '2026-12-23T18:00:00.000Z'

      const user1 = await seedUser(client, `  ${emailB.toUpperCase()}  `, {
        abtests: { new_emails: { branch: 'C' } },
        abtests_bento_sync: {
          retired: true,
          email: emailLegacy,
          cleanup_emails: [emailOld],
        },
      })
      await seedLease(client, `l_existing_${suffix}`, user1, [emailSib], '2099-01-01T00:00:00.000Z')
      await seedUser(client, emailOld, { intent: 'ota' })
      await seedUser(client, emailOld.toUpperCase(), { intent: 'builder' })

      const beforeOnboarding = await readOnboarding(client, user1)
      const expectedClaimedAliases = [emailA, emailB, emailLegacy, emailOld, emailSib].sort(compareStrings)

      const claimed = await claimUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey: `l_one_${suffix}`,
        fallbackLeaseKey: `l_one_fb_${suffix}`,
        aliases: [emailA],
        leaseExpiresAt: '2099-01-01T00:00:00.000Z',
        nowIso,
      })

      expect(claimed.user_exists).toBe(true)
      expect(claimed.user_email).toBe(emailB)
      expect(claimed.user_eligible).toBe(false)
      expect(claimed.all_aliases).toEqual(expectedClaimedAliases)
      expect(claimed.eligible_emails).toEqual([emailOld])
      // Claim stores state in user_aha_email_sync_leases without mutating public.users.
      expect(await readOnboarding(client, user1)).toEqual(beforeOnboarding)
      expect(await readLeaseAliases(client, `l_one_${suffix}`)).toEqual(expectedClaimedAliases)

      const releasedExisting = await releaseUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey: `l_one_${suffix}`,
        aliases: [emailA],
        expiredLeaseKeys: [],
        expiredLeaseRevisions: [],
        expectedLeaseRevision: claimed.active_lease_revision ?? '0',
        expectedUserExists: true,
        expectedEmail: emailB,
        expectedEligible: false,
        expectedAliases: expectedClaimedAliases,
        expectedEligibleEmails: [emailOld],
        nowIso,
      })
      expect(releasedExisting.released).toBe(true)
      expect(releasedExisting.eligible_emails).toEqual([emailOld])
      expect(await readLeaseKeys(client, user1)).toEqual([`l_existing_${suffix}`])

      // Deleted user path with duplicate case-variant eligible owners releases cleanly.
      const deletedUserId = randomUUID()
      const deletedLeaseKey = `l_deleted_${suffix}`
      const deletedClaim = await claimUserAhaEmailSyncLease.run(client, {
        userId: deletedUserId,
        leaseKey: deletedLeaseKey,
        fallbackLeaseKey: `${deletedLeaseKey}_fb`,
        aliases: [emailOld, emailA],
        leaseExpiresAt: '2099-01-01T00:00:00.000Z',
        nowIso,
      })
      expect(deletedClaim.user_exists).toBe(false)
      expect(deletedClaim.user_email).toBe('')
      expect(deletedClaim.user_eligible).toBe(false)
      expect(deletedClaim.all_aliases).toEqual([emailA, emailOld].sort(compareStrings))
      expect(deletedClaim.eligible_emails).toEqual([emailOld])

      const deletedRelease = await releaseUserAhaEmailSyncLease.run(client, {
        userId: deletedUserId,
        leaseKey: deletedLeaseKey,
        aliases: [emailOld, emailA],
        expiredLeaseKeys: [],
        expiredLeaseRevisions: [],
        expectedLeaseRevision: deletedClaim.active_lease_revision ?? '0',
        expectedUserExists: false,
        expectedEmail: '',
        expectedEligible: false,
        expectedAliases: [emailA, emailOld].sort(compareStrings),
        expectedEligibleEmails: [emailOld],
        nowIso,
      })
      expect(deletedRelease.released).toBe(true)
      expect(deletedRelease.eligible_emails).toEqual([emailOld])
      expect(await readLeaseKeys(client, deletedUserId)).toEqual([])
    })
  })

  it('isolates foreground claims to the caller, durably retains own expired aliases, and preserves sweeper-reserved rows', async () => {
    await inTransaction(async (client) => {
      const suffix = randomUUID()
      const emailA = `rel-a-${suffix}@example.com`
      const emailB = `rel-b-${suffix}@example.com`
      const emailExp = `exp-${suffix}@example.com`
      const nowIso = '2026-12-23T18:00:00.000Z'

      const userA = await seedUser(client, emailA, {
        intent: 'ota',
        abtests: { new_emails: { branch: 'A' } },
        abtests_bento_sync: {
          pending: true,
          email: emailA,
          cleanup_emails: [emailB],
          // Corrupt legacy JSONB expiry string must never poison release.
          leases: {
            l_bad: { emails: [`corrupt-${suffix}@example.com`], expires_at: 'invalid' },
          },
        },
      })
      // Foreign expired and active leases must be completely invisible to userA's foreground sync.
      const abandonedUserId = randomUUID()
      const renewedUserId = randomUUID()
      const abandonedLeaseKey = `l_abandoned_${suffix}`
      const renewedLeaseKey = `l_renewed_${suffix}`
      await seedLease(client, abandonedLeaseKey, abandonedUserId, [emailExp], '2026-12-10T17:00:00.000Z')
      const abandonedLeaseRev = (await readLeaseRow(client, abandonedLeaseKey))!.revision
      await seedLease(client, renewedLeaseKey, renewedUserId, [`renewed-${suffix}@example.com`], '2026-12-23T20:00:00.000Z')

      const c1 = await claimUserAhaEmailSyncLease.run(client, {
        userId: userA,
        leaseKey: `l_one_${suffix}`,
        fallbackLeaseKey: `l_one_fb_${suffix}`,
        aliases: [emailA],
        leaseExpiresAt: '2026-12-23T19:00:00.000Z',
        nowIso,
      })
      const expectedOwn = [emailA, emailB].sort(compareStrings)
      expect(await readLeaseKeys(client, abandonedUserId)).toEqual([abandonedLeaseKey])
      expect(await readLeaseKeys(client, renewedUserId)).toEqual([renewedLeaseKey])
      expect(c1.expired_lease_keys).toEqual([])
      expect(c1.all_aliases).toEqual(expectedOwn)
      expect(await readLeaseAliases(client, `l_one_${suffix}`)).toEqual(expectedOwn)

      const c2 = await claimUserAhaEmailSyncLease.run(client, {
        userId: userA,
        leaseKey: `l_two_${suffix}`,
        fallbackLeaseKey: `l_two_fb_${suffix}`,
        aliases: [emailB],
        leaseExpiresAt: '2026-12-23T19:00:00.000Z',
        nowIso,
      })

      expect(c1.user_exists).toBe(true)
      expect(await readLeaseAliases(client, `l_one_${suffix}`)).toEqual(expectedOwn)

      // Releasing l_two with stale expectedAliases must fail and keep BOTH own leases and foreign leases.
      const refused = await releaseUserAhaEmailSyncLease.run(client, {
        userId: userA,
        leaseKey: `l_two_${suffix}`,
        aliases: [emailB],
        expiredLeaseKeys: [abandonedLeaseKey],
        expiredLeaseRevisions: [abandonedLeaseRev],
        expectedLeaseRevision: c2.active_lease_revision ?? '0',
        expectedUserExists: true,
        expectedEmail: emailA,
        expectedEligible: true,
        expectedAliases: [emailA],
        expectedEligibleEmails: [emailA],
        nowIso,
      })
      expect(refused.released).toBe(false)
      expect(await readLeaseKeys(client, userA)).toEqual([`l_one_${suffix}`, `l_two_${suffix}`])
      expect(await readLeaseKeys(client, abandonedUserId)).toEqual([abandonedLeaseKey])

      // Releasing l_two retires legacy abtests_bento_sync immediately even while l_one is active,
      // and NEVER deletes a foreign lease even if passed in expiredLeaseKeys.
      const releasedTwo = await releaseUserAhaEmailSyncLease.run(client, {
        userId: userA,
        leaseKey: `l_two_${suffix}`,
        aliases: [emailB],
        expiredLeaseKeys: [abandonedLeaseKey],
        expiredLeaseRevisions: [abandonedLeaseRev],
        expectedLeaseRevision: c2.active_lease_revision ?? '0',
        expectedUserExists: true,
        expectedEmail: emailA,
        expectedEligible: true,
        expectedAliases: expectedOwn,
        expectedEligibleEmails: [emailA],
        nowIso,
      })
      expect(releasedTwo.released).toBe(true)
      expect(await readLeaseKeys(client, abandonedUserId)).toEqual([abandonedLeaseKey])
      expect(await readLeaseKeys(client, renewedUserId)).toEqual([renewedLeaseKey])
      expect(await readLeaseKeys(client, userA)).toEqual([`l_one_${suffix}`])
      expect(await readLeaseAliases(client, `l_one_${suffix}`)).toEqual(expectedOwn)
      expect(await readOnboarding(client, userA)).toEqual({
        intent: 'ota',
        abtests: { new_emails: { branch: 'A' } },
      })

      // If a sweeper reserves l_one, foreground release must leave it intact for the sweeper,
      // and foreground claim on l_one must allocate an independent fallbackLeaseKey instead of sharing it.
      await client.query(
        'UPDATE public.user_aha_email_sync_leases SET sweep_token = $2 WHERE lease_key = $1',
        [`l_one_${suffix}`, `tok-${suffix}`],
      )
      const fallbackClaim = await claimUserAhaEmailSyncLease.run(client, {
        userId: userA,
        leaseKey: `l_one_${suffix}`,
        fallbackLeaseKey: `l_one_fb_${suffix}`,
        aliases: [emailA],
        leaseExpiresAt: '2026-12-23T19:30:00.000Z',
        nowIso,
      })
      expect(fallbackClaim.active_lease_key).toBe(`l_one_fb_${suffix}`)
      // Retrying claim with the same fallbackLeaseKey after a lost ACK reuses the row cleanly without duplicating.
      const fallbackClaimReplay = await claimUserAhaEmailSyncLease.run(client, {
        userId: userA,
        leaseKey: `l_one_${suffix}`,
        fallbackLeaseKey: `l_one_fb_${suffix}`,
        aliases: [emailA],
        leaseExpiresAt: '2026-12-23T19:35:00.000Z',
        nowIso,
      })
      expect(fallbackClaimReplay.active_lease_key).toBe(`l_one_fb_${suffix}`)
      expect(await readLeaseKeys(client, userA)).toEqual([`l_one_${suffix}`, `l_one_fb_${suffix}`].sort(compareStrings))
      expect((await readLeaseRow(client, `l_one_${suffix}`))?.sweep_token).toBe(`tok-${suffix}`)
      expect((await readLeaseRow(client, `l_one_${suffix}`))?.expires_at.toISOString()).toBe('2026-12-23T19:00:00.000Z')
      expect((await readLeaseRow(client, `l_one_fb_${suffix}`))?.sweep_token).toBeNull()
      expect((await readLeaseRow(client, `l_one_fb_${suffix}`))?.aliases).toEqual(expectedOwn)
      expect((await readLeaseRow(client, `l_one_fb_${suffix}`))?.expires_at.toISOString()).toBe('2026-12-23T19:35:00.000Z')
      await client.query('DELETE FROM public.user_aha_email_sync_leases WHERE lease_key = $1', [`l_one_fb_${suffix}`])

      const releasedOneReserved = await releaseUserAhaEmailSyncLease.run(client, {
        userId: userA,
        leaseKey: `l_one_${suffix}`,
        aliases: [emailA],
        expiredLeaseKeys: [],
        expiredLeaseRevisions: [],
        expectedLeaseRevision: c1.active_lease_revision ?? '0',
        expectedUserExists: true,
        expectedEmail: emailA,
        expectedEligible: true,
        expectedAliases: expectedOwn,
        expectedEligibleEmails: [emailA],
        nowIso,
      })
      expect(releasedOneReserved.released).toBe(true)
      expect(await readLeaseKeys(client, userA)).toEqual([`l_one_${suffix}`])

      // Clearing sweep_token allows foreground release to remove l_one cleanly.
      await client.query(
        'UPDATE public.user_aha_email_sync_leases SET sweep_token = NULL WHERE lease_key = $1',
        [`l_one_${suffix}`],
      )
      const releasedOne = await releaseUserAhaEmailSyncLease.run(client, {
        userId: userA,
        leaseKey: `l_one_${suffix}`,
        aliases: [emailA],
        expiredLeaseKeys: [],
        expiredLeaseRevisions: [],
        expectedLeaseRevision: c1.active_lease_revision ?? '0',
        expectedUserExists: true,
        expectedEmail: emailA,
        expectedEligible: true,
        expectedAliases: expectedOwn,
        expectedEligibleEmails: [emailA],
        nowIso,
      })
      expect(releasedOne.released).toBe(true)
      expect(await readLeaseKeys(client, userA)).toEqual([])

      // Non-A branch writes {"retired": true} when releasing.
      const emailC = `rel-c-${suffix}@example.com`
      const userC = await seedUser(client, emailC, {
        intent: 'ota',
        abtests: { new_emails: { branch: 'C' } },
      })
      const claimedC = await claimUserAhaEmailSyncLease.run(client, {
        userId: userC,
        leaseKey: `l_c_${suffix}`,
        fallbackLeaseKey: `l_c_fb_${suffix}`,
        aliases: [emailC],
        leaseExpiresAt: '2026-12-23T19:00:00.000Z',
        nowIso,
      })
      const releasedC = await releaseUserAhaEmailSyncLease.run(client, {
        userId: userC,
        leaseKey: `l_c_${suffix}`,
        aliases: [emailC],
        expiredLeaseKeys: [],
        expiredLeaseRevisions: [],
        expectedLeaseRevision: claimedC.active_lease_revision ?? '0',
        expectedUserExists: claimedC.user_exists,
        expectedEmail: claimedC.user_email,
        expectedEligible: claimedC.user_eligible,
        expectedAliases: claimedC.all_aliases.filter((v): v is string => v !== null),
        expectedEligibleEmails: [emailC],
        nowIso,
      })
      expect(releasedC.released).toBe(true)
      expect(await readLeaseKeys(client, userC)).toEqual([])
      expect(await readOnboarding(client, userC)).toEqual({
        intent: 'ota',
        abtests: { new_emails: { branch: 'C' } },
        abtests_bento_sync: { retired: true },
      })

      // Same-user late retry AFTER the 1-hour expiry durably persists own expired aliases into the new lease row.
      const emailLateA = `late-a-${suffix}@example.com`
      const emailLateB = `late-b-${suffix}@example.com`
      const lateUser = await seedUser(client, emailLateA, { intent: 'ota' })
      await seedLease(client, `l_late_exp_${suffix}`, lateUser, [emailLateB], '2026-12-23T17:00:00.000Z')

      const lateClaim = await claimUserAhaEmailSyncLease.run(client, {
        userId: lateUser,
        leaseKey: `l_late_retry_${suffix}`,
        fallbackLeaseKey: `l_late_retry_fb_${suffix}`,
        aliases: [emailLateA],
        leaseExpiresAt: '2026-12-23T19:00:00.000Z',
        nowIso,
      })
      const expectedLate = [emailLateA, emailLateB].sort(compareStrings)
      expect(lateClaim.all_aliases).toEqual(expectedLate)
      expect(lateClaim.expired_lease_keys).toEqual([`l_late_exp_${suffix}`])
      expect(await readLeaseAliases(client, `l_late_retry_${suffix}`)).toEqual(expectedLate)
      expect(await readLeaseKeys(client, lateUser)).toEqual([`l_late_exp_${suffix}`, `l_late_retry_${suffix}`].sort(compareStrings))

      // If a sweeper reserves the expired row before foreground release, release preserves it.
      await client.query(
        'UPDATE public.user_aha_email_sync_leases SET expires_at = $2::timestamptz, sweep_token = $3 WHERE lease_key = $1',
        [`l_late_exp_${suffix}`, '2026-12-23T19:30:00.000Z', `late-tok-${suffix}`],
      )
      const lateRelease = await releaseUserAhaEmailSyncLease.run(client, {
        userId: lateUser,
        leaseKey: `l_late_retry_${suffix}`,
        aliases: expectedLate,
        expiredLeaseKeys: [`l_late_exp_${suffix}`],
        expiredLeaseRevisions: [(lateClaim.expired_lease_revisions as string[])[0]!],
        expectedLeaseRevision: lateClaim.active_lease_revision ?? '0',
        expectedUserExists: true,
        expectedEmail: emailLateA,
        expectedEligible: true,
        expectedAliases: expectedLate,
        expectedEligibleEmails: [emailLateA],
        nowIso,
      })
      expect(lateRelease.released).toBe(true)
      expect(await readLeaseKeys(client, lateUser)).toEqual([`l_late_exp_${suffix}`])

      // Clearing sweeper reservation and setting expired lets a fresh expired-key release delete it.
      await client.query(
        'UPDATE public.user_aha_email_sync_leases SET expires_at = $2::timestamptz, sweep_token = NULL WHERE lease_key = $1',
        [`l_late_exp_${suffix}`, '2026-12-23T17:00:00.000Z'],
      )
      const lateClaim2 = await claimUserAhaEmailSyncLease.run(client, {
        userId: lateUser,
        leaseKey: `l_late_retry2_${suffix}`,
        fallbackLeaseKey: `l_late_retry2_fb_${suffix}`,
        aliases: [emailLateA],
        leaseExpiresAt: '2026-12-23T19:00:00.000Z',
        nowIso,
      })
      const lateRelease2 = await releaseUserAhaEmailSyncLease.run(client, {
        userId: lateUser,
        leaseKey: `l_late_retry2_${suffix}`,
        aliases: expectedLate,
        expiredLeaseKeys: [`l_late_exp_${suffix}`],
        expiredLeaseRevisions: [(lateClaim2.expired_lease_revisions as string[])[0]!],
        expectedLeaseRevision: lateClaim2.active_lease_revision ?? '0',
        expectedUserExists: true,
        expectedEmail: emailLateA,
        expectedEligible: true,
        expectedAliases: expectedLate,
        expectedEligibleEmails: [emailLateA],
        nowIso,
      })
      expect(lateRelease2.released).toBe(true)
      expect(await readLeaseKeys(client, lateUser)).toEqual([])
    })
  })

  it('retains discovered aliases after mid-flight source-user deletion and enforces RLS and timestamptz validity', async () => {
    await inTransaction(async (client) => {
      const suffix = randomUUID()
      const emailA = `del-a-${suffix}@example.com`
      const emailX = `del-x-${suffix}@example.com`
      const nowIso = '2026-12-23T18:00:00.000Z'

      const user1 = await seedUser(client, emailA, { intent: 'ota' })
      const user2 = await seedUser(client, emailX, { intent: 'ota' })
      await seedLease(client, `l_sib_${suffix}`, user1, [emailX], '2099-01-01T00:00:00.000Z')

      const leaseKey = `l_one_${suffix}`
      const initialClaim = await claimUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey,
        fallbackLeaseKey: `${leaseKey}_fb`,
        aliases: [emailA],
        leaseExpiresAt: '2099-01-01T00:00:00.000Z',
        nowIso,
      })
      expect(initialClaim.all_aliases).toEqual([emailA, emailX].sort(compareStrings))
      expect(initialClaim.eligible_emails).toEqual([emailA, emailX].sort(compareStrings))

      // Simulate source-user deletion, sibling lease removal, and owner intent revocation mid-flight.
      await client.query('DELETE FROM public.users WHERE id = $1', [user1])
      await client.query('DELETE FROM public.user_aha_email_sync_leases WHERE lease_key = $1', [`l_sib_${suffix}`])
      await client.query('UPDATE public.users SET onboarding = $2::jsonb WHERE id = $1', [user2, JSON.stringify({})])

      // Replay with A-only payload still recovers X from the surviving lease row.
      const replayClaim = await claimUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey,
        fallbackLeaseKey: `${leaseKey}_fb2`,
        aliases: [emailA],
        leaseExpiresAt: '2099-01-01T00:00:00.000Z',
        nowIso,
      })
      expect(replayClaim.user_exists).toBe(false)
      expect(replayClaim.all_aliases).toEqual([emailA, emailX].sort(compareStrings))
      expect(replayClaim.eligible_emails).toEqual([])

      const replayRelease = await releaseUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey,
        aliases: [emailA],
        expiredLeaseKeys: [],
        expiredLeaseRevisions: [],
        expectedLeaseRevision: replayClaim.active_lease_revision ?? '0',
        expectedUserExists: false,
        expectedEmail: '',
        expectedEligible: false,
        expectedAliases: [emailA, emailX].sort(compareStrings),
        expectedEligibleEmails: [],
        nowIso,
      })
      expect(replayRelease.released).toBe(true)
      expect(await readLeaseKeys(client, user1)).toEqual([])

      // Table security & timestamptz enforcement.
      const sec = (await client.query<{
        rls_enabled: boolean
        anon_select: boolean
        auth_select: boolean
        service_all: boolean
      }>(`
        SELECT
          c.relrowsecurity AS rls_enabled,
          pg_catalog.has_table_privilege('anon', 'public.user_aha_email_sync_leases', 'SELECT') AS anon_select,
          pg_catalog.has_table_privilege('authenticated', 'public.user_aha_email_sync_leases', 'SELECT') AS auth_select,
          pg_catalog.has_table_privilege('service_role', 'public.user_aha_email_sync_leases', 'SELECT,INSERT,UPDATE,DELETE') AS service_all
        FROM pg_catalog.pg_class AS c
        WHERE c.oid = 'public.user_aha_email_sync_leases'::regclass
      `)).rows[0]
      expect(sec).toEqual({
        rls_enabled: true,
        anon_select: false,
        auth_select: false,
        service_all: true,
      })

      await client.query('SAVEPOINT bad_expiry')
      await expect(
        client.query(
          'INSERT INTO public.user_aha_email_sync_leases(lease_key, user_id, aliases, expires_at) VALUES ($1, $2, $3::text[], $4::timestamptz)',
          [`l_bad_${suffix}`, user2, [emailX], 'invalid'],
        ),
      ).rejects.toMatchObject({ code: '22007' })
      await client.query('ROLLBACK TO SAVEPOINT bad_expiry')
    })
  })

  it.each([
    {
      label: 'branch A key removal',
      onboarding: {
        intent: 'ota',
        abtests: { new_emails: { branch: 'A' } },
        abtests_bento_sync: { pending: true },
      },
      expectedFinal: {
        intent: 'ota',
        abtests: { new_emails: { branch: 'A' } },
      },
    },
    {
      label: 'non-A branch retirement',
      onboarding: {
        intent: 'ota',
        abtests: { new_emails: { branch: 'C' } },
        abtests_bento_sync: { pending: true },
      },
      expectedFinal: {
        intent: 'ota',
        abtests: { new_emails: { branch: 'C' } },
        abtests_bento_sync: { retired: true },
      },
    },
  ])('performs only one legacy retirement UPDATE under concurrent releases ($label)', async ({ onboarding, expectedFinal }) => {
    const suffix = randomUUID()
    const userId = randomUUID()
    const email = `epq-${suffix}@example.com`
    const nowIso = '2026-12-23T18:00:00.000Z'
    const lease1 = `l_epq_1_${suffix}`
    const lease2 = `l_epq_2_${suffix}`
    const setupClient = await pool.connect()
    const client1 = await pool.connect()
    const client2 = await pool.connect()
    let release2Promise: Promise<unknown> | undefined

    try {
      await setupClient.query('BEGIN')
      try {
        await seedUser(setupClient, email, onboarding, userId)
        await seedLease(setupClient, lease1, userId, [email], '2099-01-01T00:00:00.000Z')
        await seedLease(setupClient, lease2, userId, [email], '2099-01-01T00:00:00.000Z')
        await setupClient.query('COMMIT')
      }
      catch (err) {
        await setupClient.query('ROLLBACK').catch(() => {})
        throw err
      }
      const lease1Rev = (await readLeaseRow(setupClient, lease1))!.revision
      const lease2Rev = (await readLeaseRow(setupClient, lease2))!.revision
      const client2Pid = (await client2.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid

      // Session 1 performs the legacy retirement UPDATE and holds the row lock uncommitted.
      await client1.query('BEGIN')
      const release1 = await releaseUserAhaEmailSyncLease.run(client1, {
        userId,
        leaseKey: lease1,
        aliases: [email],
        expiredLeaseKeys: [],
        expiredLeaseRevisions: [],
        expectedLeaseRevision: lease1Rev,
        expectedUserExists: true,
        expectedEmail: email,
        expectedEligible: true,
        expectedAliases: [email],
        expectedEligibleEmails: [email],
        nowIso,
      })
      expect(release1.released).toBe(true)
      // Sample xmin BEFORE commit while client1 still owns the row lock so session 2 cannot race ahead.
      const xminAfterFirst = (await client1.query<{ xmin: string }>('SELECT xmin::text AS xmin FROM public.users WHERE id = $1', [userId])).rows[0]!.xmin

      // Session 2 starts concurrently on a pre-commit snapshot and blocks on session 1's row lock.
      release2Promise = releaseUserAhaEmailSyncLease.run(client2, {
        userId,
        leaseKey: lease2,
        aliases: [email],
        expiredLeaseKeys: [],
        expiredLeaseRevisions: [],
        expectedLeaseRevision: lease2Rev,
        expectedUserExists: true,
        expectedEmail: email,
        expectedEligible: true,
        expectedAliases: [email],
        expectedEligibleEmails: [email],
        nowIso,
      })

      let blocked = false
      for (let i = 0; i < 100; i++) {
        const res = await setupClient.query<{ blocked: boolean }>(
          'SELECT (wait_event_type = \'Lock\') AS blocked FROM pg_stat_activity WHERE pid = $1',
          [client2Pid],
        )
        if (res.rows[0]?.blocked) {
          blocked = true
          break
        }
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      expect(blocked).toBe(true)

      await client1.query('COMMIT')

      // EPQ must skip the redundant UPDATE and keep lease2 until a fresh-snapshot retry.
      const release2First = await release2Promise as { released: boolean }
      expect(release2First.released).toBe(false)
      expect(await readLeaseKeys(setupClient, userId)).toEqual([lease2])
      const xminAfterSecondAttempt = (await setupClient.query<{ xmin: string }>('SELECT xmin::text AS xmin FROM public.users WHERE id = $1', [userId])).rows[0]!.xmin
      expect(xminAfterSecondAttempt).toBe(xminAfterFirst)
      const updateQueueCountAfterFirst = (await setupClient.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM pgmq.q_on_user_update WHERE message -> \'payload\' -> \'record\' ->> \'id\' = $1',
        [userId],
      )).rows[0]!.count
      expect(updateQueueCountAfterFirst).toBe(1)

      // Fresh-snapshot retry releases lease2 cleanly without touching public.users again.
      const release2Retry = await releaseUserAhaEmailSyncLease.run(client2, {
        userId,
        leaseKey: lease2,
        aliases: [email],
        expiredLeaseKeys: [],
        expiredLeaseRevisions: [],
        expectedLeaseRevision: lease2Rev,
        expectedUserExists: true,
        expectedEmail: email,
        expectedEligible: true,
        expectedAliases: [email],
        expectedEligibleEmails: [email],
        nowIso,
      })
      expect(release2Retry.released).toBe(true)
      expect(await readLeaseKeys(setupClient, userId)).toEqual([])
      expect(await readOnboarding(setupClient, userId)).toEqual(expectedFinal)
      const xminAfterRetry = (await setupClient.query<{ xmin: string }>('SELECT xmin::text AS xmin FROM public.users WHERE id = $1', [userId])).rows[0]!.xmin
      expect(xminAfterRetry).toBe(xminAfterFirst)
      const updateQueueCountAfterRetry = (await setupClient.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM pgmq.q_on_user_update WHERE message -> \'payload\' -> \'record\' ->> \'id\' = $1',
        [userId],
      )).rows[0]!.count
      expect(updateQueueCountAfterRetry).toBe(1)
    }
    finally {
      await client1.query('ROLLBACK').catch(() => {})
      if (release2Promise)
        await release2Promise.catch(() => {})
      await setupClient.query('DELETE FROM public.user_aha_email_sync_leases WHERE user_id = $1', [userId]).catch(() => {})
      await setupClient.query('DELETE FROM public.users WHERE id = $1', [userId]).catch(() => {})
      await setupClient.query('DELETE FROM auth.users WHERE id = $1', [userId]).catch(() => {})
      await setupClient.query('DELETE FROM pgmq.q_on_user_create WHERE message -> \'payload\' -> \'record\' ->> \'id\' = $1', [userId]).catch(() => {})
      await setupClient.query('DELETE FROM pgmq.q_on_user_update WHERE message -> \'payload\' -> \'record\' ->> \'id\' = $1', [userId]).catch(() => {})
      await setupClient.query('DELETE FROM pgmq.q_on_user_delete WHERE message -> \'payload\' -> \'old_record\' ->> \'id\' = $1', [userId]).catch(() => {})
      client1.release()
      client2.release()
      setupClient.release()
    }
  })

  it('atomically reserves expired leases with FOR UPDATE SKIP LOCKED across two connections', async () => {
    const suffix = randomUUID()
    const user1 = randomUUID()
    const user2 = randomUUID()
    const lease1 = `l_skip_1_${suffix}`
    const lease2 = `l_skip_2_${suffix}`
    const email1 = `skip-1-${suffix}@example.com`
    const email2 = `skip-2-${suffix}@example.com`
    const nowIso = '2026-12-23T18:00:00.000Z'
    const leaseExpiresAt = '2026-12-23T19:00:00.000Z'
    const setupClient = await pool.connect()
    const client1 = await pool.connect()
    const client2 = await pool.connect()

    try {
      await setupClient.query('BEGIN')
      try {
        await seedLease(setupClient, lease1, user1, [email1], '2020-01-01T00:00:00.000Z')
        await seedLease(setupClient, lease2, user2, [email2], '2020-01-01T00:01:00.000Z')
        await setupClient.query('COMMIT')
      }
      catch (err) {
        await setupClient.query('ROLLBACK').catch(() => {})
        throw err
      }

      // Connection 1 reserves lease1 uncommitted; connection 2 must skip it and claim lease2 immediately.
      await client1.query('BEGIN')
      const claimed1 = await claimExpiredUserAhaEmailSyncLease.run(client1, {
        sweepToken: `tok-1-${suffix}`,
        leaseExpiresAt,
        nowIso,
      })
      expect(claimed1?.lease_key).toBe(lease1)
      expect(claimed1?.user_id).toBe(user1)
      expect(claimed1?.all_aliases).toEqual([email1])

      await client2.query('BEGIN')
      const claimed2 = await claimExpiredUserAhaEmailSyncLease.run(client2, {
        sweepToken: `tok-2-${suffix}`,
        leaseExpiresAt,
        nowIso,
      })
      expect(claimed2?.lease_key).toBe(lease2)
      expect(claimed2?.user_id).toBe(user2)
      expect(claimed2?.all_aliases).toEqual([email2])

      // Third claim while both rows are locked must return nothing (null/undefined) rather than blocking.
      const claimed3 = await claimExpiredUserAhaEmailSyncLease.run(setupClient, {
        sweepToken: `tok-3-${suffix}`,
        leaseExpiresAt,
        nowIso,
      })
      expect(claimed3 == null || claimed3.lease_key !== lease1 && claimed3.lease_key !== lease2).toBe(true)

      await client1.query('COMMIT')
      await client2.query('COMMIT')

      expect((await readLeaseRow(setupClient, lease1))?.sweep_token).toBe(`tok-1-${suffix}`)
      expect((await readLeaseRow(setupClient, lease2))?.sweep_token).toBe(`tok-2-${suffix}`)
    }
    finally {
      await client1.query('ROLLBACK').catch(() => {})
      await client2.query('ROLLBACK').catch(() => {})
      await setupClient.query('DELETE FROM public.user_aha_email_sync_leases WHERE lease_key = ANY($1::text[])', [[lease1, lease2]]).catch(() => {})
      client1.release()
      client2.release()
      setupClient.release()
    }
  })

  it('enforces sweep_token ownership, creates repair leases on takeover/deletion, and backs off failed rows', async () => {
    await inTransaction(async (client) => {
      const suffix = randomUUID()
      const user1 = randomUUID()
      const user2 = randomUUID()
      const email1 = `sweep-1-${suffix}@example.com`
      const email2 = `sweep-2-${suffix}@example.com`
      const lease1 = `l_sweep_1_${suffix}`
      const lease2 = `l_sweep_2_${suffix}`
      const repairKey = `l_repair_${suffix}`
      const nowIso = '2026-12-23T18:00:00.000Z'
      const leaseExpiresAt = '2026-12-23T19:00:00.000Z'

      await seedUser(client, email1, { intent: 'ota' }, user1)
      await seedLease(client, lease1, user1, [email1], '2020-01-01T00:00:00.000Z')
      await seedLease(client, lease2, user2, [email2], '2020-01-01T00:01:00.000Z')

      const claimed1 = await claimExpiredUserAhaEmailSyncLease.run(client, {
        sweepToken: `tok-owner-${suffix}`,
        leaseExpiresAt,
        nowIso,
      })
      expect(claimed1?.lease_key).toBe(lease1)
      expect(claimed1?.eligible_emails).toEqual([email1])

      // Wrong sweep_token cannot delete or back off lease1.
      const wrongRelease = await releaseSweptUserAhaEmailSyncLease.run(client, {
        leaseKey: lease1,
        userId: user1,
        sweepToken: `tok-wrong-${suffix}`,
        repairLeaseKey: `l_unused_wrong_${suffix}`,
        aliases: [email1],
        expectedAliases: [email1],
        expectedEligibleEmails: [email1],
        leaseExpiresAt,
        sweepAttempts: 0,
      })
      expect(wrongRelease.released).toBe(true)
      expect(await readLeaseRow(client, lease1)).toBeDefined()

      await backoffSweptUserAhaEmailSyncLease.run(client, {
        leaseKey: lease1,
        userId: user1,
        sweepToken: `tok-wrong-${suffix}`,
        repairLeaseKey: `l_unused_bo_wrong_${suffix}`,
        aliases: [email1],
        sweepAttempts: 0,
        preserveOnMissing: false,
        backoffUntil: '2026-12-23T18:05:00.000Z',
      })
      expect((await readLeaseRow(client, lease1))?.sweep_token).toBe(`tok-owner-${suffix}`)
      expect((await readLeaseRow(client, lease1))?.sweep_attempts).toBe(0)
      expect(await readLeaseRow(client, `l_unused_bo_wrong_${suffix}`)).toBeUndefined()

      // Wrong sweep_token WITH preserveOnMissing leaves the new owner untouched and inserts a distinct backed-off repair lease.
      const boRepairKey = `l_bo_repair_${suffix}`
      const boRepair = await backoffSweptUserAhaEmailSyncLease.run(client, {
        leaseKey: lease1,
        userId: user1,
        sweepToken: `tok-wrong-${suffix}`,
        repairLeaseKey: boRepairKey,
        aliases: [`  ${email1.toUpperCase()}  `, ''],
        sweepAttempts: 2,
        preserveOnMissing: true,
        backoffUntil: '2026-12-23T18:10:00.000Z',
      })
      expect(boRepair?.lease_key).toBe(boRepairKey)
      expect((await readLeaseRow(client, lease1))?.sweep_token).toBe(`tok-owner-${suffix}`)
      const boRepairRow = await readLeaseRow(client, boRepairKey)
      expect(boRepairRow?.sweep_token).toBeNull()
      expect(boRepairRow?.sweep_attempts).toBe(3)
      expect(boRepairRow?.aliases).toEqual([email1])
      expect(boRepairRow?.expires_at.toISOString()).toBe('2026-12-23T18:10:00.000Z')

      // Retrying backoff with the same repairLeaseKey after a lost ACK does not throw or create a duplicate row.
      const boRepairReplay = await backoffSweptUserAhaEmailSyncLease.run(client, {
        leaseKey: lease1,
        userId: user1,
        sweepToken: `tok-wrong-${suffix}`,
        repairLeaseKey: boRepairKey,
        aliases: [`  ${email1.toUpperCase()}  `, ''],
        sweepAttempts: 2,
        preserveOnMissing: true,
        backoffUntil: '2026-12-23T18:10:00.000Z',
      })
      expect(boRepairReplay?.lease_key).toBe(boRepairKey)
      expect(boRepairReplay?.sweep_attempts).toBe(3)
      expect(await readLeaseKeys(client, user1)).toEqual([lease1, boRepairKey].sort(compareStrings))
      await client.query('DELETE FROM public.user_aha_email_sync_leases WHERE lease_key = $1', [boRepairKey])

      // Changed eligibility while still owner renews lease1 in place without creating a repair lease.
      await client.query('UPDATE public.users SET onboarding = $2::jsonb WHERE id = $1', [user1, JSON.stringify({})])
      const renewed = await releaseSweptUserAhaEmailSyncLease.run(client, {
        leaseKey: lease1,
        userId: user1,
        sweepToken: `tok-owner-${suffix}`,
        repairLeaseKey: `l_unused_renew_${suffix}`,
        aliases: [email1],
        expectedAliases: [email1],
        expectedEligibleEmails: [email1],
        leaseExpiresAt: '2026-12-23T19:30:00.000Z',
        sweepAttempts: 0,
      })
      expect(renewed.released).toBe(false)
      expect(renewed.active_lease_key).toBe(lease1)
      expect(renewed.eligible_emails).toEqual([])
      expect(await readLeaseRow(client, `l_unused_renew_${suffix}`)).toBeUndefined()

      // Backing off lease1 clears sweep_token, increments sweep_attempts, and lets lease2 advance.
      await backoffSweptUserAhaEmailSyncLease.run(client, {
        leaseKey: lease1,
        userId: user1,
        sweepToken: `tok-owner-${suffix}`,
        repairLeaseKey: `l_unused_bo_owner_${suffix}`,
        aliases: [email1],
        sweepAttempts: 0,
        preserveOnMissing: true,
        backoffUntil: '2026-12-23T18:05:00.000Z',
      })
      expect(await readLeaseRow(client, `l_unused_bo_owner_${suffix}`)).toBeUndefined()
      const backedOffRow = await readLeaseRow(client, lease1)
      expect(backedOffRow?.sweep_token).toBeNull()
      expect(backedOffRow?.sweep_attempts).toBe(1)

      // Retrying backoff with the same params after a lost ACK hits already_backed_off without incrementing or duplicating.
      const backedOffReplay = await backoffSweptUserAhaEmailSyncLease.run(client, {
        leaseKey: lease1,
        userId: user1,
        sweepToken: `tok-owner-${suffix}`,
        repairLeaseKey: `l_unused_bo_owner_${suffix}`,
        aliases: [email1],
        sweepAttempts: 0,
        preserveOnMissing: true,
        backoffUntil: '2026-12-23T18:05:00.000Z',
      })
      expect(backedOffReplay?.lease_key).toBe(lease1)
      expect(backedOffReplay?.sweep_attempts).toBe(1)
      expect(await readLeaseRow(client, `l_unused_bo_owner_${suffix}`)).toBeUndefined()
      expect((await readLeaseRow(client, lease1))?.sweep_attempts).toBe(1)

      const claimed2 = await claimExpiredUserAhaEmailSyncLease.run(client, {
        sweepToken: `tok-2-${suffix}`,
        leaseExpiresAt,
        nowIso,
      })
      expect(claimed2?.lease_key).toBe(lease2)

      // Correct owner with matching state deletes lease2.
      const released2 = await releaseSweptUserAhaEmailSyncLease.run(client, {
        leaseKey: lease2,
        userId: user2,
        sweepToken: `tok-2-${suffix}`,
        repairLeaseKey: `l_unused_del_${suffix}`,
        aliases: [email2],
        expectedAliases: [email2],
        expectedEligibleEmails: [],
        leaseExpiresAt,
        sweepAttempts: 0,
      })
      expect(released2.released).toBe(true)
      expect(await readLeaseRow(client, lease2)).toBeUndefined()

      // If lease1 was already deleted or stolen before changed-state release, a durable repair lease is created.
      await client.query('DELETE FROM public.user_aha_email_sync_leases WHERE lease_key = $1', [lease1])
      const recreated = await releaseSweptUserAhaEmailSyncLease.run(client, {
        leaseKey: lease1,
        userId: user1,
        sweepToken: `tok-stale-owner-${suffix}`,
        repairLeaseKey: repairKey,
        aliases: [email1],
        expectedAliases: [email1],
        expectedEligibleEmails: [email1],
        leaseExpiresAt,
        sweepAttempts: 1,
      })
      expect(recreated.released).toBe(false)
      expect(recreated.active_lease_key).toBe(repairKey)
      const repairRow = await readLeaseRow(client, repairKey)
      expect(repairRow?.user_id).toBe(user1)
      expect(repairRow?.aliases).toEqual([email1])
      expect(repairRow?.sweep_token).toBe(`tok-stale-owner-${suffix}`)
      expect(repairRow?.sweep_attempts).toBe(1)

      // Calling backoffSwept with the same repairLeaseKey backs off the reserved repair row in place (0 duplicates).
      const inPlaceRepair = await backoffSweptUserAhaEmailSyncLease.run(client, {
        leaseKey: lease1,
        userId: user1,
        sweepToken: `tok-stale-owner-${suffix}`,
        repairLeaseKey: repairKey,
        aliases: [email1],
        sweepAttempts: 1,
        preserveOnMissing: true,
        backoffUntil: '2026-12-23T18:15:00.000Z',
      })
      expect(inPlaceRepair?.lease_key).toBe(repairKey)
      const inPlaceRow = await readLeaseRow(client, repairKey)
      expect(inPlaceRow?.sweep_token).toBeNull()
      expect(inPlaceRow?.last_backoff_token).toBe(repairKey)
      expect(inPlaceRow?.sweep_attempts).toBe(2)
      expect(await readLeaseKeys(client, user1)).toEqual([repairKey])
    })
  })

  it('prefers an already-committed unreserved fallback lease even after the sweeper deletes the original key', async () => {
    await inTransaction(async (client) => {
      const suffix = randomUUID()
      const emailA = `fb-del-${suffix}@example.com`
      const userA = await seedUser(client, emailA, { intent: 'ota' })
      const origKey = `l_fb_orig_${suffix}`
      const fbKey = `l_fb_alt_${suffix}`
      const nowIso = '2026-12-23T18:00:00.000Z'

      await seedLease(client, origKey, userA, [emailA], '2026-12-23T19:00:00.000Z')
      await client.query(
        'UPDATE public.user_aha_email_sync_leases SET sweep_token = $2 WHERE lease_key = $1',
        [origKey, `tok-${suffix}`],
      )

      const first = await claimUserAhaEmailSyncLease.run(client, {
        userId: userA,
        leaseKey: origKey,
        fallbackLeaseKey: fbKey,
        aliases: [emailA],
        leaseExpiresAt: '2026-12-23T19:30:00.000Z',
        nowIso,
      })
      expect(first.active_lease_key).toBe(fbKey)

      // Sweeper finishes and deletes origKey before a lost-ACK replay of claim arrives.
      await client.query('DELETE FROM public.user_aha_email_sync_leases WHERE lease_key = $1', [origKey])

      const replay = await claimUserAhaEmailSyncLease.run(client, {
        userId: userA,
        leaseKey: origKey,
        fallbackLeaseKey: fbKey,
        aliases: [emailA],
        leaseExpiresAt: '2026-12-23T19:35:00.000Z',
        nowIso,
      })
      expect(replay.active_lease_key).toBe(fbKey)
      expect(await readLeaseKeys(client, userA)).toEqual([fbKey])
    })
  })

  it('does not let another worker backoff suppress Sweep A repair during an in-flight foreground release', async () => {
    await inTransaction(async (client) => {
      const suffix = randomUUID()
      const email1 = `ab-rev-${suffix}@example.com`
      const user1 = await seedUser(client, email1, { intent: 'ota' })
      const leaseE = `l_ab_e_${suffix}`
      const repairA = `l_ab_rep_a_${suffix}`
      const repairB = `l_ab_rep_b_${suffix}`
      const nowIso = '2026-12-23T18:00:00.000Z'

      await seedLease(client, leaseE, user1, [email1], '2026-12-23T16:00:00.000Z')

      // Sweep A claims E and stalls.
      const claimA = await claimExpiredUserAhaEmailSyncLease.run(client, {
        sweepToken: `tok-a-${suffix}`,
        leaseExpiresAt: '2026-12-23T17:00:00.000Z',
        nowIso: '2026-12-23T16:01:00.000Z',
      })
      expect(claimA?.lease_key).toBe(leaseE)

      // E expires, user revokes intent, Sweep B claims E and backs off (setting last_backoff_token = repairB).
      await client.query('UPDATE public.users SET onboarding = $2::jsonb WHERE id = $1', [user1, JSON.stringify({})])
      await client.query('UPDATE public.user_aha_email_sync_leases SET expires_at = $2::timestamptz WHERE lease_key = $1', [leaseE, '2026-12-23T17:05:00.000Z'])
      const claimB = await claimExpiredUserAhaEmailSyncLease.run(client, {
        sweepToken: `tok-b-${suffix}`,
        leaseExpiresAt: '2026-12-23T17:30:00.000Z',
        nowIso: '2026-12-23T17:10:00.000Z',
      })
      expect(claimB?.lease_key).toBe(leaseE)
      await backoffSweptUserAhaEmailSyncLease.run(client, {
        leaseKey: leaseE,
        userId: user1,
        sweepToken: `tok-b-${suffix}`,
        repairLeaseKey: repairB,
        aliases: [email1],
        sweepAttempts: 0,
        preserveOnMissing: true,
        backoffUntil: '2026-12-23T17:20:00.000Z',
      })
      expect((await readLeaseRow(client, leaseE))?.last_backoff_token).toBe(repairB)

      // B's backoff expires; foreground F claims E (putting E in expired_lease_keys).
      const fgKey = `l_ab_fg_${suffix}`
      const claimF = await claimUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey: fgKey,
        fallbackLeaseKey: `${fgKey}_fb`,
        aliases: [email1],
        leaseExpiresAt: '2026-12-23T19:00:00.000Z',
        nowIso,
      })
      expect(claimF.expired_lease_keys).toEqual([leaseE])

      // Before F releases, Sweep A backs off after ambiguous Bento failure: MUST create repairA (NOT match repairB!).
      const backoffA = await backoffSweptUserAhaEmailSyncLease.run(client, {
        leaseKey: leaseE,
        userId: user1,
        sweepToken: `tok-a-${suffix}`,
        repairLeaseKey: repairA,
        aliases: [email1],
        sweepAttempts: 0,
        preserveOnMissing: true,
        backoffUntil: '2026-12-23T18:05:00.000Z',
      })
      expect(backoffA?.lease_key).toBe(repairA)
      const repairARow = await readLeaseRow(client, repairA)
      expect(repairARow?.sweep_token).toBeNull()
      expect(repairARow?.last_backoff_token).toBe(repairA)
      expect(repairARow?.expires_at.toISOString()).toBe('2026-12-23T18:05:00.000Z')

      // F finishes and releases both fgKey and expired leaseE; repairA MUST survive!
      const relF = await releaseUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey: fgKey,
        aliases: [email1],
        expiredLeaseKeys: [leaseE],
        expiredLeaseRevisions: [(claimF.expired_lease_revisions as string[])[0]!],
        expectedLeaseRevision: claimF.active_lease_revision ?? '0',
        expectedUserExists: claimF.user_exists,
        expectedEmail: claimF.user_email,
        expectedEligible: claimF.user_eligible,
        expectedAliases: claimF.all_aliases.filter((v): v is string => v !== null),
        expectedEligibleEmails: [],
        nowIso,
      })
      expect(relF.released).toBe(true)
      expect(await readLeaseKeys(client, user1)).toEqual([repairA])
    })
  })

  it('prevents older foreground release from deleting a newer sweeper backoff on both active and expired keys', async () => {
    await inTransaction(async (client) => {
      const suffix = randomUUID()
      const email1 = `rev-guard-${suffix}@example.com`
      const user1 = await seedUser(client, email1, {})
      const leaseE = `l_rev_e_${suffix}`
      const repairA = `l_rev_rep_a_${suffix}`
      const nowIso = '2026-12-23T18:00:00.000Z'

      // Variant 1: F claims E while ineligible and stalls; E expires, Sweep A claims & backs off in place (advancing sequence revision).
      const claimF1 = await claimUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey: leaseE,
        fallbackLeaseKey: `${leaseE}_fb`,
        aliases: [email1],
        leaseExpiresAt: '2026-12-23T17:00:00.000Z',
        nowIso: '2026-12-23T16:00:00.000Z',
      })
      const revF1 = claimF1.active_lease_revision ?? '0'
      expect(BigInt(revF1)).toBeGreaterThanOrEqual(1n)

      const claimA1 = await claimExpiredUserAhaEmailSyncLease.run(client, {
        sweepToken: `tok-a1-${suffix}`,
        leaseExpiresAt: '2026-12-23T18:30:00.000Z',
        nowIso: '2026-12-23T17:10:00.000Z',
      })
      expect(claimA1?.lease_key).toBe(leaseE)
      await backoffSweptUserAhaEmailSyncLease.run(client, {
        leaseKey: leaseE,
        userId: user1,
        sweepToken: `tok-a1-${suffix}`,
        repairLeaseKey: repairA,
        aliases: [email1],
        sweepAttempts: 0,
        preserveOnMissing: true,
        backoffUntil: '2026-12-23T18:20:00.000Z',
      })
      const rowAfterA1 = await readLeaseRow(client, leaseE)
      const revAfterA1 = rowAfterA1!.revision
      expect(BigInt(revAfterA1)).toBeGreaterThan(BigInt(revF1))
      expect(rowAfterA1?.last_backoff_token).toBe(repairA)

      const relF1 = await releaseUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey: leaseE,
        aliases: [email1],
        expiredLeaseKeys: [],
        expiredLeaseRevisions: [],
        expectedLeaseRevision: revF1,
        expectedUserExists: true,
        expectedEmail: email1,
        expectedEligible: false,
        expectedAliases: [email1],
        expectedEligibleEmails: [],
        nowIso,
      })
      expect(relF1.released).toBe(true)
      expect((await readLeaseRow(client, leaseE))?.revision).toBe(revAfterA1)

      // Variant 2: F2 collects expired E at revAfterA1; Sweep A2 claims & backs off E; backoff expires; F2 releases.
      await client.query('UPDATE public.user_aha_email_sync_leases SET expires_at = $2::timestamptz WHERE lease_key = $1', [leaseE, '2026-12-23T17:00:00.000Z'])
      const fgKey2 = `l_rev_fg2_${suffix}`
      const claimF2 = await claimUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey: fgKey2,
        fallbackLeaseKey: `${fgKey2}_fb`,
        aliases: [email1],
        leaseExpiresAt: '2026-12-23T19:00:00.000Z',
        nowIso,
      })
      expect(claimF2.expired_lease_keys).toEqual([leaseE])
      expect(claimF2.expired_lease_revisions).toEqual([revAfterA1])

      const claimA2 = await claimExpiredUserAhaEmailSyncLease.run(client, {
        sweepToken: `tok-a2-${suffix}`,
        leaseExpiresAt: '2026-12-23T18:30:00.000Z',
        nowIso,
      })
      expect(claimA2?.lease_key).toBe(leaseE)
      await backoffSweptUserAhaEmailSyncLease.run(client, {
        leaseKey: leaseE,
        userId: user1,
        sweepToken: `tok-a2-${suffix}`,
        repairLeaseKey: `l_rev_rep_a2_${suffix}`,
        aliases: [email1],
        sweepAttempts: 1,
        preserveOnMissing: true,
        backoffUntil: '2026-12-23T18:05:00.000Z',
      })
      const revAfterA2 = (await readLeaseRow(client, leaseE))!.revision
      expect(BigInt(revAfterA2)).toBeGreaterThan(BigInt(revAfterA1))

      // F2 releases AFTER A2's backoff expires: fgKey2 is deleted, while E (revAfterA2) survives!
      const relF2 = await releaseUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey: fgKey2,
        aliases: [email1],
        expiredLeaseKeys: [leaseE],
        expiredLeaseRevisions: [revAfterA1],
        expectedLeaseRevision: claimF2.active_lease_revision ?? '0',
        expectedUserExists: true,
        expectedEmail: email1,
        expectedEligible: false,
        expectedAliases: [email1],
        expectedEligibleEmails: [],
        nowIso: '2026-12-23T18:10:00.000Z',
      })
      expect(relF2.released).toBe(true)
      expect(await readLeaseRow(client, fgKey2)).toBeUndefined()
      expect((await readLeaseRow(client, leaseE))?.revision).toBe(revAfterA2)
    })
  })

  it('never reuses revision after a lease is deleted and reinserted with the same key', async () => {
    await inTransaction(async (client) => {
      const suffix = randomUUID()
      const email1 = `reinsert-a-${suffix}@example.com`
      const emailOld = `reinsert-old-${suffix}@example.com`
      const user1 = await seedUser(client, email1, { intent: 'ota' })
      const leaseE = `l_reinsert_e_${suffix}`
      const fgKey = `l_reinsert_f_${suffix}`

      // 1. Eligible foreground delivery claims E at rev1; later eligibility turns off and E expires.
      const claimE1 = await claimUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey: leaseE,
        fallbackLeaseKey: `${leaseE}_fb`,
        aliases: [email1],
        leaseExpiresAt: '2026-12-23T11:00:00.000Z',
        nowIso: '2026-12-23T10:00:00.000Z',
      })
      const rev1 = claimE1.active_lease_revision ?? '0'
      await client.query('UPDATE public.users SET onboarding = $2::jsonb WHERE id = $1', [user1, JSON.stringify({})])

      // 2. Foreground F observes expired E at rev1.
      const claimF = await claimUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey: fgKey,
        fallbackLeaseKey: `${fgKey}_fb`,
        aliases: [email1],
        leaseExpiresAt: '2026-12-23T12:00:00.000Z',
        nowIso: '2026-12-23T11:01:00.000Z',
      })
      expect(claimF.expired_lease_keys).toEqual([leaseE])
      expect(claimF.expired_lease_revisions).toEqual([rev1])

      // 3. Sweeper claims and successfully deletes E.
      const sweep1 = await claimExpiredUserAhaEmailSyncLease.run(client, {
        sweepToken: `tok-reinsert-1-${suffix}`,
        leaseExpiresAt: '2026-12-23T12:02:00.000Z',
        nowIso: '2026-12-23T11:02:00.000Z',
      })
      expect(sweep1?.lease_key).toBe(leaseE)
      const relSweep1 = await releaseSweptUserAhaEmailSyncLease.run(client, {
        leaseKey: leaseE,
        userId: user1,
        sweepToken: `tok-reinsert-1-${suffix}`,
        repairLeaseKey: `l_reinsert_rep_${suffix}`,
        aliases: [email1],
        expectedAliases: [email1],
        expectedEligibleEmails: [],
        leaseExpiresAt: '2026-12-23T12:02:00.000Z',
        sweepAttempts: 0,
      })
      expect(relSweep1.released).toBe(true)
      expect(await readLeaseRow(client, leaseE)).toBeUndefined()

      // 4. Delayed E preservation claim recreates E with the same key and both aliases -> must get rev2 > rev1.
      const recreated = await claimUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey: leaseE,
        fallbackLeaseKey: `${leaseE}_fb`,
        aliases: [email1, emailOld],
        leaseExpiresAt: '2026-12-23T12:03:00.000Z',
        nowIso: '2026-12-23T11:03:00.000Z',
      })
      const rev2 = recreated.active_lease_revision ?? '0'
      expect(BigInt(rev2)).toBeGreaterThan(BigInt(rev1))

      // 5. F releases after recreated E expires using stale pair (E, rev1) -> recreated E MUST survive!
      const relF = await releaseUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey: fgKey,
        aliases: [email1],
        expiredLeaseKeys: [leaseE],
        expiredLeaseRevisions: [rev1],
        expectedLeaseRevision: claimF.active_lease_revision ?? '0',
        expectedUserExists: true,
        expectedEmail: email1,
        expectedEligible: false,
        expectedAliases: [email1],
        expectedEligibleEmails: [],
        nowIso: '2026-12-23T12:04:00.000Z',
      })
      expect(relF.released).toBe(false)
      const survived = await readLeaseRow(client, leaseE)
      expect(survived?.revision).toBe(rev2)
      expect(survived?.aliases).toEqual([email1, emailOld].sort(compareStrings))

      // Even if state matches (both aliases passed as expected), stale rev1 still cannot delete E.
      const relFMatching = await releaseUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey: fgKey,
        aliases: [email1, emailOld],
        expiredLeaseKeys: [leaseE],
        expiredLeaseRevisions: [rev1],
        expectedLeaseRevision: claimF.active_lease_revision ?? '0',
        expectedUserExists: true,
        expectedEmail: email1,
        expectedEligible: false,
        expectedAliases: [email1, emailOld].sort(compareStrings),
        expectedEligibleEmails: [],
        nowIso: '2026-12-23T12:04:00.000Z',
      })
      expect(relFMatching.released).toBe(true)
      expect((await readLeaseRow(client, leaseE))?.revision).toBe(rev2)
      expect(await readLeaseKeys(client, user1)).toEqual([leaseE])

      // 6. A later sweep claims and removes recreated E cleanly.
      const sweep2 = await claimExpiredUserAhaEmailSyncLease.run(client, {
        sweepToken: `tok-reinsert-2-${suffix}`,
        leaseExpiresAt: '2026-12-23T13:05:00.000Z',
        nowIso: '2026-12-23T12:05:00.000Z',
      })
      expect(sweep2?.lease_key).toBe(leaseE)
      const relSweep2 = await releaseSweptUserAhaEmailSyncLease.run(client, {
        leaseKey: leaseE,
        userId: user1,
        sweepToken: `tok-reinsert-2-${suffix}`,
        repairLeaseKey: `l_reinsert_rep2_${suffix}`,
        aliases: [email1, emailOld],
        expectedAliases: [email1, emailOld].sort(compareStrings),
        expectedEligibleEmails: [],
        leaseExpiresAt: '2026-12-23T13:05:00.000Z',
        sweepAttempts: 0,
      })
      expect(relSweep2.released).toBe(true)
      expect(await readLeaseKeys(client, user1)).toEqual([])
    })
  })

  it('deduplicates overlapping backoff retries across two connections starting before commit', async () => {
    const suffix = randomUUID()
    const userId = randomUUID()
    const email = `bo-conc-${suffix}@example.com`
    const leaseE = `l_bo_conc_${suffix}`
    const repairKey = `l_bo_conc_rep_${suffix}`
    const sweepToken = `tok-bo-conc-${suffix}`
    const backoffUntil = '2026-12-23T18:05:00.000Z'
    const setupClient = await pool.connect()
    const client1 = await pool.connect()
    const client2 = await pool.connect()
    let bo2Promise: Promise<unknown> | undefined

    try {
      await setupClient.query('BEGIN')
      try {
        await seedLease(setupClient, leaseE, userId, [email], '2026-12-23T19:00:00.000Z')
        await setupClient.query(
          'UPDATE public.user_aha_email_sync_leases SET sweep_token = $2 WHERE lease_key = $1',
          [leaseE, sweepToken],
        )
        await setupClient.query('COMMIT')
      }
      catch (err) {
        await setupClient.query('ROLLBACK').catch(() => {})
        throw err
      }
      const client2Pid = (await client2.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid

      // Connection 1 backs off leaseE uncommitted (holding the row lock).
      await client1.query('BEGIN')
      const bo1 = await backoffSweptUserAhaEmailSyncLease.run(client1, {
        leaseKey: leaseE,
        userId,
        sweepToken,
        repairLeaseKey: repairKey,
        aliases: [email],
        sweepAttempts: 0,
        preserveOnMissing: true,
        backoffUntil,
      })
      expect(bo1?.lease_key).toBe(leaseE)

      // Connection 2 starts the identical backoff concurrently BEFORE client1 commits.
      bo2Promise = backoffSweptUserAhaEmailSyncLease.run(client2, {
        leaseKey: leaseE,
        userId,
        sweepToken,
        repairLeaseKey: repairKey,
        aliases: [email],
        sweepAttempts: 0,
        preserveOnMissing: true,
        backoffUntil,
      })

      let blocked = false
      for (let i = 0; i < 100; i++) {
        const res = await setupClient.query<{ blocked: boolean }>(
          'SELECT (wait_event_type = \'Lock\') AS blocked FROM pg_stat_activity WHERE pid = $1',
          [client2Pid],
        )
        if (res.rows[0]?.blocked) {
          blocked = true
          break
        }
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      expect(blocked).toBe(true)

      await client1.query('COMMIT')
      await bo2Promise

      // Unique partial index on last_backoff_token + ON CONFLICT DO NOTHING must keep exactly ONE row.
      expect(await readLeaseKeys(setupClient, userId)).toEqual([leaseE])
      const row = await readLeaseRow(setupClient, leaseE)
      expect(row?.sweep_token).toBeNull()
      expect(row?.sweep_attempts).toBe(1)
      expect(row?.last_backoff_token).toBe(repairKey)

      // Third replay after commit hits already_backed_off and still keeps exactly ONE row.
      const bo3 = await backoffSweptUserAhaEmailSyncLease.run(setupClient, {
        leaseKey: leaseE,
        userId,
        sweepToken,
        repairLeaseKey: repairKey,
        aliases: [email],
        sweepAttempts: 0,
        preserveOnMissing: true,
        backoffUntil,
      })
      expect(bo3?.lease_key).toBe(leaseE)
      expect(bo3?.sweep_attempts).toBe(1)
      expect(await readLeaseKeys(setupClient, userId)).toEqual([leaseE])
    }
    finally {
      await client1.query('ROLLBACK').catch(() => {})
      if (bo2Promise)
        await bo2Promise.catch(() => {})
      await setupClient.query('DELETE FROM public.user_aha_email_sync_leases WHERE user_id = $1', [userId]).catch(() => {})
      client1.release()
      client2.release()
      setupClient.release()
    }
  })
})
