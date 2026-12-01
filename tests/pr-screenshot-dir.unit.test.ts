import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const forbidden = [
  'docs/pr-screenshots',
  'pr-assets',
  'docs/pr-assets',
  'docs/screenshots',
  'docs/pr',
  '.github/pr-screenshots',
  '.github/pr-assets',
  '.github/assets',
  '.github/pr-previews',
  'assets/pr-previews',
  'artifacts/pr',
]

describe('pr screenshot directory', () => {
  it('keeps pull-request screenshots out of this repository', () => {
    for (const dir of forbidden)
      expect(existsSync(dir), dir).toBe(false)
    const agents = readFileSync('AGENTS.md', 'utf8')
    expect(agents).toContain('capgo.app/<pr-number>/<file>')
    expect(agents).toContain('bun scripts/upload-pr-screenshots.ts <pr-number>')
    expect(agents).toContain('https://raw.githubusercontent.com/Cap-go/pr-screenshots/<commit-sha>/capgo.app/<pr-number>/<file>')
  })
})
