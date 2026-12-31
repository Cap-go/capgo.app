import { log } from '@clack/prompts'
import { Table } from '@sauber/table'
import { describe, expect, it, spyOn } from 'bun:test'
import { displayBundles } from '../../src/api/versions.ts'
import { getHumanDate } from '../../src/utils.ts'

type Bundles = Parameters<typeof displayBundles>[0]

function captureDisplay(rows: Bundles, silent = false) {
  const success = spyOn(log, 'success').mockImplementation(() => {})
  const info = spyOn(log, 'info').mockImplementation(() => {})
  try {
    displayBundles(rows, silent)
    return { success: [...success.mock.calls], info: [...info.mock.calls] }
  }
  finally {
    success.mockRestore()
    info.mockRestore()
  }
}

function expectLegacyOutput(rows: Bundles) {
  const original = structuredClone(rows)
  const legacy = new Table()
  legacy.theme = Table.roundTheme
  legacy.headers = ['Version', 'Created', 'Keep']
  legacy.rows = rows.toReversed().map(row => [row.name, getHumanDate(row.created_at), row.keep ?? ''])

  expect(captureDisplay(rows)).toEqual({ success: [['Bundles'], [legacy.toString()]], info: [] })
  expect(rows).toEqual(original)
}

describe('displayBundles', () => {
  it('keeps the original Clack messages, row order and round table padding', () => {
    expectLegacyOutput([
      { name: '1.2.3', created_at: '2025-01-01T10:00:00Z', keep: '✅ (Linked to channel)' },
      { name: '发布👩‍💻e\u0301', created_at: null, keep: '❌' },
      { name: '\x1B[31mred\x1B[0m', created_at: 'invalid', keep: '✅' },
      { name: 'version-'.repeat(100), created_at: null },
      { name: '', created_at: '', keep: 'tab\tand\nnewline' },
    ])
  })

  it('preserves type-specific formatting for malformed API rows', () => {
    const rows = [{ name: 7, created_at: null, keep: false }, { name: null, created_at: null }]
    expectLegacyOutput(rows as unknown as Bundles)
  })

  it('includes every row in a large bundle list without touching the input order', () => {
    const rows = Array.from({ length: 10_000 }, (_, i) => ({ name: `1.0.${i}`, created_at: null }))
    const table = captureDisplay(rows).success[1][0].split('\n')
    expect(table).toHaveLength(rows.length + 4)
    expect(table[3]).toContain('1.0.9999')
    expect(table.at(-2)).toContain('1.0.0')
    expect(rows[0].name).toBe('1.0.0')
  })

  it('reports an empty result only when visible', () => {
    expect(captureDisplay([])).toEqual({ success: [], info: [['No bundles found']] })
    expect(captureDisplay([], true)).toEqual({ success: [], info: [] })
    expect(captureDisplay([{ name: '1.0.0', created_at: null }], true)).toEqual({ success: [], info: [] })
  })
})
