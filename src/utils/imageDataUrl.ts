const IMAGE_DATA_URL_PATTERN = /^data:(image\/[a-z0-9.+-]+)(?:;[a-z0-9.+-]+=[^;,]+)*;base64,([\s\S]+)$/i

/**
 * Decodes a base64 `data:image/...` URL in memory so console uploads avoid
 * `fetch('data:...')`, which strict production CSP `connect-src` rules block.
 */
export function decodeImageDataUrlToBlob(dataUrl: string): Blob | null {
  if (typeof dataUrl !== 'string')
    return null

  const match = IMAGE_DATA_URL_PATTERN.exec(dataUrl.trim())
  if (!match)
    return null

  const [, mimeType, rawPayload] = match
  const payload = rawPayload.replace(/\s+/g, '')
  if (!payload)
    return null

  let binary: string
  try {
    binary = atob(payload)
  }
  catch {
    return null
  }

  if (!binary.length)
    return null

  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.codePointAt(index) ?? 0

  return new Blob([bytes], { type: mimeType.toLowerCase() })
}

/**
 * Decodes a base64 image data URL into a named File for storage uploads.
 */
export function decodeImageDataUrlToFile(dataUrl: string, filename = 'store-icon.png'): File | null {
  const blob = decodeImageDataUrlToBlob(dataUrl)
  if (!blob)
    return null
  return new File([blob], filename, { type: blob.type })
}
