import { describe, expect, it } from 'vitest'
import { fromS3Response, mapCode, readS3Error } from '../../src/errors'
import { children, childText, escapeXml, parseXml } from '../../src/xml'

describe('parseXml', () => {
  it('reads MinIO ListParts ETags written as &#34; references', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ListPartsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Bucket>capgo</Bucket><Key>a/b.zip</Key>
<Part><PartNumber>1</PartNumber><ETag>&#34;5d41402abc4b2a76b9719d911017c592&#34;</ETag><Size>5242880</Size></Part>
<Part><PartNumber>2</PartNumber><ETag>&quot;7d793037a0760186574b0282f2f435e7&quot;</ETag><Size>1234</Size></Part>
<IsTruncated>false</IsTruncated></ListPartsResult>`
    const root = parseXml(xml)
    expect(root.name).toBe('ListPartsResult')
    const parts = children(root, 'Part').map(p => [childText(p, 'PartNumber'), childText(p, 'ETag'), childText(p, 'Size')])
    expect(parts).toEqual([
      ['1', '"5d41402abc4b2a76b9719d911017c592"', '5242880'],
      ['2', '"7d793037a0760186574b0282f2f435e7"', '1234'],
    ])
  })

  it('decodes every reference form, CDATA, and keeps spaces in text', () => {
    const root = parseXml('<R><K> a&amp;b &lt;&gt;&apos;&#x22;&#X41;&#128512; </K><C><![CDATA[<raw & text>]]></C><E/></R>')
    expect(childText(root, 'K')).toBe(' a&b <>\'"A😀 ')
    expect(childText(root, 'C')).toBe('<raw & text>')
    expect(childText(root, 'E')).toBe('')
  })

  it('skips attributes, including a quoted ">", and namespace prefixes', () => {
    const root = parseXml('<s3:Result xmlns:s3="urn:x" note="a>b"><s3:Key k=\'1\'>v</s3:Key></s3:Result>')
    expect(root.name).toBe('Result')
    expect(childText(root, 'Key')).toBe('v')
  })

  it.each([
    ['<!DOCTYPE x [<!ENTITY e "boom">]><x>&e;</x>'],
    ['<a><b></a></b>'],
    ['<a>'],
    ['<a>&unknown;</a>'],
    ['<a>& b</a>'],
    ['<a/><b/>'],
    ['text'],
    [''],
  ])('refuses malformed input %j', (xml) => {
    expect(() => parseXml(xml)).toThrow()
  })

  it('escapes text for a request body', () => {
    expect(escapeXml('"a"&<b>\'')).toBe('&quot;a&quot;&amp;&lt;b&gt;&apos;')
  })
})

describe('S3 errors', () => {
  it('reads an Error document', () => {
    expect(readS3Error('<?xml version="1.0"?><Error><Code>NoSuchUpload</Code><Message>gone</Message></Error>'))
      .toEqual({ code: 'NoSuchUpload', message: 'gone' })
    expect(readS3Error('<ListBucketResult/>')).toBeNull()
    expect(readS3Error('not xml')).toBeNull()
  })

  it('maps server-specific codes to the ones r2.js knows', () => {
    expect(mapCode('XMinioInvalidObjectName')).toBe('InvalidObjectName')
    expect(mapCode('InvalidPartOrder')).toBe('InvalidPart')
    expect(mapCode('NoSuchKey')).toBe('NoSuchKey')
    expect(mapCode('SlowDown')).toBe('SlowDown')
  })

  it('names bodiless failures by status, and a lost conditional race 412', async () => {
    expect((await fromS3Response(new Response(null, { status: 404 }))).code).toBe('NoSuchKey')
    expect((await fromS3Response(new Response(null, { status: 412 }))).code).toBe('PreconditionFailed')
    expect((await fromS3Response(new Response(null, { status: 416 }))).code).toBe('InvalidRange')
    const conflict = await fromS3Response(new Response('<Error><Code>ConditionalRequestConflict</Code></Error>', { status: 409 }))
    expect([conflict.status, conflict.code]).toEqual([412, 'PreconditionFailed'])
    const other = await fromS3Response(new Response('<Error><Code>AccessDenied</Code><Message>no</Message></Error>', { status: 403 }))
    expect([other.status, other.code, other.message]).toEqual([403, 'AccessDenied', 'no'])
    expect((await fromS3Response(new Response('', { status: 502 }))).code).toBe('HTTP502')
  })
})
