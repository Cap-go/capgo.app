import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Minimal source guards for regressions that are hard to exercise without a browser:
// the onboarding channel INSERT must not depend on channel-read RLS, and analytics must
// never ship the raw channel name.
const componentSource = readFileSync(new URL('../src/components/dashboard/ChannelCreateOnboarding.vue', import.meta.url), 'utf8')

function extractCallChains(source: string, marker: string): string[] {
  const chains: string[] = []
  let searchFrom = 0

  while (true) {
    const start = source.indexOf(marker, searchFrom)
    if (start === -1)
      break

    // Scan the complete chained expression (tracking nested (), {}, [] and quotes)
    // so nested calls like `normalizedName.trim()` inside `.insert({...})` do not
    // prematurely end the match before any trailing `.select(...)`.
    let i = start
    let depth = 0
    let quote: '\'' | '"' | '`' | null = null
    let escaped = false
    let sawCall = false

    for (; i < source.length; i++) {
      const ch = source[i]!
      if (quote) {
        if (escaped) {
          escaped = false
        }
        else if (ch === '\\') {
          escaped = true
        }
        else if (ch === quote) {
          quote = null
        }
        continue
      }
      if (ch === '\'' || ch === '"' || ch === '`') {
        quote = ch
        continue
      }
      if (ch === '(' || ch === '{' || ch === '[') {
        depth++
        if (ch === '(')
          sawCall = true
        continue
      }
      if (ch === ')' || ch === '}' || ch === ']') {
        depth = Math.max(0, depth - 1)
        continue
      }
      if (depth === 0 && sawCall) {
        if (ch === ';' || ch === ',')
          break
        if (ch === '\n') {
          const rest = source.slice(i + 1).trimStart()
          if (!rest.startsWith('.'))
            break
        }
      }
    }

    chains.push(source.slice(start, i))
    searchFrom = i
  }

  return chains
}

describe('channel creation onboarding', () => {
  it.concurrent('inserts the channel without chaining a RLS-dependent select', () => {
    const insertChains = extractCallChains(componentSource, '.from(\'channels\')')
      .filter(chain => chain.includes('.insert('))
    expect(insertChains.length).toBeGreaterThan(0)
    for (const chain of insertChains)
      expect(chain).not.toContain('.select(')
  })

  it.concurrent('tracks channel name length instead of the raw channel name', () => {
    expect(componentSource).not.toContain('channel_name:')
    expect(componentSource).toContain('channel_name_length:')
  })
})
