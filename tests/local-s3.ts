// The local S3 front for the files worker's R2 bucket (scripts/local-s3-r2.ts),
// started by scripts/start-cloudflare-workers.sh. Tests read and seed bundle
// and image objects here: it is the bucket both the S3 client and the
// ATTACHMENT_BUCKET binding use, like R2 in prod.
import { cloudflareWorkerUrl } from '../scripts/cloudflare-test-config.ts'

const LOCAL_S3_URL = cloudflareWorkerUrl('CLOUDFLARE_S3_URL', 8790)
const BUCKET = 'capgo'

function objectUrl(key: string) {
  return `${LOCAL_S3_URL}/${BUCKET}/${key.split('/').map(encodeURIComponent).join('/')}`
}

export function localS3Get(key: string): Promise<Response> {
  return fetch(objectUrl(key))
}

export async function localS3Has(key: string): Promise<boolean> {
  const response = await fetch(objectUrl(key), { method: 'HEAD' })
  return response.status === 200
}

export async function localS3Put(key: string, body: BodyInit, contentType = 'application/octet-stream'): Promise<void> {
  const response = await fetch(objectUrl(key), { method: 'PUT', body, headers: { 'content-type': contentType } })
  await response.body?.cancel()
  if (!response.ok)
    throw new Error(`Local S3 PUT ${key} failed with status ${response.status}`)
}

export async function localS3Delete(keys: string[]): Promise<void> {
  await Promise.all(keys.map(async (key) => {
    const response = await fetch(objectUrl(key), { method: 'DELETE' })
    await response.body?.cancel()
  }))
}
