// Console Worker. Static assets are served before this code runs, so it only
// sees requests that matched no file in dist (navigation requests still get
// the SPA fallback from not_found_handling without invoking it).
//
// Without it, a missing /assets/* file (an old chunk after a deploy, or a new
// chunk asked from an edge that still serves the previous version) got
// index.html with status 200 and the one year immutable cache from _headers.
// The browser then kept that HTML under the chunk URL and every later import
// of it failed until the user cleared cached files.

interface ConsoleEnv {
  ASSETS: { fetch: (request: Request) => Promise<Response> }
}

const ASSETS_PREFIX = '/assets/'

export function isBuildAssetPath(pathname: string): boolean {
  return pathname.startsWith(ASSETS_PREFIX)
}

export function missingBuildAssetResponse(): Response {
  return new Response('Not found', {
    status: 404,
    headers: {
      'cache-control': 'no-store',
      'content-type': 'text/plain; charset=utf-8',
      'x-content-type-options': 'nosniff',
    },
  })
}

export async function handleConsoleRequest(request: Request, env: ConsoleEnv): Promise<Response> {
  if (isBuildAssetPath(new URL(request.url).pathname))
    return missingBuildAssetResponse()
  return env.ASSETS.fetch(request)
}

export default {
  fetch: handleConsoleRequest,
}
