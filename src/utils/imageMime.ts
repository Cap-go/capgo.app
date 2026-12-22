const IMAGE_EXTENSION_TO_MIME: Record<string, string> = {
  apng: 'image/apng',
  avif: 'image/avif',
  bmp: 'image/bmp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  ico: 'image/x-icon',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  jxl: 'image/jxl',
  png: 'image/png',
  svg: 'image/svg+xml',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  webp: 'image/webp',
}

const IMAGE_MIME_TO_EXTENSION: Record<string, string> = {
  'image/apng': 'apng',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/jxl': 'jxl',
  'image/png': 'png',
  'image/svg+xml': 'svg',
  'image/tiff': 'tif',
  'image/vnd.microsoft.icon': 'ico',
  'image/webp': 'webp',
  'image/x-icon': 'ico',
}

export function getImageMimeType(formatOrPath: string): string | null {
  const normalized = formatOrPath.trim().toLowerCase()
  if (!normalized)
    return null
  const basename = normalized.split(/[/\\]/).pop() ?? normalized
  const ext = basename.includes('.') ? basename.split('.').pop() ?? '' : basename
  return Object.hasOwn(IMAGE_EXTENSION_TO_MIME, ext) ? IMAGE_EXTENSION_TO_MIME[ext] : null
}

export function getImageExtension(mimeType: string): string | null {
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase() ?? ''
  if (!normalized)
    return null
  return Object.hasOwn(IMAGE_MIME_TO_EXTENSION, normalized) ? IMAGE_MIME_TO_EXTENSION[normalized] : null
}
