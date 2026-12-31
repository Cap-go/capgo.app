#!/usr/bin/env node
/**
 * Tells whether the macOS ZIP check has already passed for these exact inputs.
 *
 * At most five macOS jobs run at once for the whole organization, so that check can
 * wait for hours. Its result only depends on the ZIP files and on the Swift test, and
 * the CLI builds the same ZIP files until its packaging code or a fixture changes.
 *
 * Usage: node cli/test/macos-zip-check.mjs <zip>...
 * Prints `verified=true` only when the fingerprint is the one in macos-zip-check.sha256.
 * After the macOS job passed for a new fingerprint, put that one in the file.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const SWIFT_TEST = ['Package.swift', 'Package.resolved', 'Sources/main.swift'].map(file => new URL(`test_zip_swift/${file}`, import.meta.url))
const VERIFIED = new URL('macos-zip-check.sha256', import.meta.url)

/** The ZIP bytes with every modification time cleared: nothing else differs between two builds. */
export function withoutTimes(source) {
  const zip = Buffer.from(source)
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
  if (end < 0)
    throw new Error('No end of central directory')
  let entry = zip.readUInt32LE(end + 16)
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const local = zip.readUInt32LE(entry + 42)
    if (zip.readUInt32LE(entry) !== 0x02014B50 || zip.readUInt32LE(local) !== 0x04034B50)
      throw new Error('Unexpected ZIP layout')
    zip.writeUInt32LE(0, entry + 12)
    zip.writeUInt32LE(0, local + 10)
    entry += 46 + zip.readUInt16LE(entry + 28) + zip.readUInt16LE(entry + 30) + zip.readUInt16LE(entry + 32)
  }
  return zip
}

export function fingerprint(zips, swiftTest = SWIFT_TEST.map(file => readFileSync(file))) {
  const hash = createHash('sha256')
  for (const part of [...zips.map(withoutTimes), ...swiftTest])
    hash.update(createHash('sha256').update(part).digest())
  return hash.digest('hex')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const files = process.argv.slice(2)
  if (files.length === 0)
    throw new Error('Usage: node cli/test/macos-zip-check.mjs <zip>...')
  const current = fingerprint(files.map(file => readFileSync(file)))
  console.error(`Fingerprint: ${current}`)
  console.log(`verified=${readFileSync(VERIFIED, 'utf8').trim() === current}`)
}
