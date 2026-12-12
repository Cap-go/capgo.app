import type { Context } from 'hono'
import { expect, it, vi } from 'vitest'
import { s3 } from '../supabase/functions/_backend/utils/s3.ts'

vi.mock('../supabase/functions/_backend/utils/utils.ts', () => ({ getEnv: () => 'storage.example' }))
vi.mock('@bradenmacdonald/s3-lite-client', () => ({
  S3Client: class {
    statObject = vi.fn().mockRejectedValue(new Error('Unavailable'))
    getPresignedUrl = vi.fn().mockResolvedValue('https://storage.example/bundle.zip')
  },
}))

it.each([
  ['Fri, 31 Jan 2025 12:00:00 GMT', '2025-01-31T12:00:00.000Z'],
  ['invalid', null],
])('recovers range size and upload time after HEAD fails (%s)', async (modified, uploadedAt) => {
  const c = { get: vi.fn(), req: { url: 'https://api.example', header: vi.fn() } } as unknown as Context
  const response = new Response(null, {
    status: 206,
    headers: { 'Content-Range': 'bytes 0-0/2048', 'Last-Modified': modified! },
  })
  const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response)
  try {
    expect(await s3.getSizeAndUploadedAt(c, 'bundle.zip')).toEqual({ size: 2048, uploadedAt })
  }
  finally {
    request.mockRestore()
  }
})
