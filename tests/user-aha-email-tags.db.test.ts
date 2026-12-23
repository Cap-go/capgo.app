import type { PoolClient } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { randomUUID } from 'node:crypto'
import { Pool } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { afterAll, describe, expect, it } from 'vitest'
import {
  claimUserAhaEmailSyncLease,
  releaseUserAhaEmailSyncLease,
} from '../supabase/functions/_backend/utils/billing_queries.generated.ts'
import { POSTGRES_URL } from './test-utils.ts'

const pool = new Pool({ connectionString: POSTGRES_URL, max: 2 })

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

async function seedUser(client: PoolClient, email: string, onboarding: Record<string, unknown>) {
  const id = randomUUID()
  await client.query('INSERT INTO auth.users(id, email) VALUES ($1, $2)', [id, email])
  await client.query('INSERT INTO public.users(id, email, onboarding) VALUES ($1, $2, $3::jsonb)', [id, email, JSON.stringify(onboarding)])
  return id
}

async function readOnboarding(client: PoolClient, id: string) {
  const row = (await client.query<{ onboarding: Record<string, unknown> }>('SELECT onboarding FROM public.users WHERE id = $1', [id])).rows[0]
  return row?.onboarding ?? {}
}

describe('user Aha email tag lease CTE queries', () => {
  it('claims per-message leases, merges legacy aliases, detects cross-user eligible owners, and handles deleted users', async () => {
    await inTransaction(async (client) => {
      const suffix = randomUUID()
      const emailA = `lease-a-${suffix}@example.com`
      const emailB = `lease-b-${suffix}@example.com`
      const emailOld = `lease-old-${suffix}@example.com`
      const emailLegacy = `lease-leg-${suffix}@example.com`

      const user1 = await seedUser(client, `  ${emailB.toUpperCase()}  `, {
        abtests: { new_emails: { branch: 'C' } },
        abtests_bento_sync: {
          retired: true,
          email: emailLegacy,
          cleanup_emails: [emailOld],
          leases: {
            l_existing: { emails: [`lease-sib-${suffix}@example.com`], expires_at: '2099-01-01T00:00:00.000Z' },
          },
        },
      })
      await seedUser(client, emailOld, { intent: 'ota' })
      await seedUser(client, emailOld.toUpperCase(), { intent: 'builder' })

      const claimed = await claimUserAhaEmailSyncLease.run(client, {
        userId: user1,
        leaseKey: 'l_one',
        aliases: [emailA],
        leaseExpiresAt: '2099-01-01T00:00:00.000Z',
      })

      expect(claimed.user_exists).toBe(true)
      expect(claimed.user_email).toBe(emailB)
      expect(claimed.user_eligible).toBe(false)
      const expectedClaimedAliases = [emailA, emailB, emailLegacy, emailOld, `lease-sib-${suffix}@example.com`].sort(compareStrings)
      expect(claimed.all_aliases).toEqual(expectedClaimedAliases)
      expect(claimed.eligible_emails).toEqual([emailOld])

      const onboarding = await readOnboarding(client, user1)
      expect((onboarding.abtests_bento_sync as Record<string, unknown>).retired).toBe(true)
      expect((onboarding.abtests_bento_sync as { leases: Record<string, unknown> }).leases).toEqual({
        l_existing: { emails: [`lease-sib-${suffix}@example.com`], expires_at: '2099-01-01T00:00:00.000Z' },
        l_one: { emails: expectedClaimedAliases, expires_at: '2099-01-01T00:00:00.000Z' },
      })

      // Deleted user path: user_exists is false and eligible other owner is still reported.
      const deletedClaim = await claimUserAhaEmailSyncLease.run(client, {
        userId: randomUUID(),
        leaseKey: 'l_deleted',
        aliases: [emailOld, emailA],
        leaseExpiresAt: '2099-01-01T00:00:00.000Z',
      })
      expect(deletedClaim.user_exists).toBe(false)
      expect(deletedClaim.user_email).toBe('')
      expect(deletedClaim.user_eligible).toBe(false)
      expect(deletedClaim.all_aliases).toEqual([emailA, emailOld].sort(compareStrings))
      expect(deletedClaim.eligible_emails).toEqual([emailOld])
    })
  })

  it('releases only the target lease, preserves concurrent active leases, prunes expired leases, and retires branch A vs non-A', async () => {
    await inTransaction(async (client) => {
      const suffix = randomUUID()
      const emailA = `rel-a-${suffix}@example.com`
      const emailB = `rel-b-${suffix}@example.com`
      const nowIso = '2026-12-23T18:00:00.000Z'

      const userA = await seedUser(client, emailA, {
        intent: 'ota',
        abtests: { new_emails: { branch: 'A' } },
        abtests_bento_sync: {
          pending: true,
          email: emailA,
          cleanup_emails: [emailB],
          leases: {
            l_expired: { emails: [`exp-${suffix}@example.com`], expires_at: '2026-12-23T17:00:00.000Z' },
          },
        },
      })

      const c1 = await claimUserAhaEmailSyncLease.run(client, {
        userId: userA,
        leaseKey: 'l_one',
        aliases: [emailA],
        leaseExpiresAt: '2026-12-23T19:00:00.000Z',
      })
      await claimUserAhaEmailSyncLease.run(client, {
        userId: userA,
        leaseKey: 'l_two',
        aliases: [emailB],
        leaseExpiresAt: '2026-12-23T19:00:00.000Z',
      })

      // Releasing l_two with stale expectedAliases must fail and keep both leases.
      const refused = await releaseUserAhaEmailSyncLease.run(client, {
        userId: userA,
        leaseKey: 'l_two',
        aliases: [emailB],
        expectedUserExists: true,
        expectedEmail: emailA,
        expectedEligible: true,
        expectedAliases: [emailA],
        expectedEligibleEmails: [emailA],
        nowIso,
      })
      expect(refused.released).toBe(false)
      expect((await readOnboarding(client, userA)).abtests_bento_sync).toMatchObject({
        leases: {
          l_one: expect.any(Object),
          l_two: expect.any(Object),
        },
      })

      // Releasing l_two with matching state preserves l_one and prunes l_expired + legacy keys.
      const expectedAll = [emailA, emailB, `exp-${suffix}@example.com`].sort(compareStrings)
      const releasedTwo = await releaseUserAhaEmailSyncLease.run(client, {
        userId: userA,
        leaseKey: 'l_two',
        aliases: [emailB],
        expectedUserExists: true,
        expectedEmail: emailA,
        expectedEligible: true,
        expectedAliases: expectedAll,
        expectedEligibleEmails: [emailA],
        nowIso,
      })
      expect(releasedTwo.released).toBe(true)
      expect((await readOnboarding(client, userA)).abtests_bento_sync).toEqual({
        leases: {
          l_one: { emails: expectedAll, expires_at: '2026-12-23T19:00:00.000Z' },
        },
      })

      // Releasing final lease l_one removes abtests_bento_sync completely for branch A
      // while proving l_one retained all merged aliases after l_two retired.
      expect(c1.user_exists).toBe(true)
      const releasedOne = await releaseUserAhaEmailSyncLease.run(client, {
        userId: userA,
        leaseKey: 'l_one',
        aliases: [emailA],
        expectedUserExists: true,
        expectedEmail: emailA,
        expectedEligible: true,
        expectedAliases: expectedAll,
        expectedEligibleEmails: [emailA],
        nowIso,
      })
      expect(releasedOne.released).toBe(true)
      expect(await readOnboarding(client, userA)).toEqual({
        intent: 'ota',
        abtests: { new_emails: { branch: 'A' } },
      })

      // Non-A branch writes {"retired": true} when last lease releases.
      const emailC = `rel-c-${suffix}@example.com`
      const userC = await seedUser(client, emailC, {
        intent: 'ota',
        abtests: { new_emails: { branch: 'C' } },
      })
      const claimedC = await claimUserAhaEmailSyncLease.run(client, {
        userId: userC,
        leaseKey: 'l_c',
        aliases: [emailC],
        leaseExpiresAt: '2026-12-23T19:00:00.000Z',
      })
      const releasedC = await releaseUserAhaEmailSyncLease.run(client, {
        userId: userC,
        leaseKey: 'l_c',
        aliases: [emailC],
        expectedUserExists: claimedC.user_exists,
        expectedEmail: claimedC.user_email,
        expectedEligible: claimedC.user_eligible,
        expectedAliases: claimedC.all_aliases.filter((v): v is string => v !== null),
        expectedEligibleEmails: [emailC],
        nowIso,
      })
      expect(releasedC.released).toBe(true)
      expect(await readOnboarding(client, userC)).toEqual({
        intent: 'ota',
        abtests: { new_emails: { branch: 'C' } },
        abtests_bento_sync: { retired: true },
      })
    })
  })
})
