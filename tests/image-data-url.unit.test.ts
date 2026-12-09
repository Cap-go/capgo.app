import { describe, expect, it } from 'vitest'
import { decodeImageDataUrlToBlob, decodeImageDataUrlToFile } from '../src/utils/imageDataUrl'

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

describe('image data url decoding', () => {
  it('decodes base64 PNG, WebP, and parameterised SVG image data URLs without fetch', async () => {
    const pngBlob = decodeImageDataUrlToBlob(`data:image/png;base64,${TINY_PNG_BASE64}`)
    expect(pngBlob).not.toBeNull()
    expect(pngBlob?.type).toBe('image/png')
    expect(pngBlob?.size).toBeGreaterThan(0)

    const webpBlob = decodeImageDataUrlToBlob('  data:IMAGE/WEBP;base64,AA \n ==  ')
    expect(webpBlob).not.toBeNull()
    expect(webpBlob?.type).toBe('image/webp')
    expect(new Uint8Array(await webpBlob!.arrayBuffer())).toEqual(new Uint8Array([0]))

    const svgBlob = decodeImageDataUrlToBlob('data:image/svg+xml;charset=utf-8;base64,PHN2Zz48L3N2Zz4=')
    expect(svgBlob).not.toBeNull()
    expect(svgBlob?.type).toBe('image/svg+xml')
  })

  it('rejects non-image MIME types, non-base64 URLs, empty payloads, and malformed base64', () => {
    expect(decodeImageDataUrlToBlob('https://example.com/icon.png')).toBeNull()
    expect(decodeImageDataUrlToBlob('data:text/html;base64,PHNjcmlwdD4=')).toBeNull()
    expect(decodeImageDataUrlToBlob('data:image/png,<svg></svg>')).toBeNull()
    expect(decodeImageDataUrlToBlob('data:image/png;base64,')).toBeNull()
    expect(decodeImageDataUrlToBlob('data:image/png;base64,   ')).toBeNull()
    expect(decodeImageDataUrlToBlob('data:image/png;base64,!!!invalid!!!')).toBeNull()
  })

  it('creates a named File with matching image MIME type', () => {
    const file = decodeImageDataUrlToFile(`data:image/png;base64,${TINY_PNG_BASE64}`)
    expect(file).not.toBeNull()
    expect(file?.name).toBe('store-icon.png')
    expect(file?.type).toBe('image/png')
    expect(file?.size).toBeGreaterThan(0)

    expect(decodeImageDataUrlToFile('data:text/plain;base64,QQ==')).toBeNull()
  })
})
