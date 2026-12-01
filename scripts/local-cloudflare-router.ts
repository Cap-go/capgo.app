import type { LocalR2Bucket } from './local-s3-r2.ts'
import { mapLegacyFunctionsPath } from '../supabase/functions/_backend/utils/functions_v1_compat.ts'
import { LOCAL_URL_HEADER, LOCAL_WORKER_HEADER } from './local-cloudflare-proxy-headers.ts'
import { handleLocalS3 } from './local-s3-r2.ts'

interface LocalWorkerBindings {
  API: { fetch: (request: Request) => Promise<Response> }
  PLUGIN: { fetch: (request: Request) => Promise<Response> }
  FILES: { fetch: (request: Request) => Promise<Response> }
  // The files worker's ATTACHMENT_BUCKET (same bucket name), served as S3.
  ATTACHMENTS?: LocalR2Bucket
}

export default {
  fetch(request: Request, env: LocalWorkerBindings): Promise<Response> | Response {
    let target = request.headers.get(LOCAL_WORKER_HEADER) ?? 'api'
    const url = new URL(request.headers.get(LOCAL_URL_HEADER) ?? request.url)
    // Old Supabase Edge Functions paths (/functions/v1/<name>/...): same mapping
    // as the sb.capgo.app snippet in prod, so legacy clients work locally too.
    if (target === 's3') {
      if (!env.ATTACHMENTS)
        return Response.json({ error: 'no_local_attachment_bucket' }, { status: 500 })
      return handleLocalS3(new Request(url, request), env.ATTACHMENTS)
    }
    const legacy = mapLegacyFunctionsPath(url.pathname)
    if (legacy) {
      target = legacy.worker
      url.pathname = legacy.path
    }
    // Prod routes api.capgo.app/files* and plugin.*/files* to the files worker
    // (cloudflare_workers/files/wrangler.jsonc), e.g. the bundle URLs /updates
    // builds from its own host.
    else if (url.pathname === '/files' || url.pathname.startsWith('/files/')) {
      target = 'files'
    }
    const forwarded = new Request(url, request)
    forwarded.headers.delete(LOCAL_WORKER_HEADER)
    forwarded.headers.delete(LOCAL_URL_HEADER)
    switch (target) {
      case 'api': return env.API.fetch(forwarded)
      case 'plugin': return env.PLUGIN.fetch(forwarded)
      case 'files': return env.FILES.fetch(forwarded)
      default: return Response.json({ error: 'unknown_local_worker' }, { status: 400 })
    }
  },
}
