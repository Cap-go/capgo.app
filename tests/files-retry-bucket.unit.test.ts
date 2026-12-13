import { describe, expect, it, vi } from 'vitest'
import { isR2TransientError, RetryBucket } from '../supabase/functions/_backend/files/retry.ts'

const r2InternalError = () => new Error('createMultipartUpload: We encountered an internal error. Please try again. (10001)')

describe('isR2TransientError', () => {
  it('recognizes transient Cloudflare R2 storage errors', () => {
    expect(isR2TransientError(new Error('put: We encountered an internal error. Please try again. (10001)'))).toBe(true)
    expect(isR2TransientError(new Error('createMultipartUpload: We encountered an internal error. Please try again. (10001)'))).toBe(true)
    expect(isR2TransientError(new Error('head: Service is temporarily unavailable. (10043)'))).toBe(true)
    expect(isR2TransientError(new Error('put: Please reduce your concurrent request rate. (10058)'))).toBe(true)
    expect(isR2TransientError(new Error('internal error; reference = abc123'))).toBe(true)
  })

  it('does not classify client, entitlement, or generic errors as transient R2 errors', () => {
    expect(isR2TransientError(new Error('put: The SHA-256 checksum you specified did not match what we received. (10037)'))).toBe(false)
    expect(isR2TransientError(new Error('uploadPart: The specified multipart upload does not exist. (10024)'))).toBe(false)
    expect(isR2TransientError(new Error('Account not entitled to this feature (10042)'))).toBe(false)
    expect(isR2TransientError(new Error('unexpected programming bug'))).toBe(false)
    expect(isR2TransientError(null)).toBe(false)
  })
})

describe('RetryBucket.createMultipartUpload', () => {
  it('retries a transient R2 internal error', async () => {
    const r2Upload = { key: 'my-file', uploadId: 'upload-id' }
    const createMultipartUpload = vi.fn()
      .mockRejectedValueOnce(r2InternalError())
      .mockResolvedValueOnce(r2Upload)

    const upload = await new RetryBucket({ createMultipartUpload } as any, { maxRetries: 5, durationMillis: 1 })
      .createMultipartUpload('my-file', { customMetadata: { a: 'b' } })

    expect(createMultipartUpload).toHaveBeenCalledTimes(2)
    expect(createMultipartUpload).toHaveBeenLastCalledWith('my-file', { customMetadata: { a: 'b' } })
    expect(upload.r2MultipartUpload).toBe(r2Upload)
  })

  it('throws after the maximum number of retries', async () => {
    const createMultipartUpload = vi.fn().mockRejectedValue(r2InternalError())

    await expect(new RetryBucket({ createMultipartUpload } as any, { maxRetries: 2, durationMillis: 1 }).createMultipartUpload('my-file'))
      .rejects
      .toThrow('10001')
    expect(createMultipartUpload).toHaveBeenCalledTimes(3)
  })
})
