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

it.each([
  [206, 'bytes 0-0/24oops', '1', 0],
  [206, 'bytes 1-1/24', '1', 0],
  [206, 'bytes 0-0/*', '1', 0],
  [206, 'bytes 0-0/9007199254740992', '1', 0],
  [206, 'bytes 0-0/24', '2', 0],
  [206, 'bytes 0-0/24', '1', 24],
  [206, null, '1', 0],
  [200, 'bytes 0-0/24', '1', 0],
  [200, null, '24oops', 0],
  [200, null, '9007199254740992', 0],
  [200, null, '24', 24],
] as const)('validates storage size on HTTP %i with range %s and length %s', async (status, range, length, size) => {
  statObject.mockRejectedValueOnce(new Error('Unavailable'))
  const c = { get: vi.fn(), req: { url: 'https://api.example', header: vi.fn() } } as unknown as Context
  const headers = new Headers({ 'Content-Length': length })
  if (range !== null)
    headers.set('Content-Range', range)
  const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status, headers }))
  try {
    expect(await s3.getSizeAndUploadedAt(c, 'bundle.zip')).toEqual({ size, uploadedAt: null })
  }
  finally {
    request.mockRestore()
  }
})
