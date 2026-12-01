/**
 * Attachment storage key parsing shared by the files worker (files/util.ts
 * re-exports these) and the plugin worker's Logpush bandwidth replay
 * (filesBandwidthReplay.ts), which must stay inside plugin_runtime.
 */
export type AppScopedAttachmentPath = | { kind: 'scoped', app_id: string, owner_org: string } | { kind: 'invalid_scoped' }

const ENCODED_DOT_RE = /%2e/gi

function isDotPathSegment(segment: string): boolean {
  // `%2e` is treated as `.` by URL parsers, so encoded dot segments count too.
  const normalized = segment.replace(ENCODED_DOT_RE, '.')
  return normalized === '.' || normalized === '..'
}

/**
 * True when an attachment storage key cannot be reinterpreted as another key:
 * no empty, `.` or `..` segments (plain or percent-encoded), no encoded
 * separators, no backslashes and no NUL bytes.
 */
export function isSafeAttachmentKey(key: string): boolean {
  if (!key || key.startsWith('/') || key.includes('\\') || key.includes('\0') || /%(?:2f|5c)/i.test(key))
    return false

  return key.split('/').every(segment => segment !== '' && !isDotPathSegment(segment))
}

export function parseAppScopedAttachmentPath(fileId: unknown): AppScopedAttachmentPath | null {
  if (typeof fileId !== 'string') {
    return null
  }

  const [orgs, owner_org, apps, app_id, ...suffix] = fileId.split('/')
  if (orgs !== 'orgs') {
    return null
  }

  if (!owner_org || apps !== 'apps' || !app_id || suffix.length === 0 || !isSafeAttachmentKey(fileId)) {
    return { kind: 'invalid_scoped' }
  }

  return { kind: 'scoped', app_id, owner_org }
}

/**
 * Storage key of a Supabase TUS upload ID: base64 of
 * `capgo/orgs/<org>/apps/<app>/<path>/<uuid>`, decoded to `orgs/<org>/apps/<app>/<path>`.
 * Null when the ID is not one (it is then used as is).
 */
export function decodeTusUploadStorageKey(id: string): string | null {
  let decoded: string
  try {
    decoded = atob(id)
  }
  catch {
    return null
  }
  if (!decoded.startsWith('capgo/') || !decoded.includes('/orgs/'))
    return null
  const parts = decoded.split('/')
  if (parts.length < 6 || parts[0] !== 'capgo' || parts[1] !== 'orgs' || parts[3] !== 'apps')
    return null
  const pathParts = parts.slice(1, -1)
  return pathParts.length > 0 ? pathParts.join('/') : null
}
