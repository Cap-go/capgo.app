import type { LogMetadata } from '~/services/logTableDisplay'
import { describe, expect, it, vi } from 'vitest'
import { extractLogOriginalMessage, logMetadataPreview, logRowDisplayMetadata, parseLogVersionName } from '~/services/logTableDisplay'

describe('parseLogVersionName', () => {
  it.concurrent('keeps a plain version unchanged', () => {
    expect(parseLogVersionName('2.36.2+8ebc69')).toEqual({
      version: '2.36.2+8ebc69',
      filename: null,
    })
  })

  it.concurrent('splits a manifest file failure into version and filename', () => {
    expect(parseLogVersionName('2.36.2+8ebc69:assets/index-8ebc69aabbcc.js')).toEqual({
      version: '2.36.2+8ebc69',
      filename: 'assets/index-8ebc69aabbcc.js',
    })
  })

  it.concurrent('ignores a trailing colon without a filename', () => {
    expect(parseLogVersionName('1.2.3:')).toEqual({
      version: '1.2.3',
      filename: null,
    })
  })
})

describe('logRowDisplayMetadata', () => {
  it.concurrent('returns null when there is no metadata and no filename', () => {
    expect(logRowDisplayMetadata('1.0.0', null)).toBeNull()
  })

  it.concurrent('keeps existing metadata when the version is plain', () => {
    expect(logRowDisplayMetadata('1.0.0', { source: 'notify_app_ready' })).toEqual({
      source: 'notify_app_ready',
    })
  })

  it.concurrent('puts a failed manifest filename into metadata', () => {
    expect(logRowDisplayMetadata('2.36.2:assets/main.js', null)).toEqual({
      filename: 'assets/main.js',
    })
  })

  it.concurrent('merges a failed manifest filename with existing metadata', () => {
    expect(logRowDisplayMetadata('2.36.2:assets/main.js', { error: 'timeout' })).toEqual({
      error: 'timeout',
      filename: 'assets/main.js',
    })
  })
})

describe('extractLogOriginalMessage', () => {
  it.concurrent('prefers message over other metadata fields', () => {
    expect(extractLogOriginalMessage({
      error_type: 'javascript_error',
      message: 'Uncaught ReferenceError: foo is not defined',
      href: 'capacitor://localhost/',
    })).toBe('Uncaught ReferenceError: foo is not defined')
  })

  it.concurrent('falls back to error when message is absent', () => {
    expect(extractLogOriginalMessage({ error: 'network timeout' })).toBe('network timeout')
  })

  it.concurrent('returns null when metadata has no known error keys', () => {
    expect(extractLogOriginalMessage({ source: 'notify_app_ready' })).toBeNull()
  })

  it.concurrent('ignores non-string message and error values', () => {
    expect(extractLogOriginalMessage({ message: { text: 'boom' } } as unknown as LogMetadata)).toBeNull()
    expect(extractLogOriginalMessage({ error: 404 } as unknown as LogMetadata)).toBeNull()
    expect(extractLogOriginalMessage({ reason: 'ok', error: 404 } as unknown as LogMetadata)).toBe('ok')
  })
})

describe('logMetadataPreview', () => {
  it.each([
    [80, 1],
    [74, 1],
    [72, 2],
    [5, 2],
  ])('stops at the remaining label budget for a %i-character key', (length, calls) => {
    const metadata = { ['k'.repeat(length)]: ' '.repeat(250000) }
    const expected = JSON.stringify(metadata, null, 2).replace(/\s+/g, ' ').slice(0, 80)
    const stringify = vi.spyOn(JSON, 'stringify')
    try {
      const actual = logMetadataPreview(metadata)
      const count = stringify.mock.calls.length
      expect(actual).toBe(expected)
      expect(count).toBeLessThanOrEqual(calls)
    }
    finally {
      stringify.mockRestore()
    }
  })

  it.each(['\n', '\t', ' '])('bounds serialization after a whitespace prefix (case %#)', (space) => {
    const metadata = { message: space.repeat(160) + 'trace'.repeat(50000) }
    const expected = JSON.stringify(metadata, null, 2).replace(/\s+/g, ' ').slice(0, 80)
    const stringify = vi.spyOn(JSON, 'stringify')
    try {
      const actual = logMetadataPreview(metadata)
      const inputs = stringify.mock.calls.map(([value]) => value)
      expect(actual).toBe(expected)
      // One key and one chunk. Literal spaces collapse, so only that case needs a second chunk.
      expect(inputs.length).toBeLessThanOrEqual(space === ' ' ? 3 : 2)
      expect(inputs.every(value => typeof value === 'string' && value.length <= 161)).toBe(true)
    }
    finally {
      stringify.mockRestore()
    }
  })

  it.each([
    {},
    { message: 'short', filename: 'main.js' },
    { message: 'line\nbreak\t"quoted"  spaces', stack: 'trace'.repeat(5000) },
    { message: ' '.repeat(159) + '🌞'.repeat(100) },
    { nested: { error: 'failed' } },
  ])('matches the original accessible label for case %#', (metadata) => {
    expect(logMetadataPreview(metadata as Record<string, string>)).toBe(JSON.stringify(metadata, null, 2).replace(/\s+/g, ' ').slice(0, 80))
  })
})
