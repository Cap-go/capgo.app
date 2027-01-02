// Fails when a bundle ZIP has entries that Android or iOS cannot extract safely.
// Usage: bun scripts/check-zip-paths.ts <file.zip>
import { readFileSync } from 'node:fs'
import { argv, exit } from 'node:process'

/** Raw entry names from the central directory, without any library normalization. */
function zipEntryNames(zip: Buffer): string[] {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4B, 0x05, 0x06]))
  if (end < 0)
    throw new Error('Not a ZIP file')
  const count = zip.readUInt16LE(end + 10)
  let offset = zip.readUInt32LE(end + 16)
  const names: string[] = []
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(offset) !== 0x02014B50)
      throw new Error('Corrupted ZIP central directory')
    const nameLength = zip.readUInt16LE(offset + 28)
    names.push(zip.toString('utf8', offset + 46, offset + 46 + nameLength))
    offset += 46 + nameLength + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32)
  }
  return names
}

function isUnsafe(name: string) {
  return name.includes('\\') || name.startsWith('/') || /^[a-z]:/i.test(name) || name.split('/').includes('..')
}

const names = zipEntryNames(readFileSync(argv[2]))
if (names.length === 0) {
  console.error('ZIP has no entries')
  exit(1)
}
const unsafe = names.filter(isUnsafe)
if (unsafe.length > 0) {
  console.error(`Unsafe ZIP entries (backslash, absolute path or traversal):\n${unsafe.join('\n')}`)
  exit(1)
}
console.log(`${names.length} ZIP entries have safe paths`)
