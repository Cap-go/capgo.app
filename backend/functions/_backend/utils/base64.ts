import { Buffer } from 'node:buffer'

export function bytesToBase64(bytes: Uint8Array | ArrayBufferLike): string {
  if (ArrayBuffer.isView(bytes))
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
  return Buffer.from(bytes).toString('base64')
}

export function strictBase64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  // Retain WHATWG `atob` strict base64 validation (invalid characters/padding
  // throw identically) while avoiding the per-byte JS charCodeAt loop.
  const buffer = Buffer.from(atob(value), 'latin1')
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
}
