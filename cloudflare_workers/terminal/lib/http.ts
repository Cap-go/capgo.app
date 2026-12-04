export function normalizeTerminalPath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/'))
    return pathname.slice(0, -1)
  return pathname
}

export function extractApiKey(request: Request): string | null {
  const header = request.headers.get('authorization')?.trim()
  if (header) {
    const match = /^Bearer(?:\s+(.*))?$/i.exec(header)
    const key = (match ? match[1] : header)?.trim()
    if (key)
      return key
  }
  return request.headers.get('capgkey')?.trim()
    || request.headers.get('x-api-key')?.trim()
    || null
}

export function parseSessionRoute(pathname: string, prefix: string): string | null {
  if (!pathname.startsWith(prefix))
    return null
  const rest = pathname.slice(prefix.length)
  if (!rest || rest.includes('/'))
    return null
  const encoded = rest
  if (!encoded)
    return null
  try {
    return decodeURIComponent(encoded)
  }
  catch {
    return null
  }
}
/**
 * Reads the body incrementally and stops (cancelling the stream) as soon as it exceeds
 * `maxBytes`, so a chunked body without content-length is never fully buffered.
 * Returns null when the limit is exceeded.
 */
export async function readBodyTextWithinLimit(request: Request, maxBytes: number): Promise<string | null> {
  if (!request.body)
    return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
  }
  finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

/** Session start/end bodies are a few short fields; anything larger is rejected before parsing. */
export const TERMINAL_SESSION_BODY_MAX_BYTES = 16 * 1024

/**
 * Reads a session route JSON body with a byte limit enforced on the bytes actually read,
 * so an unauthenticated caller cannot make the Worker buffer and parse a large body.
 */
export async function readSessionJsonBody(request: Request): Promise<{ raw: unknown } | Response> {
  const tooLarge = () => Response.json({ error: 'body_too_large' }, { status: 413 })
  const declaredLength = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(declaredLength) && declaredLength > TERMINAL_SESSION_BODY_MAX_BYTES)
    return tooLarge()
  const text = await readBodyTextWithinLimit(request, TERMINAL_SESSION_BODY_MAX_BYTES)
  if (text === null)
    return tooLarge()
  try {
    return { raw: JSON.parse(text) }
  }
  catch {
    return Response.json({ error: 'invalid_json' }, { status: 400 })
  }
}
