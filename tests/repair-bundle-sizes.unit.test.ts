import { describe, expect, it, vi } from 'vitest'
import { recoverBundle } from '../scripts/repair_bundle_sizes.ts'

const bundle = {
  id: 1,
  app_id: 'com.example.test',
  name: 'v1',
  owner_org: 'demo',
  r2_path: 'orgs/demo/apps/com.example.test/v1.zip',
  created_at: '2025-01-31T12:00:00.654Z',
  size: 0,
  event_size: null,
  uploaded: null,
}

describe('historical bundle size repair', () => {
  it('uses an existing open lifetime without creating another charge', async () => {
    const head = vi.fn()
    const uploaded = '2025-01-31T12:00:01Z'
    expect(await recoverBundle({ ...bundle, event_size: 100, uploaded }, head))
      .toEqual({ size: 100, uploaded, addEvent: false })
    expect(head).not.toHaveBeenCalled()
  })

  it('uses the size and second-resolution time from the same object HEAD', async () => {
    const uploaded = '2025-01-31T12:00:00.000Z'
    const head = vi.fn().mockResolvedValue({ size: 200, lastModified: new Date(uploaded) })
    expect(await recoverBundle(bundle, head)).toEqual({ size: 200, uploaded, addEvent: true })
    expect(head).toHaveBeenCalledWith(bundle.r2_path)
  })

  it.each([
    [{ event_size: -100 }, 'closed-lifetime'],
    [{ r2_path: 'orgs/other/apps/com.example.test/v1.zip' }, 'ambiguous-key'],
    [{ size: 400 }, 'size-mismatch'],
  ])('refuses ambiguous evidence %j', async (changes, reason) => {
    const head = async () => ({ size: 200, lastModified: new Date('2025-01-31T12:00:01Z') })
    await expect(recoverBundle({ ...bundle, ...changes }, head)).rejects.toThrow(reason)
  })

  it('rejects a stale object and unavailable storage without guessing the upload date', async () => {
    await expect(recoverBundle(bundle, async () => ({ size: 200, lastModified: new Date(0) }))).rejects.toThrow('invalid-upload-time')
    await expect(recoverBundle(bundle, vi.fn().mockRejectedValue(new Error('unavailable')))).rejects.toThrow('head-failed')
  })
})
