import type { LocalR2Bucket } from '../scripts/local-s3-r2.ts'
import { describe, expect, it } from 'vitest'
import { handleLocalS3 } from '../scripts/local-s3-r2.ts'
import { buildDeleteObjectsBody, parseDeleteObjectsResult } from '../supabase/functions/_backend/utils/s3.ts'

// Delta storage GC deletes each batch with one DeleteObjects request; the local
// S3 front must answer it like R2 so local and CI stacks can run real GC passes.
function memoryBucket(keys: string[]) {
  const objects = new Set(keys)
  const bucket = {
    delete: async (input: string | string[]) => {
      for (const key of Array.isArray(input) ? input : [input])
        objects.delete(key)
    },
  } as unknown as LocalR2Bucket
  return { bucket, objects }
}

describe('local S3 DeleteObjects', () => {
  it('deletes every key of the batch, missing ones included, and answers a DeleteResult', async () => {
    const keys = ['orgs/o/apps/a/delta/x&y.js', 'orgs/o/apps/a/delta/<b>.js', 'orgs/o/apps/a/delta/missing.js']
    const { bucket, objects } = memoryBucket(keys.slice(0, 2).concat('orgs/o/apps/a/delta/kept.js'))

    const response = await handleLocalS3(new Request('http://127.0.0.1:8790/capgo?delete', { method: 'POST', body: buildDeleteObjectsBody(keys) }), bucket)

    expect(response.status).toBe(200)
    expect(parseDeleteObjectsResult(await response.text())).toEqual([])
    expect([...objects]).toEqual(['orgs/o/apps/a/delta/kept.js'])
  })

  it('rejects a request without keys', async () => {
    const { bucket } = memoryBucket([])
    const response = await handleLocalS3(new Request('http://127.0.0.1:8790/capgo?delete', { method: 'POST', body: '<Delete></Delete>' }), bucket)
    expect(response.status).toBe(400)
  })
})
