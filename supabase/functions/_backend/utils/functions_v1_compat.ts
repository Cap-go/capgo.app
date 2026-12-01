// Supabase Edge Functions were served under <supabase url>/functions/v1/<name>/...
// Capgo no longer ships them: every handler runs in a Cloudflare Worker. Old
// clients (CLIs before the api.capgo.app switch, self-hosted plugin configs,
// webhooks registered on the Supabase URL) and database wakeups still use the
// old paths, so the sb.capgo.app snippet (prod) and the local router (dev, CI)
// map them onto the worker that now serves them.
//
// Keep this file dependency-free: the Cloudflare snippet bundles it.

export const FUNCTIONS_V1_PREFIX = '/functions/v1/'

export type LegacyFunctionsWorker = 'api' | 'plugin' | 'files'

export interface LegacyFunctionsRoute {
  worker: LegacyFunctionsWorker
  /** Path on that worker, without the /functions/v1 prefix (query string kept separately). */
  path: string
}

const PLUGIN_FUNCTIONS = new Set(['updates', 'stats', 'channel_self'])
// The files worker also serves the upload/download helpers the old `private`
// edge function exposed.
const FILES_PRIVATE_PATHS = ['/private/upload_link', '/private/download_link', '/private/files']

function startsWithSegment(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`)
}

/** Worker and path for a /functions/v1/... pathname, or null for any other path. */
export function mapLegacyFunctionsPath(pathname: string): LegacyFunctionsRoute | null {
  if (!pathname.startsWith(FUNCTIONS_V1_PREFIX))
    return null
  const path = `/${pathname.slice(FUNCTIONS_V1_PREFIX.length)}`
  const name = path.split('/')[1] ?? ''
  if (!name)
    return null
  if (PLUGIN_FUNCTIONS.has(name))
    return { worker: 'plugin', path }
  // The deleted updates_debug edge function served the same /updates handler.
  if (name === 'updates_debug')
    return { worker: 'plugin', path: `/updates${path.slice('/updates_debug'.length)}` }
  if (name === 'files' || FILES_PRIVATE_PATHS.some(prefix => startsWithSegment(path, prefix)))
    return { worker: 'files', path }
  return { worker: 'api', path }
}
