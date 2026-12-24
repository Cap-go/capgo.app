import type { Context } from 'hono'
import { cloudlog, cloudlogErr } from './logging.ts'
import { getEnv } from './utils.ts'

// capgo.app on DataFast. The website's tracking script and the API share this site.
export const DATAFAST_WEBSITE_ID = '66bcb7fa4038d5b1e5ea89eb'
const DATAFAST_API_BASE = 'https://datafa.st/api/v1'
// Signups wait for this call, so it is kept short: the website falls back to its browser event.
const SIGNUP_TIMEOUT_MS = 2_000
const VISITOR_ID = /^[\w-]{8,128}$/

export function isDatafastVisitorId(value: unknown): value is string {
  return typeof value === 'string' && VISITOR_ID.test(value)
}

// A `df_` website key implies the site. A `dft_` account token is refused (400) without `?websiteId=`.
export function datafastApiUrl(path: string, apiKey: string) {
  const url = `${DATAFAST_API_BASE}/${path}`
  return apiKey.startsWith('dft_') ? `${url}?websiteId=${DATAFAST_WEBSITE_ID}` : url
}

/**
 * Records the `signup` goal from the API once the account exists. The browser call it replaces was lost whenever
 * the DataFast script had not loaded before the redirect to the console (mostly on mobile). Returns whether
 * DataFast recorded it, so the website only sends its own event when this did not.
 */
export async function trackDatafastSignup(c: Context, visitorId: unknown, email: string): Promise<boolean> {
  const apiKey = getEnv(c, 'DATAFAST_API_KEY')
  if (!apiKey || !isDatafastVisitorId(visitorId))
    return false
  try {
    const response = await fetch(datafastApiUrl('goals', apiKey), {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ datafast_visitor_id: visitorId, name: 'signup', metadata: { email: email.slice(0, 255) } }),
      signal: AbortSignal.timeout(SIGNUP_TIMEOUT_MS),
    })
    if (!response.ok) {
      // 404 means the visitor has no pageview yet: the website's own event can still record it.
      cloudlog({ requestId: c.get('requestId'), message: 'DataFast signup not recorded', status: response.status, body: (await response.text()).slice(0, 300) })
      return false
    }
    return true
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'DataFast signup tracking failed', error })
    return false
  }
}
