// S3 calls for the capgo-workers smoke test (smoke.sh), signed with aws4fetch.
//
//   bun s3.ts bucket <name>              create a bucket (an existing one is fine)
//   bun s3.ts put <bucket> <key> <file>  upload a file
//
// Reads S3_ENDPOINT (as seen from the host), S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY.

import { readFileSync } from 'node:fs'
import { AwsClient } from 'aws4fetch'

function env(name: string): string {
  const value = process.env[name]
  if (!value)
    throw new Error(`${name} is not set`)
  return value
}

async function main(argv: string[]): Promise<void> {
  const endpoint = env('S3_ENDPOINT').replace(/\/+$/, '')
  const client = new AwsClient({
    accessKeyId: env('S3_ACCESS_KEY_ID'),
    secretAccessKey: env('S3_SECRET_ACCESS_KEY'),
    region: process.env.S3_REGION || 'us-east-1',
    service: 's3',
  })
  const [command, bucket, key, file] = argv
  if (command === 'bucket' && bucket) {
    const response = await client.fetch(`${endpoint}/${bucket}`, { method: 'PUT' })
    if (!response.ok && response.status !== 409)
      throw new Error(`CreateBucket ${bucket}: ${response.status} ${await response.text()}`)
    return
  }
  if (command === 'put' && bucket && key && file) {
    const path = key.split('/').map(encodeURIComponent).join('/')
    const response = await client.fetch(`${endpoint}/${bucket}/${path}`, { method: 'PUT', body: readFileSync(file) })
    if (!response.ok)
      throw new Error(`PutObject ${bucket}/${key}: ${response.status} ${await response.text()}`)
    return
  }
  throw new Error('usage: bun s3.ts bucket <name> | put <bucket> <key> <file>')
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
