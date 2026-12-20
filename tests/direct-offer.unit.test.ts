import type { UserResponse } from '../supabase/functions/_backend/utils/gotrue_admin.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computeNewOrgTrialEnd, DEFAULT_TRIAL_DAYS, getDirectOfferStatus, isDirectOfferMetadata, isDirectOfferUser, MAX_TRIAL_DAYS, parseNewOrgTrialDays, resolveNewOrgTrialEnd } from '../supabase/functions/_backend/utils/direct_offer.ts'
import { isCardTrialEligible, isDelayedTrialCandidate } from '../supabase/functions/_backend/utils/direct_offer_metadata.ts'

describe('direct offer trial', () => {
  it.concurrent('only the literal trial_card and legacy direct values are ad offers', () => {
    expect(isDirectOfferMetadata({ offer: 'trial_card' })).toBe(true)
    expect(isDirectOfferMetadata({ offer: 'direct' })).toBe(true)
    expect(isDirectOfferMetadata({ offer: 'Direct' })).toBe(false)
    expect(isDirectOfferMetadata({ offer: 'trial_card ' })).toBe(false)
    expect(isDirectOfferMetadata({ offer: 'direct ' })).toBe(false)
    expect(isDirectOfferMetadata({ offer: true })).toBe(false)
    expect(isDirectOfferMetadata({})).toBe(false)
    expect(isDirectOfferMetadata(null)).toBe(false)
    expect(isDirectOfferMetadata(undefined)).toBe(false)
  })

  it.concurrent('direct offer orgs get a zero-length trial', () => {
    const now = new Date('2026-10-20T12:00:00.000Z')
    expect(computeNewOrgTrialEnd(true, now).toISOString()).toBe(now.toISOString())
  })

  it.concurrent('other orgs keep the standard trial', () => {
    const now = new Date('2026-10-20T12:00:00.000Z')
    expect(DEFAULT_TRIAL_DAYS).toBe(15)
    const expected = new Date(now)
    expected.setDate(expected.getDate() + 15)
    expect(computeNewOrgTrialEnd(false, now).toISOString()).toBe(expected.toISOString())
    expect(now.toISOString()).toBe('2026-10-20T12:00:00.000Z')
  })

  const context = { get: () => 'direct-offer-test' } as any
  function admin(result: { metadata?: Record<string, unknown>, userMetadata?: Record<string, unknown>, error?: Error }) {
    return { getUserById: vi.fn(async () => ({ data: { user: result.error ? null : { id: 'user-id', app_metadata: result.metadata ?? {}, user_metadata: result.userMetadata ?? {} } }, error: result.error ?? null }) as UserResponse) }
  }

  it.concurrent('resolveNewOrgTrialEnd rethrows a failed lookup instead of granting a trial', async () => {
    const failure = new Error('auth unavailable')
    await expect(resolveNewOrgTrialEnd(context, admin({ error: failure }), 'user-id')).rejects.toBe(failure)
  })

  it.concurrent('resolveNewOrgTrialEnd gives the standard trial without a creator, and none for direct', async () => {
    const lookup = admin({ metadata: { offer: 'direct' } })
    const before = Date.now()
    const noCreator = await resolveNewOrgTrialEnd(context, lookup, null)
    expect(noCreator.getTime() - before).toBeGreaterThan(14 * 24 * 60 * 60 * 1000)
    expect(lookup.getUserById).not.toHaveBeenCalled()
    const direct = await resolveNewOrgTrialEnd(context, lookup, 'user-id')
    expect(direct.getTime()).toBeGreaterThanOrEqual(before)
    expect(direct.getTime()).toBeLessThanOrEqual(Date.now())
  })

  it.concurrent('getDirectOfferStatus reports a failed lookup as unknown; isDirectOfferUser throws', async () => {
    await expect(getDirectOfferStatus(context, admin({ error: new Error('auth unavailable') }), 'user-id')).resolves.toBeNull()
    await expect(isDirectOfferUser(context, admin({ error: new Error('auth unavailable') }), 'user-id')).rejects.toThrow('auth unavailable')
  })

  it.concurrent('reads the offer from server-only app metadata, not user metadata', async () => {
    await expect(isDirectOfferUser(context, admin({ metadata: { offer: 'direct' } }), 'user-id')).resolves.toBe(true)
    await expect(isDirectOfferUser(context, admin({ userMetadata: { offer: 'direct' } }), 'user-id')).resolves.toBe(false)
    await expect(getDirectOfferStatus(context, admin({}), 'user-id')).resolves.toBe(false)
  })

  it.concurrent('the trial length can be set, and never applies to direct offer orgs', () => {
    const now = new Date('2026-10-20T12:00:00.000Z')
    const expected = new Date(now)
    expected.setDate(expected.getDate() + 36500)
    expect(computeNewOrgTrialEnd(false, now, 36500).toISOString()).toBe(expected.toISOString())
    expect(expected.getUTCFullYear()).toBe(2126)
    expect(computeNewOrgTrialEnd(true, now, 36500).toISOString()).toBe(now.toISOString())
  })

  it.concurrent('parseNewOrgTrialDays accepts whole days from 1 to the maximum', () => {
    expect(MAX_TRIAL_DAYS).toBe(36500)
    expect(parseNewOrgTrialDays('1')).toBe(1)
    expect(parseNewOrgTrialDays('15')).toBe(15)
    expect(parseNewOrgTrialDays(' 36500 ')).toBe(36500)
  })

  it.concurrent('parseNewOrgTrialDays treats unset and empty as not configured', () => {
    expect(parseNewOrgTrialDays(undefined)).toBeUndefined()
    expect(parseNewOrgTrialDays('')).toBeUndefined()
    expect(parseNewOrgTrialDays('   ')).toBeUndefined()
  })

  it.concurrent('parseNewOrgTrialDays rejects anything else', () => {
    for (const value of ['0', '-1', '-15', 'abc', '15 days', '1.5', '1e3', '0x10', '+15', '36501', '999999999999999999999', 'Infinity', 'NaN'])
      expect(parseNewOrgTrialDays(value), value).toBeNull()
  })
})

// Sequential: these change process.env, which resolveNewOrgTrialEnd reads through getEnv.
describe('NEW_ORG_TRIAL_DAYS', () => {
  const dayMs = 24 * 60 * 60 * 1000
  const context = { get: () => 'direct-offer-test' } as any
  const lookup = (metadata: Record<string, unknown>) => ({ getUserById: vi.fn(async () => ({ data: { user: { id: 'user-id', app_metadata: metadata, user_metadata: {} } }, error: null }) as UserResponse) })
  const trialDays = async (creatorMetadata: Record<string, unknown> = {}) => {
    const before = Date.now()
    const trialEnd = await resolveNewOrgTrialEnd(context, lookup(creatorMetadata), 'user-id')
    return Math.round((trialEnd.getTime() - before) / dayMs)
  }

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('unset keeps the 15-day trial and logs nothing', async () => {
    vi.stubEnv('NEW_ORG_TRIAL_DAYS', undefined)
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await trialDays()).toBe(15)
    expect(errorLog).not.toHaveBeenCalled()
  })

  it('excludes a one-day API trial even when the org insert follows the expiry calculation', async () => {
    vi.stubEnv('NEW_ORG_TRIAL_DAYS', '1')
    const trial = await resolveNewOrgTrialEnd(context, lookup({}), 'user-id')
    const created = new Date(trial.getTime() - dayMs + 1000)
    const row = { created_at: created, provisioned_at: created, trial_at: trial, canceled_at: trial, status: 'canceled', paid_at: null, subscription_id: null }
    expect(isCardTrialEligible(row)).toBe(false)
    expect(isDelayedTrialCandidate(row)).toBe(false)
  })

  it('36500 gives a 100-year trial', async () => {
    vi.stubEnv('NEW_ORG_TRIAL_DAYS', '36500')
    expect(await trialDays()).toBe(36500)
  })

  it.each(['0', '-3', 'forever', '36501', '1.5'])('invalid value %s falls back to 15 days and is logged', async (value) => {
    vi.stubEnv('NEW_ORG_TRIAL_DAYS', value)
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await trialDays()).toBe(15)
    expect(JSON.stringify(errorLog.mock.calls)).toContain('NEW_ORG_TRIAL_DAYS')
  })

  it('direct offer creators get no trial whatever the value', async () => {
    vi.stubEnv('NEW_ORG_TRIAL_DAYS', '36500')
    expect(await trialDays({ offer: 'direct' })).toBe(0)
  })
})
