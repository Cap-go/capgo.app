import { createHash, sign } from 'node:crypto'

function digest(value: string) {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

// Fixed-width lowercase hex pairs bind each exact UTF-8 path to its wire hash.
// Sorting the leaves preserves duplicates and tolerates database reordering.
export function manifestChecksum(version: string, entries: readonly { file_name: string, file_hash: string }[], privateKey?: string) {
  const leaves = entries.map(entry => digest(entry.file_name) + digest(entry.file_hash)).sort()
  const message = 'capgo-manifest-v1\n' + digest(version) + leaves.join('')
  return privateKey
    ? sign('RSA-SHA256', Buffer.from(message), privateKey).toString('base64')
    : digest(message)
}
