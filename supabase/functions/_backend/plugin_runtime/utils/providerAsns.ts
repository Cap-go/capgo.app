/**
 * First-party networks (ASNs) used by store reviewers when testing submitted
 * app binaries:
 * - Google (`AS15169`): Google Play Review, Play Pre-Launch Report, Firebase
 *   Test Lab. Third-party GCP customer ASNs (`AS396982`, `AS19527`), Google
 *   Fiber (`AS16591`), Google WiFi (`AS36492`), and YouTube (`AS36040`,
 *   `AS43515`) are intentionally excluded — they carry real users, corporate
 *   proxies, and VPN providers, not Play reviewers. Within `AS15169`,
 *   consumer VPNs (VPN by Google, Google Fi VPN) and GCP customer IP ranges
 *   (`cloud.json`) are excluded in `invalids_ip.ts`.
 * - Apple (`AS714`, `AS6185`): Apple App Review worldwide (US, Ireland, APAC,
 *   and any unseen range). iCloud Private Relay egresses through third-party
 *   CDNs (Akamai, Cloudflare, Fastly), not Apple's ASNs.
 *
 * Keep `PROVIDER_ASNS` in `cloudflare_workers/snippet/index.js` in step.
 */
export const GOOGLE_PROVIDER_ASNS = [15169]
export const APPLE_PROVIDER_ASNS = [714, 6185]
export const PROVIDER_INFRA_ASNS = [...GOOGLE_PROVIDER_ASNS, ...APPLE_PROVIDER_ASNS]
