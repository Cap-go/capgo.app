import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Minimal source guards for regressions that are hard to exercise without a browser:
// the onboarding channel INSERT must not depend on channel-read RLS, and analytics must
// never ship the raw channel name.
const componentSource = readFileSync(new URL('../src/components/dashboard/ChannelCreateOnboarding.vue', import.meta.url), 'utf8')

describe('channel creation onboarding', () => {
  it.concurrent('inserts the channel without chaining a RLS-dependent select', () => {
    const match = componentSource.match(/from\(['"]channels['"]\)\s*\.insert\([\s\S]*?\)\s*(?:\.[a-zA-Z]+\()?/m)
    expect(match?.[0]).toBeTruthy()
    expect(match?.[0]).not.toContain('.select(')
  })

  it.concurrent('tracks channel name length instead of the raw channel name', () => {
    expect(componentSource).not.toContain('channel_name:')
    expect(componentSource).toContain('channel_name_length:')
  })
})
