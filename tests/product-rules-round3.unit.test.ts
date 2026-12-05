import { describe, expect, it, vi } from 'vitest'
import { createOnboardingDetailsFieldDebouncer } from '../src/utils/onboardingProgressAnalytics'
import { deleteVersionManifestBatch } from '../supabase/functions/_backend/utils/manifest_cleanup'

describe('product rules round 3 invariants', () => {
  it('locks app_versions FOR UPDATE before pg_advisory_xact_lock in deleteVersionManifestBatch', async () => {
    const queries: string[] = []
    const tx = {
      execute: vi.fn(async (query: { queryChunks?: unknown[] }) => {
        const text = (query.queryChunks ?? [])
          .map(chunk => (chunk && typeof chunk === 'object' && 'value' in chunk && Array.isArray((chunk as { value: unknown[] }).value))
            ? (chunk as { value: string[] }).value.join('')
            : '')
          .join('')
        queries.push(text)
        if (text.includes('FROM public.app_versions')) {
          return { rows: [{ deleted: false, deleted_at: null }] }
        }
        return { rows: [] }
      }),
    }
    const db = {
      transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => await callback(tx)),
    }

    await deleteVersionManifestBatch(db as never, 42)

    const forUpdateIndex = queries.findIndex(q => q.includes('FROM public.app_versions') && q.includes('FOR UPDATE'))
    const advisoryLockIndex = queries.findIndex(q => q.includes('pg_advisory_xact_lock'))
    expect(forUpdateIndex).toBeGreaterThan(-1)
    expect(advisoryLockIndex).toBeGreaterThan(forUpdateIndex)
  })

  it('clears pending debounced onboarding events even when emit throws on dispose', () => {
    vi.useFakeTimers()
    const seen: string[] = []
    let shouldThrow = true
    const tracker = createOnboardingDetailsFieldDebouncer((name, _step, properties) => {
      seen.push(`${name}:${String(properties.field_length)}`)
      if (shouldThrow) {
        shouldThrow = false
        throw new Error('analytics unavailable')
      }
    }, 500)

    tracker.schedule('onboarding_app_name_entered', 'app_name', 'app_name', 'Capgo')
    tracker.schedule('onboarding_app_id_entered', 'app_id', 'app_id', 'com.example.app')

    expect(() => tracker.dispose()).not.toThrow()
    expect(seen).toEqual([
      'onboarding_app_name_entered:5',
      'onboarding_app_id_entered:15',
    ])

    // Disposing a second time must not re-emit already flushed events.
    tracker.dispose()
    expect(seen).toHaveLength(2)
    vi.useRealTimers()
  })
})
