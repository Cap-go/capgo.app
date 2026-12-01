/**
 * Delta file reads the Cloudflare Snippet answers from its own edge cache
 * (cloudflare_workers/snippet/index.js), and the purge tags those entries
 * carry. Shared by the snippet (bundled into it, so: no imports, no Node APIs)
 * and the backend, which purges the tags when the objects leave R2.
 *
 * Only plain delta keys qualify: `orgs/<org uuid>/apps/<app id>/delta/...`,
 * unreserved URL characters only, no segment and no delta file name
 * (`<sha256>_<name>`) starting with a dot. Such a
 * key is its own R2 key (the files worker resolves no alias, legacy encoding
 * or dotfile candidate for it), so the bytes cached for the path are exactly
 * the object's, and the tag computed from the deleted R2 key matches the
 * cached entry. Bundle zips are never eligible: their deletion gate stays the
 * worker's per-request isAttachmentVersionDeleted lookup.
 */

export const SNIPPET_FILE_READ_PREFIXES = ['/files/read/attachments/', '/private/files/read/attachments/'] as const

const SNIPPET_FILE_KEY_RE = /^orgs\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/apps\/([\w-][\w.-]*)\/delta\/[\w~-][\w.~-]*(?:\/[\w~-][\w.~-]*)*$/
const MAX_SNIPPET_FILE_KEY_LENGTH = 1024

export interface SnippetFileKey {
  key: string
  ownerOrg: string
  appId: string
}

/** The eligible storage key, or null. */
export function parseSnippetFileKey(key: string): SnippetFileKey | null {
  if (key.length > MAX_SNIPPET_FILE_KEY_LENGTH)
    return null
  const match = SNIPPET_FILE_KEY_RE.exec(key)
  // `<sha256>_.name`: the worker also tries the dotfile spellings of a delta name.
  if (!match || /\.zip$/i.test(key) || /[0-9a-f]{64}_\./i.test(key))
    return null
  return { key, ownerOrg: match[1], appId: match[2] }
}

/** The eligible storage key a read path names, or null. */
export function snippetFileKeyFromPath(pathname: string): SnippetFileKey | null {
  for (const prefix of SNIPPET_FILE_READ_PREFIXES) {
    if (pathname.startsWith(prefix))
      return parseSnippetFileKey(pathname.slice(prefix.length))
  }
  return null
}

function fnv1a(text: string, basis: number) {
  let hash = basis
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * Per-file purge tag: two 32-bit FNV-1a hashes of the key. A collision only
 * purges another file too (the next read refills it), never fewer.
 */
export function snippetFileTag(key: string) {
  return `capgo-file-${fnv1a(key, 0x811C9DC5)}${fnv1a(key, 0x050C5D1F)}`
}

/** Per-app purge tag: every file entry of the app (app deletion). */
export function snippetFileAppTag(ownerOrg: string, appId: string) {
  return `capgo-files-${ownerOrg.toLowerCase()}-${appId.toLowerCase().replace(/[^a-z0-9._-]/g, '_')}`
}

/** The Cache-Tag value a stored entry carries. */
export function snippetFileCacheTags(file: SnippetFileKey) {
  return `${snippetFileTag(file.key)},${snippetFileAppTag(file.ownerOrg, file.appId)}`
}
