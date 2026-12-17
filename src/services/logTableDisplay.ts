export interface ParsedLogVersionName {
  version: string
  filename: string | null
}

export type LogMetadata = Record<string, string> | string | null | undefined

export function parseLogVersionName(versionName: string | null | undefined): ParsedLogVersionName {
  if (!versionName)
    return { version: '', filename: null }

  const colonIndex = versionName.indexOf(':')
  if (colonIndex > 0) {
    const filename = versionName.slice(colonIndex + 1)
    return {
      version: versionName.slice(0, colonIndex),
      filename: filename.length > 0 ? filename : null,
    }
  }

  return {
    version: versionName,
    filename: null,
  }
}

export function normalizeLogMetadata(metadata: LogMetadata): Record<string, string> | null {
  if (!metadata)
    return null
  if (typeof metadata === 'string') {
    try {
      const parsed = JSON.parse(metadata)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        return parsed as Record<string, string>
    }
    catch {
      return null
    }
    return null
  }
  return metadata
}

export function logRowDisplayMetadata(versionName: string | null | undefined, metadata: LogMetadata): Record<string, string> | null {
  const parsed = parseLogVersionName(versionName)
  const base = normalizeLogMetadata(metadata) ?? {}
  if (parsed.filename)
    return { ...base, filename: parsed.filename }
  return Object.keys(base).length ? base : null
}

/** Raw plugin / backend error text keys, in display priority order. */
const LOG_ORIGINAL_MESSAGE_KEYS = [
  'message',
  'error',
  'reason',
  'msg',
  'error_message',
  'detail',
  'description',
] as const

export function extractLogOriginalMessage(metadata: LogMetadata): string | null {
  const normalized = normalizeLogMetadata(metadata)
  if (!normalized)
    return null

  for (const key of LOG_ORIGINAL_MESSAGE_KEYS) {
    const raw = normalized[key]
    if (typeof raw !== 'string')
      continue
    const trimmed = raw.trim()
    if (trimmed)
      return trimmed
  }

  return null
}

// JSON escapes newlines and tabs before whitespace is collapsed. Stop once
// the escaped text fills the label, keeping surrogate pairs in the same chunk.
function previewString(value: string, limit: number) {
  if (limit <= 1)
    return limit === 1 ? '"' : ''
  const chunkSize = 160
  if (value.length <= chunkSize)
    return JSON.stringify(value).replace(/\s+/g, ' ')

  let result = '"'
  let start = 0
  while (start < value.length && result.length < limit) {
    let end = start + chunkSize
    const last = value.charCodeAt(end - 1)
    if (last >= 0xD800 && last <= 0xDBFF)
      end++
    const chunk = JSON.stringify(value.slice(start, end)).slice(1, -1)
    result = (result + chunk).replace(/\s+/g, ' ')
    start = end
    // A long run of literal spaces contributes only its first space.
    if (result.length < limit && result.endsWith(' ')) {
      while (value[start] === ' ')
        start++
    }
  }
  return `${result}"`
}

// Only build enough of the pretty JSON to label a closed popover. In
// particular, avoid serializing a whole stack trace for an 80-character label.
export function logMetadataPreview(metadata: Record<string, string>): string {
  const limit = 80
  let preview = ''
  for (const key of Object.keys(metadata)) {
    preview += preview ? ', ' : '{ '
    preview += `${previewString(key, limit - preview.length)}: `
    if (preview.length >= limit)
      return preview.slice(0, limit)

    const value = metadata[key]
    // Unexpected nested values need the full JSON indentation rules.
    if (typeof value !== 'string')
      return JSON.stringify(metadata, null, 2).replace(/\s+/g, ' ').slice(0, limit)
    preview += previewString(value, limit - preview.length)
    if (preview.length >= limit)
      return preview.slice(0, limit)
  }
  return preview ? `${preview} }`.slice(0, limit) : '{}'
}
