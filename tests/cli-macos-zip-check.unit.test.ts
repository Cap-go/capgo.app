import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import AdmZip from 'adm-zip'
import { describe, expect, it } from 'vitest'
import { fingerprint, withoutTimes } from '../cli/test/macos-zip-check.mjs'

const swift = [Buffer.from('swift test')]

function zip({ content = 'console.log(1)', time = new Date(2026, 0, 1), attr = 0o644 } = {}) {
  const file = new AdmZip()
  file.addFile('index.html', Buffer.from('<html></html>'))
  file.addFile('assets/app.js', Buffer.from(content), '', attr)
  file.getEntries().forEach(entry => entry.header.time = time)
  return file.toBuffer()
}

describe('macOS ZIP check fingerprint', () => {
  it('ignores when the files were built, and nothing else', () => {
    const later = zip({ time: new Date(2027, 5, 7, 8, 9, 10) })
    expect(later.equals(zip())).toBe(false)
    expect(withoutTimes(later).equals(withoutTimes(zip()))).toBe(true)
    expect(fingerprint([later], swift)).toBe(fingerprint([zip()], swift))
  })

  it.each([
    ['other content', { content: 'console.log(2)' }],
    ['other permissions', { attr: 0o600 }],
  ])('changes with %s', (_name, options) => {
    expect(fingerprint([zip(options)], swift)).not.toBe(fingerprint([zip()], swift))
  })

  it('changes with a Windows path', () => {
    // adm-zip would correct it, so change the bytes.
    const windows = Buffer.from(zip().toString('latin1').replaceAll('assets/', 'assets\\'), 'latin1')
    expect(fingerprint([windows], swift)).not.toBe(fingerprint([zip()], swift))
  })

  it('changes with the Swift test, and with the order and number of ZIP files', () => {
    const [a, b] = [zip(), zip({ content: 'b' })]
    const all = [[[a, b], swift], [[b, a], swift], [[a], swift], [[a, b], [Buffer.from('new test')]]] as const
    expect(new Set(all.map(([zips, test]) => fingerprint([...zips], [...test]))).size).toBe(all.length)
  })

  it('refuses a file it cannot read', () => {
    expect(() => fingerprint([Buffer.from('not a zip')], swift)).toThrow('No end of central directory')
  })

  it('has a recorded fingerprint', () => {
    expect(readFileSync(new URL('../cli/test/macos-zip-check.sha256', import.meta.url), 'utf8')).toMatch(/^[0-9a-f]{64}\n$/)
  })
})
