// The conformance suite's view of the R2 binding: each POST runs one R2 call on `R2` (or on
// `R2_NOT_ALLOWED`, bound to a bucket outside S3_BUCKETS) and answers what the binding returned.
// Bodies are generated here from `{size, seed}` (or `{text}`) so large puts don't cross the wire.

function bytes(data) {
  if (data.text !== undefined)
    return new TextEncoder().encode(data.text)
  if (data.base64 !== undefined)
    return Uint8Array.from(atob(data.base64), c => c.charCodeAt(0))
  const out = new Uint8Array(data.size)
  for (let i = 0; i < out.length; i++)
    out[i] = (i * 31 + data.seed) & 0xFF
  return out
}

function hex(buffer) {
  return Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('')
}

function describe(o) {
  if (o === null)
    return null
  return {
    key: o.key,
    size: o.size,
    etag: o.etag,
    httpEtag: o.httpEtag,
    version: o.version,
    uploaded: o.uploaded.getTime(),
    httpMetadata: o.httpMetadata,
    customMetadata: o.customMetadata,
    range: o.range,
    checksums: o.checksums.toJSON(),
  }
}

async function withBody(o) {
  if (o === null || !('body' in o))
    return describe(o)
  const buffer = await o.arrayBuffer()
  const headers = new Headers()
  o.writeHttpMetadata(headers)
  return {
    ...describe(o),
    byteLength: buffer.byteLength,
    sha256: hex(await crypto.subtle.digest('SHA-256', buffer)),
    base64: buffer.byteLength <= 4096 ? btoa(String.fromCharCode(...new Uint8Array(buffer))) : undefined,
    writtenHeaders: Object.fromEntries(headers),
  }
}

async function run(bucket, op) {
  switch (op.op) {
    case 'put':
      return describe(await bucket.put(op.key, bytes(op.data), op.options))
    case 'head':
      return describe(await bucket.head(op.key))
    case 'get': {
      const options = { ...op.options }
      if (op.rangeHeader !== undefined)
        options.range = new Headers({ range: op.rangeHeader })
      return withBody(await bucket.get(op.key, options))
    }
    case 'delete':
      await bucket.delete(op.keys ?? op.key)
      return null
    case 'list': {
      const listed = await bucket.list(op.options)
      return { ...listed, objects: listed.objects.map(describe) }
    }
    case 'mpCreate':
      return { uploadId: (await bucket.createMultipartUpload(op.key, op.options)).uploadId }
    case 'mpPart': {
      const upload = bucket.resumeMultipartUpload(op.key, op.uploadId)
      return await upload.uploadPart(op.partNumber, bytes(op.data))
    }
    case 'mpComplete':
      return describe(await bucket.resumeMultipartUpload(op.key, op.uploadId).complete(op.parts))
    case 'mpAbort':
      await bucket.resumeMultipartUpload(op.key, op.uploadId).abort()
      return null
  }
  throw new Error(`unknown op ${op.op}`)
}

export default {
  async fetch(request, env) {
    const op = await request.json()
    const bucket = op.binding === 'R2_NOT_ALLOWED' ? env.R2_NOT_ALLOWED : env.R2
    try {
      return Response.json({ result: await run(bucket, op) })
    }
    catch (error) {
      return Response.json({ error: String(error?.message ?? error) })
    }
  },
}
