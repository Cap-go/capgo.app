import type { Context } from 'hono'
import { expect, it, vi } from 'vitest'
import { s3 } from '../supabase/functions/_backend/utils/s3.ts'

const statObject = vi.hoisted(() => vi.fn())

vi.mock('../supabase/functions/_backend/utils/utils.ts', () => ({ getEnv: () => 'storage.example' }))
vi.mock('@bradenmacdonald/s3-lite-client', () => ({
  S3Client: class {
    statObject = statObject
    getPresignedUrl = vi.fn().mockResolvedValue('https://storage.example/bundle.zip')
  },
}))

it.each([
  ['Fri, 31 Jan 2025 12:00:00 GMT', '2025-01-31T12:00:00.000Z'],
  ['invalid', null],
  ['0', null],
  [null, null],
])('recovers range size and upload time when HEAD has no size (%s)', async (modified, uploadedAt) => {
  if (modified === null)
    statObject.mockResolvedValueOnce({ size: 0, lastModified: new Date('2024-01-01T00:00:00Z') })
  else
    statObject.mockRejectedValueOnce(new Error('Unavailable'))
  const c = { get: vi.fn(), req: { url: 'https://api.example', header: vi.fn() } } as unknown as Context
  const headers = new Headers({ 'Content-Range': 'bytes 0-0/2048' })
  if (modified !== null)
    headers.set('Last-Modified', modified)
  const response = new Response(null, { status: 206, headers })
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response)
  try {
    expect(await s3.getSizeAndUploadedAt(c, 'bundle.zip')).toEqual({ size: 2048, uploadedAt })
  }
  finally {
    request.mockRestore()
  }
})
