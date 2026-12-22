import { describe, expect, it } from 'vitest'
import { formatError } from '../cli/src/utils.ts'

describe('CLI formatError fallback object formatter', () => {
  it('formats nested Error and Date values without losing details', () => {
    const output = formatError({
      when: new Date('2026-01-15T12:30:00.000Z'),
      cause: Object.assign(new Error('boom'), { code: 'EFAIL' }),
    })

    expect(output).toContain('when: 2026-01-15T12:30:00.000Z')
    expect(output).toContain('name: Error')
    expect(output).toContain('message: boom')
    expect(output).toContain('code: EFAIL')
  })

  it('preserves inner errors on nested AggregateError values', () => {
    const output = formatError({
      cause: new AggregateError([new Error('inner-a'), new Error('inner-b')], 'combined'),
    })

    expect(output).toContain('message: combined')
    expect(output).toContain('inner-a')
    expect(output).toContain('inner-b')
  })

  it('renders shared non-cyclic references in full while guarding true cycles', () => {
    const shared = { label: 'detail' }
    const sharedOutput = formatError({ first: shared, second: shared })
    expect(sharedOutput).not.toContain('[Circular]')
    expect(sharedOutput.match(/label: detail/g)).toHaveLength(2)

    const cyclic: Record<string, unknown> = { name: 'root' }
    cyclic.self = cyclic
    const cyclicOutput = formatError(cyclic)
    expect(cyclicOutput).toContain('name: root')
    expect(cyclicOutput).toContain('self: [Circular]')
  })

  it('aligns object items inside arrays without double-indenting the first line', () => {
    const output = formatError({
      items: [{ name: 'x', count: 2 }],
    })

    expect(output).toContain('items:\n  - name: x\n    count: 2')
  })
})
