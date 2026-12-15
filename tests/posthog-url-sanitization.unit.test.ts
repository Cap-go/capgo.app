import { describe, expect, it, vi } from 'vitest'

vi.mock('~/services/staleAssetErrors', () => ({
  shouldSuppressPostHogExceptionEvent: () => false,
}))

vi.mock('~/services/console', () => ({
  isLocal: () => false,
}))

const {
  createPosthogClientOptions,
  sanitizePostHogInvitationEvent,
  sanitizePostHogUrl,
} = await import('../src/services/posthog.ts')

describe('postHog URL sanitization', () => {
  it.concurrent('strips hash fragments and sensitive query params from known URL properties', () => {
    const secretFragment = 'sensitive-fragment-token-value'
    const sanitized = sanitizePostHogInvitationEvent({
      event: '$pageview',
      properties: {
        $current_url: `https://console.capgo.app/forgot_password?step=2&access_token=query-token#access_token=${secretFragment}&refresh_token=hash-token&type=recovery`,
        $referrer: 'https://console.capgo.app/login?token=referrer-token',
        $initial_current_url: 'https://console.capgo.app/auth?code=oauth-code&token_hash=hash-value',
        $initial_referrer: '/relative?refresh_token=rel-token#ignored=1',
        custom_http_url: 'https://api.example.com/hook?access_token=custom',
        entry_path: '/forgot_password',
        label: 'not a url',
      },
    }) as { properties: Record<string, string> }

    expect(sanitized.properties.$current_url).toBe('https://console.capgo.app/forgot_password?step=2')
    expect(sanitized.properties.$referrer).toBe('https://console.capgo.app/login')
    expect(sanitized.properties.$initial_current_url).toBe('https://console.capgo.app/auth')
    expect(sanitized.properties.$initial_referrer).toBe('/relative')
    expect(sanitized.properties.custom_http_url).toBe('https://api.example.com/hook')
    expect(sanitized.properties.entry_path).toBe('/forgot_password')
    expect(sanitized.properties.label).toBe('not a url')
    expect(JSON.stringify(sanitized)).not.toContain(secretFragment)
    expect(JSON.stringify(sanitized)).not.toContain('query-token')
    expect(JSON.stringify(sanitized)).not.toContain('hash-token')
  })

  it.concurrent('leaves normal URLs unchanged', () => {
    const url = 'https://console.capgo.app/apps/abc/channels?tab=deploy'
    expect(sanitizePostHogUrl(url)).toBe(url)
  })

  it.concurrent('removes repeated query keys when any value is sensitive', () => {
    expect(sanitizePostHogUrl('https://console.capgo.app/auth?type=signup&type=recovery&code=oauth-code'))
      .toBe('https://console.capgo.app/auth')
    expect(sanitizePostHogUrl('https://console.capgo.app/reset?type=recovery'))
      .toBe('https://console.capgo.app/reset')
  })

  it.concurrent('handles missing properties and non-object events', () => {
    expect(sanitizePostHogInvitationEvent(null)).toBeNull()
    expect(sanitizePostHogInvitationEvent({ event: '$pageview' })).toEqual({ event: '$pageview' })
  })

  it.concurrent('sanitizes nested person property bags', () => {
    const sanitized = sanitizePostHogInvitationEvent({
      event: '$identify',
      properties: {
        $set_once: {
          $initial_current_url: 'https://console.capgo.app/reset#access_token=nested',
        },
      },
    }) as any

    expect(sanitized.properties.$set_once.$initial_current_url).toBe('https://console.capgo.app/reset')
  })

  it.concurrent('sanitizes root-level person property bags beside properties', () => {
    const secret = 'root-set-once-token'
    const sanitized = sanitizePostHogInvitationEvent({
      event: '$identify',
      properties: { email: 'user@example.com' },
      $set_once: {
        $initial_current_url: `https://console.capgo.app/login?access_token=${secret}`,
      },
    }) as any

    expect(sanitized.$set_once.$initial_current_url).toBe('https://console.capgo.app/login')
    expect(JSON.stringify(sanitized)).not.toContain(secret)
  })

  it.concurrent('createPosthogClientOptions wires before_send and session replay URL masking', () => {
    const options = createPosthogClientOptions()
    expect(typeof options.before_send).toBe('function')
    expect(options.disable_capture_url_hashes).toBe(true)
    expect(typeof options.session_recording?.maskCapturedNetworkRequestFn).toBe('function')

    const leaked = 'https://console.capgo.app/forgot_password#access_token=replay-leak'
    const masked = options.session_recording.maskCapturedNetworkRequestFn({ name: leaked })
    expect(masked?.name).toBe('https://console.capgo.app/forgot_password')

    const sent = options.before_send({
      event: '$pageview',
      properties: { $current_url: leaked },
    }) as { properties: Record<string, string> }
    expect(sent.properties.$current_url).toBe('https://console.capgo.app/forgot_password')
    expect(JSON.stringify(sent)).not.toContain('replay-leak')
  })
})