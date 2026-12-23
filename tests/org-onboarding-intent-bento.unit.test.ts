import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  buildOnboardingIntentBentoEventData,
  buildOnboardingIntentBentoTags,
  parseOrgOnboardingDevelopmentEnvironment,
  parseOrgOnboardingIntent,
  syncOrgOnboardingIntentBentoTags,
  syncOrgOnboardingIntentForOrg,
} from '../supabase/functions/_backend/utils/org_onboarding_intent.ts'

const syncBentoSubscriberTagsMock = vi.hoisted(() => vi.fn(async () => true))
const getOrgAdminMemberEmailsForTagsMock = vi.hoisted(() => vi.fn(async () => ({ emails: ['admin@capgo.app'], resolutionFailed: false })))

vi.mock('../supabase/functions/_backend/utils/bento.ts', () => ({
  isBentoConfigured: vi.fn(() => true),
  syncBentoSubscriberTags: syncBentoSubscriberTagsMock,
}))

vi.mock('../supabase/functions/_backend/utils/org_email_notifications.ts', () => ({
  getOrgAdminMemberEmailsForTags: getOrgAdminMemberEmailsForTagsMock,
}))

vi.mock('../supabase/functions/_backend/utils/utils.ts', () => ({
  getEnv: (_c: unknown, key: string) => key === 'WEBAPP_URL' ? 'https://console.capgo.app/' : undefined,
  backgroundTask: async (_c: unknown, task: () => Promise<unknown>) => task(),
  trimTrailingSlashes: (value: string) => {
    let end = value.length
    while (end > 0 && value[end - 1] === '/')
      end -= 1
    return value.slice(0, end)
  },
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', async () => ({
  ...(await import('./helpers/pg-checkout-release-mocks.ts')),
  getPgClient: vi.fn(() => ({
    end: vi.fn(async () => undefined),
  })),
  getPgExecutor: vi.fn(() => ({})),
  closeClient: vi.fn(async () => undefined),
}))

function createContext() {
  return {
    get: (key: string) => key === 'requestId' ? 'request-id' : undefined,
  } as any
}

describe('parseOrgOnboardingIntent', () => {
  it.concurrent('returns unknown for invalid payloads', () => {
    expect(parseOrgOnboardingIntent(null)).toBe('unknown')
    expect(parseOrgOnboardingIntent({})).toBe('unknown')
    expect(parseOrgOnboardingIntent({ intent: 'invalid' })).toBe('unknown')
  })

  it.concurrent('returns the stored intent when valid', () => {
    expect(parseOrgOnboardingIntent({ intent: 'ota' })).toBe('ota')
    expect(parseOrgOnboardingIntent({ intent: 'builder' })).toBe('builder')
    expect(parseOrgOnboardingIntent({ intent: 'both' })).toBe('both')
    expect(parseOrgOnboardingIntent({ intent: 'exploring' })).toBe('exploring')
    expect(parseOrgOnboardingIntent({ intent: 'publish' })).toBe('publish')
  })
})

describe('parseOrgOnboardingDevelopmentEnvironment', () => {
  it.concurrent('returns skipped when the question was not asked or stored', () => {
    expect(parseOrgOnboardingDevelopmentEnvironment(null)).toBe('skipped')
    expect(parseOrgOnboardingDevelopmentEnvironment({})).toBe('skipped')
    expect(parseOrgOnboardingDevelopmentEnvironment({ development_environment: 'invalid' })).toBe('skipped')
    expect(parseOrgOnboardingDevelopmentEnvironment({ development_environment: 'skipped' })).toBe('skipped')
  })

  it.concurrent('returns the stored development environment when valid', () => {
    expect(parseOrgOnboardingDevelopmentEnvironment({ development_environment: 'hosted_builder' })).toBe('hosted_builder')
    expect(parseOrgOnboardingDevelopmentEnvironment({ development_environment: 'ai_assistant' })).toBe('ai_assistant')
    expect(parseOrgOnboardingDevelopmentEnvironment({ development_environment: 'hand_coded' })).toBe('hand_coded')
    expect(parseOrgOnboardingDevelopmentEnvironment({ development_environment: 'other' })).toBe('other')
    expect(parseOrgOnboardingDevelopmentEnvironment({ development_environment: 'local_project' })).toBe('local_project')
    expect(parseOrgOnboardingDevelopmentEnvironment({ development_environment: 'exploring' })).toBe('exploring')
  })
})

describe('buildOnboardingIntentBentoTags', () => {
  it.concurrent('activates one intent tag, emits legacy ab:new_emails for known intents, and removes the others', () => {
    expect(buildOnboardingIntentBentoTags('both')).toEqual({
      segments: ['onboarding_intent:both', 'ab:new_emails'],
      deleteSegments: [
        'onboarding_intent:unknown',
        'onboarding_intent:ota',
        'onboarding_intent:builder',
        'onboarding_intent:exploring',
        'onboarding_intent:publish',
        'ab:no_new_emails',
      ],
    })
  })

  it.concurrent('does not emit legacy ab:new_emails for unknown intent', () => {
    expect(buildOnboardingIntentBentoTags('unknown')).toEqual({
      segments: ['onboarding_intent:unknown'],
      deleteSegments: [
        'onboarding_intent:ota',
        'onboarding_intent:builder',
        'onboarding_intent:both',
        'onboarding_intent:exploring',
        'onboarding_intent:publish',
      ],
    })
  })
})

describe('buildOnboardingIntentBentoEventData', () => {
  it.concurrent('includes intent-specific onboarding URLs for Bento emails', () => {
    const c = createContext()

    const ota = buildOnboardingIntentBentoEventData(c, 'ota', {
      id: 'org-1',
      name: 'Acme',
      website: 'https://acme.example/',
    })
    expect(ota.onboarding_intent).toBe('ota')
    expect(ota.onboarding_url).toBe('https://console.capgo.app/app/new')
    expect(ota.onboarding_url_ota).toBe('https://console.capgo.app/app/new')

    const builder = buildOnboardingIntentBentoEventData(c, 'builder', {
      id: 'org-1',
      name: 'Acme',
      website: 'https://acme.example/',
    })
    expect(builder.onboarding_url).toBe('https://console.capgo.app/apps')
    expect(builder.onboarding_url_builder).toBe('https://console.capgo.app/apps')
    expect(builder.onboarding_url_ota).toBe('https://console.capgo.app/app/new')

    const publish = buildOnboardingIntentBentoEventData(c, 'publish', {
      id: 'org-1',
      name: 'Acme',
      website: 'https://acme.example/',
    })
    expect(publish.onboarding_url).toBe('https://console.capgo.app/apps')
  })
})

describe('syncOrgOnboardingIntentBentoTags', () => {
  beforeEach(() => {
    syncBentoSubscriberTagsMock.mockClear()
  })

  it('writes one active intent tag per user subscriber profile', async () => {
    await syncOrgOnboardingIntentBentoTags(createContext(), 'builder', [
      'Admin@Capgo.app',
      'admin@capgo.app',
      'other@capgo.app',
    ])

    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledWith(
      expect.anything(),
      [
        {
          email: 'admin@capgo.app',
          segments: ['onboarding_intent:builder', 'ab:new_emails'],
          deleteSegments: [
            'onboarding_intent:unknown',
            'onboarding_intent:ota',
            'onboarding_intent:both',
            'onboarding_intent:exploring',
            'onboarding_intent:publish',
            'ab:no_new_emails',
          ],
        },
        {
          email: 'other@capgo.app',
          segments: ['onboarding_intent:builder', 'ab:new_emails'],
          deleteSegments: [
            'onboarding_intent:unknown',
            'onboarding_intent:ota',
            'onboarding_intent:both',
            'onboarding_intent:exploring',
            'onboarding_intent:publish',
            'ab:no_new_emails',
          ],
        },
      ],
    )
  })
})

describe('syncOrgOnboardingIntentForOrg', () => {
  beforeEach(() => {
    syncBentoSubscriberTagsMock.mockClear()
    getOrgAdminMemberEmailsForTagsMock.mockClear()
  })

  it('tags every org admin user resolved for the org', async () => {
    getOrgAdminMemberEmailsForTagsMock.mockResolvedValueOnce({
      emails: ['admin@capgo.app', 'billing@capgo.app'],
      resolutionFailed: false,
    })

    await syncOrgOnboardingIntentForOrg(createContext(), {
      id: 'org-1',
      management_email: 'billing@capgo.app',
      created_by: 'user-1',
      onboarding: { intent: 'ota' },
    })

    expect(getOrgAdminMemberEmailsForTagsMock).toHaveBeenCalledWith(
      expect.anything(),
      'org-1',
      expect.anything(),
    )
    expect(syncBentoSubscriberTagsMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([
        expect.objectContaining({ email: 'admin@capgo.app', segments: ['onboarding_intent:ota', 'ab:new_emails'] }),
        expect.objectContaining({ email: 'billing@capgo.app', segments: ['onboarding_intent:ota', 'ab:new_emails'] }),
      ]),
    )
  })
})
