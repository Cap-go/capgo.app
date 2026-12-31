import { describe, expect, it } from 'vitest'
import { ShimError } from '../../src/errors'
import { encodeKey, s3Url, splitObjectPath } from '../../src/paths'

const endpoint = new URL('http://s3.internal:9000')
const buckets = new Set(['capgo'])

function code(fn: () => unknown): string | undefined {
  try {
    fn()
  }
  catch (error) {
    if (error instanceof ShimError)
      return error.code
    throw error
  }
  return undefined
}

describe('s3Url', () => {
  it('maps R2 key to the same S3 key, each segment encoded', () => {
    const url = s3Url(endpoint, 'capgo', 'orgs/o1/apps/a 1/b+c?d#e.zip')
    expect(url.origin).toBe('http://s3.internal:9000')
    expect(url.pathname).toBe('/capgo/orgs/o1/apps/a%201/b%2Bc%3Fd%23e.zip')
    expect(url.search).toBe('')
  })

  it.each([
    ['..'],
    ['.'],
    ['../other/secret'],
    ['a/../../other/secret'],
    ['a/./b'],
    ['a/..'],
  ])('refuses the dot segment key %j', (key) => {
    expect(code(() => s3Url(endpoint, 'capgo', key))).toBe('InvalidObjectName')
  })

  it.each([
    ['%2e%2e/other'],
    ['%2E%2E/%2e'],
    ['..\\..\\other'],
    ['a\\..\\b'],
    ['...'],
    ['..a/b..'],
    ['/leading/slash'],
    ['a//b'],
    ['%00/x'],
    ['@evil.example/x'],
    ['http://evil.example/x'],
  ])('keeps %j inside the bucket, unresolved', (key) => {
    const url = s3Url(endpoint, 'capgo', key)
    expect(url.origin).toBe(endpoint.origin)
    expect(url.pathname).toBe(`/capgo/${encodeKey(key)}`)
    expect(url.pathname.startsWith('/capgo/')).toBe(true)
    // The key comes back whole: nothing was resolved or dropped.
    const back = url.pathname.slice('/capgo/'.length).split('/').map(decodeURIComponent).join('/')
    expect(back).toBe(key)
  })

  it('refuses an empty key, which would address the bucket itself', () => {
    expect(code(() => s3Url(endpoint, 'capgo', ''))).toBe('InvalidObjectName')
  })

  it('refuses a key over 1024 bytes', () => {
    expect(code(() => s3Url(endpoint, 'capgo', 'a'.repeat(1024)))).toBeUndefined()
    expect(code(() => s3Url(endpoint, 'capgo', 'a'.repeat(1025)))).toBe('InvalidObjectName')
    expect(code(() => s3Url(endpoint, 'capgo', 'é'.repeat(512)))).toBeUndefined()
    expect(code(() => s3Url(endpoint, 'capgo', 'é'.repeat(513)))).toBe('InvalidObjectName')
    expect(code(() => s3Url(endpoint, 'capgo', `${'界'.repeat(341)}a`))).toBeUndefined()
    expect(code(() => s3Url(endpoint, 'capgo', `${'界'.repeat(341)}aa`))).toBe('InvalidObjectName')
    expect(code(() => s3Url(endpoint, 'capgo', '😀'.repeat(256)))).toBeUndefined()
    expect(code(() => s3Url(endpoint, 'capgo', `${'😀'.repeat(256)}a`))).toBe('InvalidObjectName')
  })

  it('refuses an invalid bucket name', () => {
    for (const bucket of ['..', '.', 'a/b', 'Capgo', 'a..b', 'x', ''])
      expect(code(() => s3Url(endpoint, bucket, 'k'))).toBe('InvalidBucketName')
  })

  it('addresses the bucket itself only for key null', () => {
    expect(s3Url(endpoint, 'capgo', null, 'list-type=2').toString()).toBe('http://s3.internal:9000/capgo?list-type=2')
  })
})

describe('splitObjectPath', () => {
  it('splits the bucket from the key', () => {
    expect(splitObjectPath('capgo/a/b/c', buckets)).toEqual({ bucket: 'capgo', key: 'a/b/c' })
  })

  it('refuses buckets not in the allowlist', () => {
    expect(code(() => splitObjectPath('other/a', buckets))).toBe('AccessDenied')
    expect(code(() => splitObjectPath('../a', buckets))).toBe('AccessDenied')
    expect(code(() => splitObjectPath('capgo-other/a', buckets))).toBe('AccessDenied')
  })

  it('refuses a path with no bucket', () => {
    expect(code(() => splitObjectPath('capgo', buckets))).toBe('InvalidBucketName')
    expect(code(() => splitObjectPath('/capgo/a', buckets))).toBe('InvalidBucketName')
  })

  it('refuses dot segments and empty keys', () => {
    expect(code(() => splitObjectPath('capgo/../other/x', buckets))).toBe('InvalidObjectName')
    expect(code(() => splitObjectPath('capgo/', buckets))).toBe('InvalidObjectName')
  })

  it('checks only the bucket of a listing prefix, which is query data', () => {
    expect(splitObjectPath('capgo/', buckets, true)).toEqual({ bucket: 'capgo', key: '' })
    expect(splitObjectPath('capgo/.', buckets, true)).toEqual({ bucket: 'capgo', key: '.' })
    expect(code(() => splitObjectPath('other/.', buckets, true))).toBe('AccessDenied')
  })
})
