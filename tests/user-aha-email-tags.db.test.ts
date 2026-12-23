import type { PoolClient } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import type { JsonInput } from 'reylo'
import { randomUUID } from 'node:crypto'
import { Pool } from '../supabase/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { afterAll, describe, expect, it } from 'vitest'
import {
  listUsersByNormalizedEmails,
  recordUserAhaEmailPendingAliases,
  retireUserLegacyAhaEmailSync,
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

describe('user Aha email tag queries', () => {
  it('matches normalized emails across multiple user rows', async () => {
    await inTransaction(async (client) => {
      const suffix = randomUUID()
      const sharedEmail = `Shared-${suffix}@Example.com`
      const otherEmail = `Other-${suffix}@Example.com`
      const user1 = await seedUser(client, `  ${sharedEmail}  `, { intent: 'ota' })
      const user2 = await seedUser(client, sharedEmail.toLowerCase(), { intent: 'builder' })
      await seedUser(client, otherEmail, {})

      const rows = await listUsersByNormalizedEmails.run(client, {
        emails: [sharedEmail.trim().toLowerCase()],
      })

      expect(rows.map(row => row.id).sort(compareStrings)).toEqual([user1, user2].sort(compareStrings))
      expect(rows.every(row => row.normalized_email === sharedEmail.trim().toLowerCase())).toBe(true)
    })
  })

  it('merges pending out-of-payload aliases with CAS guards and retires cleanly for branch A and non-A', async () => {
    await inTransaction(async (client) => {
      const suffix = randomUUID()
      const emailA = `aha-pend-a-${suffix}@example.com`
      const alias1 = `  Old-1-${suffix}@Example.com `
      const alias2 = `old-2-${suffix}@example.com`
      const expectedMerged = [alias1.trim().toLowerCase(), alias2].sort(compareStrings)

      const userA = await seedUser(client, emailA, {
        intent: 'ota',
        abtests: { new_emails: { branch: 'A' } },
        abtests_bento_sync: { email: emailA, cleanup_emails: [alias1.trim().toLowerCase()], retired: true },
      })

      // CAS miss on wrong email leaves row untouched.
      const missedEmail = await recordUserAhaEmailPendingAliases.run(client, {
        userId: userA,
        expectedEmail: `wrong-${suffix}@example.com`,
        expectedEligible: true,
        aliases: [alias2],
      })
      expect(missedEmail).toBeNull()

      // CAS miss on wrong eligibility leaves row untouched.
      const missedEligibility = await recordUserAhaEmailPendingAliases.run(client, {
        userId: userA,
        expectedEmail: emailA,
        expectedEligible: false,
        aliases: [alias2],
      })
      expect(missedEligibility).toBeNull()

      const recordedA = await recordUserAhaEmailPendingAliases.run(client, {
        userId: userA,
        expectedEmail: emailA,
        expectedEligible: true,
        aliases: [alias1, alias2, '   '],
      })
      expect(recordedA?.bento_sync).toEqual({
        email: emailA,
        pending: true,
        cleanup_emails: expectedMerged,
      })

      const retiredA = await retireUserLegacyAhaEmailSync.run(client, {
        userId: userA,
        expectedEmail: emailA,
        expectedEligible: true,
        hasExpectedBentoSync: true,
        expectedBentoSync: recordedA!.bento_sync as JsonInput,
      })
      expect(retiredA).toEqual({ id: userA })
      const afterA = (await client.query<{ onboarding: Record<string, unknown> }>('SELECT onboarding FROM public.users WHERE id = $1', [userA])).rows[0]
      expect(afterA?.onboarding).toEqual({ intent: 'ota', abtests: { new_emails: { branch: 'A' } } })

      const emailC = `aha-pend-c-${suffix}@example.com`
      const userC = await seedUser(client, emailC, {
        intent: 'ota',
        abtests: { new_emails: { branch: 'C' } },
        abtests_bento_sync: { retired: true },
      })
      const recordedC = await recordUserAhaEmailPendingAliases.run(client, {
        userId: userC,
        expectedEmail: emailC,
        expectedEligible: true,
        aliases: [alias2],
      })
      expect(recordedC?.bento_sync).toEqual({
        pending: true,
        cleanup_emails: [alias2],
      })

      const retiredC = await retireUserLegacyAhaEmailSync.run(client, {
        userId: userC,
        expectedEmail: emailC,
        expectedEligible: true,
        hasExpectedBentoSync: true,
        expectedBentoSync: recordedC!.bento_sync as JsonInput,
      })
      expect(retiredC).toEqual({ id: userC })
      const afterC = (await client.query<{ onboarding: Record<string, unknown> }>('SELECT onboarding FROM public.users WHERE id = $1', [userC])).rows[0]
      expect(afterC?.onboarding).toEqual({
        intent: 'ota',
        abtests: { new_emails: { branch: 'C' } },
        abtests_bento_sync: { retired: true },
      })
    })
  })

  it('removes abtests_bento_sync for branch A and persists retired marker for legacy non-A branches with CAS guards', async () => {
    await inTransaction(async (client) => {
      const suffix = randomUUID()
      const emailA = `aha-a-${suffix}@example.com`
      const pendingA = { pending: true, email: emailA, cleanup_emails: [`old-${suffix}@example.com`] }
      const userA = await seedUser(client, emailA, {
        intent: 'ota',
        abtests: { new_emails: { branch: 'A' } },
        abtests_bento_sync: pendingA,
      })

      // Mismatched expected email must miss.
      const missed = await retireUserLegacyAhaEmailSync.run(client, {
        userId: userA,
        expectedEmail: `wrong-${suffix}@example.com`,
        expectedEligible: true,
        hasExpectedBentoSync: true,
        expectedBentoSync: pendingA as JsonInput,
      })
      expect(missed).toBeNull()

      const retiredA = await retireUserLegacyAhaEmailSync.run(client, {
        userId: userA,
        expectedEmail: emailA,
        expectedEligible: true,
        hasExpectedBentoSync: true,
        expectedBentoSync: pendingA as JsonInput,
      })
      expect(retiredA).toEqual({ id: userA })
      const afterA = (await client.query<{ onboarding: Record<string, unknown> }>('SELECT onboarding FROM public.users WHERE id = $1', [userA])).rows[0]
      expect(afterA?.onboarding).toEqual({ intent: 'ota', abtests: { new_emails: { branch: 'A' } } })

      const emailC = `aha-c-${suffix}@example.com`
      const userC = await seedUser(client, emailC, {
        intent: 'ota',
        abtests: { new_emails: { branch: 'C' } },
      })
      const retiredC = await retireUserLegacyAhaEmailSync.run(client, {
        userId: userC,
        expectedEmail: emailC,
        expectedEligible: true,
        hasExpectedBentoSync: false,
      })
      expect(retiredC).toEqual({ id: userC })
      const afterC = (await client.query<{ onboarding: Record<string, unknown> }>('SELECT onboarding FROM public.users WHERE id = $1', [userC])).rows[0]
      expect(afterC?.onboarding).toEqual({
        intent: 'ota',
        abtests: { new_emails: { branch: 'C' } },
        abtests_bento_sync: { retired: true },
      })
    })
  })
})
