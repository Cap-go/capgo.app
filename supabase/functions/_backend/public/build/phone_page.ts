import type { ReyloRows } from '../../reylo.generated.ts'
import type { Context } from 'hono'
import { downloadImage } from '../../utils/image_storage.ts'
import { assertAllowedImagePath, getStorageAllowedOrigins, isSupabaseStorageImageUrl, normalizeImagePath } from '../../utils/storage.ts'
import { withAdminPg } from './credentials.ts'

/**
 * Minimal standalone HTML pages opened on a phone from a link the user's AI assistant gives
 * (iPhone registration, build install). No login, no scripts, no external stylesheets or fonts.
 */

export const PHONE_PAGE_CONTENT_SECURITY_POLICY = [
  'default-src \'none\'',
  'style-src \'unsafe-inline\'',
  'img-src \'self\' https: data:',
  'base-uri \'none\'',
  'form-action \'none\'',
  'frame-ancestors \'none\'',
].join('; ')

const ALLOWED_ICON_CONTENT_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
])

const CAPGO_LOGO_SVG = '<svg class="brand-mark" viewBox="0 0 1024 1024" aria-hidden="true"><rect width="1024" height="1024" rx="224" fill="#001827"/><path fill="#fff" fill-rule="evenodd" transform="translate(512 512) rotate(-45) scale(0.85)" d="M-190-340H190A150 150 0 0 1 340-190V190A150 150 0 0 1 190 340H-190A150 150 0 0 1-340 190V-190A150 150 0 0 1-190-340ZM-160-145A45 45 0 0 1-70-145V145A45 45 0 0 1-160 145V50H-195A45 45 0 0 1-240 5V-5A45 45 0 0 1-195-50H-160ZM160-145A45 45 0 0 0 70-145V145A45 45 0 0 0 160 145V50H195A45 45 0 0 0 240 5V-5A45 45 0 0 0 195-50H160Z"/></svg>'

const ACTION_ICONS = {
  download: '<svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>',
  iphone: '<svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M12 18h.01"/></svg>',
} as const

const TONE_ICONS = {
  success: '<svg class="tone-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="m8.5 12.5 2.4 2.4 4.8-5.2"/></svg>',
  error: '<svg class="tone-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M12 8v5"/><path d="M12 16.2h.01"/></svg>',
} as const

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\'', '&#39;')
}

export interface PhonePageAction {
  label: string
  href: string
  /** Secondary actions render as outlined buttons. */
  secondary?: boolean
  icon?: keyof typeof ACTION_ICONS
}

export interface PhonePageAppInfo {
  name: string
  subtitle?: string
  iconUrl?: string | null
  badges?: string[]
}

export interface PhonePageDetail {
  label: string
  value: string
  mono?: boolean
  full?: boolean
}

export interface PhonePageInput {
  title: string
  heading: string
  badge?: string
  app?: PhonePageAppInfo
  intro?: string
  details?: PhonePageDetail[]
  actions?: PhonePageAction[]
  stepsTitle?: string
  steps?: string[]
  note?: string
  footer?: string
  tone?: 'default' | 'error' | 'success'
}

export interface LoadedPhoneApp {
  name: string
  iconUrl: string | null
  ownerOrg: string | null
}

export function appMonogram(name: string): string {
  const cleaned = name.trim()
  if (!cleaned)
    return 'A'
  const words = cleaned
    .replace(/^[a-z0-9-]+\.[a-z0-9-]+\./i, '')
    .split(/[\s._-]+/)
    .filter(Boolean)
  if (words.length >= 2)
    return `${words[0]![0] ?? ''}${words[1]![0] ?? ''}`.toUpperCase()
  const single = words[0] ?? cleaned
  return single.slice(0, 2).toUpperCase()
}

export function formatPhoneTimestamp(input: Date | string | number): string | null {
  const date = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(date.getTime()))
    return null
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const month = months[date.getUTCMonth()]
  const day = date.getUTCDate()
  const year = date.getUTCFullYear()
  const hours = String(date.getUTCHours()).padStart(2, '0')
  const minutes = String(date.getUTCMinutes()).padStart(2, '0')
  return `${month} ${day}, ${year} · ${hours}:${minutes} UTC`
}

export function formatTimeRemaining(expSeconds: number, nowMs = Date.now()): string | null {
  const diffSeconds = Math.floor(expSeconds - nowMs / 1000)
  if (diffSeconds <= 0)
    return null
  if (diffSeconds < 3600) {
    const mins = Math.max(1, Math.round(diffSeconds / 60))
    return `in ${mins} min`
  }
  if (diffSeconds < 48 * 3600) {
    const hours = Math.max(1, Math.round(diffSeconds / 3600))
    return `in ${hours} ${hours === 1 ? 'hour' : 'hours'}`
  }
  const days = Math.max(1, Math.round(diffSeconds / 86400))
  return `in ${days} ${days === 1 ? 'day' : 'days'}`
}

export function isSafeExternalIconUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password)
      return false
    return !isSupabaseStorageImageUrl(raw)
  }
  catch {
    return false
  }
}

export function resolveAppIconUrl(
  c: Context,
  rawIconUrl: string | null | undefined,
  scope: { orgId: string | null, appId: string },
  sameOriginIconUrl: string,
): string | null {
  const trimmed = rawIconUrl?.trim()
  if (!trimmed)
    return null
  const allowedOrigins = getStorageAllowedOrigins(c)
  const normalized = normalizeImagePath(trimmed, { allowedOrigins })
  if (normalized && scope.orgId && assertAllowedImagePath(normalized, { orgId: scope.orgId, appId: scope.appId }))
    return sameOriginIconUrl
  if (isSafeExternalIconUrl(trimmed))
    return trimmed
  return null
}

/**
 * Streams an app's R2-stored icon for a verified phone link.
 * Only reads from Capgo's own R2 images bucket under the app's verified ownership prefix
 * and only serves safe raster image types (never SVG or HTML).
 */
export async function servePhoneAppIcon(
  c: Context,
  appId: string,
  expectedOwnerOrg: string | null | undefined,
): Promise<Response> {
  if (!expectedOwnerOrg)
    return new Response('not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })

  let row: { icon_url: string | null, owner_org: string } | undefined
  try {
    row = await withAdminPg(c, async pg => (await pg.query<ReyloRows['servePhoneAppIcon']>(
      'SELECT icon_url, owner_org FROM public.apps WHERE app_id = $1',
      [appId],
    )).rows[0])
  }
  catch {
    return new Response('not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  }
  if (!row?.icon_url || row.owner_org !== expectedOwnerOrg)
    return new Response('not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })

  const normalized = assertAllowedImagePath(
    normalizeImagePath(row.icon_url, { allowedOrigins: getStorageAllowedOrigins(c) }),
    { orgId: row.owner_org, appId },
  )
  if (!normalized)
    return new Response('not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })

  let stored: Response | null
  try {
    stored = await downloadImage(c, normalized)
  }
  catch {
    return new Response('not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  }
  if (!stored)
    return new Response('not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })

  const rawContentType = (stored.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  if (!ALLOWED_ICON_CONTENT_TYPES.has(rawContentType)) {
    await stored.body?.cancel().catch(() => {})
    return new Response('not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  }

  return new Response(stored.body, {
    status: 200,
    headers: {
      'Content-Type': rawContentType,
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': 'default-src \'none\'; sandbox',
    },
  })
}

const STYLE = `
:root{color-scheme:light dark;--bg:#f1f5f9;--bg-accent:#e2e8f0;--card:#ffffff;--surface:#f8fafc;--text:#0f172a;--muted:#475569;--subtle:#64748b;--accent:#119eff;--accent-hover:#0284c7;--accent-text:#ffffff;--border:#e2e8f0;--border-strong:#cbd5e1;--pill-bg:#e0f2fe;--pill-text:#0369a1;--pill-muted-bg:#f1f5f9;--pill-muted-text:#334155;--error:#b91c1c;--error-bg:#fef2f2;--error-border:#fecaca;--success:#047857;--success-bg:#ecfdf5;--success-border:#a7f3d0;--shadow:0 10px 28px -12px rgba(15,23,42,.12),0 2px 6px rgba(15,23,42,.04)}
@media (prefers-color-scheme:dark){:root{--bg:#0b1120;--bg-accent:#111827;--card:#151c2c;--surface:#1c2538;--text:#f8fafc;--muted:#94a3b8;--subtle:#64748b;--accent:#119eff;--accent-hover:#38bdf8;--accent-text:#ffffff;--border:#243047;--border-strong:#334155;--pill-bg:rgba(17,158,255,.16);--pill-text:#7dd3fc;--pill-muted-bg:#243047;--pill-muted-text:#cbd5e1;--error:#f87171;--error-bg:rgba(248,113,113,.12);--error-border:rgba(248,113,113,.3);--success:#34d399;--success-bg:rgba(52,211,153,.12);--success-border:rgba(52,211,153,.3);--shadow:0 16px 34px -14px rgba(0,0,0,.55)}}
*{box-sizing:border-box}
html,body{margin:0;padding:0;min-height:100%}
body{background:radial-gradient(120% 55% at 50% 0%,var(--bg-accent) 0%,var(--bg) 52%);color:var(--text);font:14px/1.45 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:440px;margin:0 auto;padding:10px 14px 18px}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 2px 8px}
.brand{display:inline-flex;align-items:center;gap:8px;font-weight:700;font-size:14.5px;letter-spacing:-.01em;color:var(--text);margin:0}
.brand-mark{width:22px;height:22px;border-radius:6px;flex-shrink:0;box-shadow:0 1px 2px rgba(0,0,0,.16)}
.top-badge{display:inline-flex;align-items:center;font-size:11.5px;font-weight:600;padding:3px 9px;border-radius:999px;background:var(--pill-bg);color:var(--pill-text)}
.card{background:var(--card);border:1px solid var(--border);border-radius:18px;padding:16px;box-shadow:var(--shadow)}
.app-header{display:flex;align-items:center;gap:12px;padding-bottom:12px;margin-bottom:12px;border-bottom:1px solid var(--border)}
.app-icon{width:52px;height:52px;border-radius:13px;flex-shrink:0;overflow:hidden;border:1px solid var(--border);background:linear-gradient(135deg,#001827 0%,#119eff 100%);display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-size:18px;letter-spacing:-.02em;box-shadow:0 3px 10px rgba(15,23,42,.12)}
.app-icon img{width:100%;height:100%;object-fit:cover;display:block;background:var(--card)}
.app-meta{min-width:0;flex:1}
.app-name{font-size:17px;font-weight:700;line-height:1.2;letter-spacing:-.015em;color:var(--text);margin:0;overflow-wrap:anywhere}
.app-id{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:11.5px;color:var(--muted);margin:2px 0 0;overflow-wrap:anywhere}
.badges{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px}
.badge{display:inline-flex;align-items:center;font-size:11px;font-weight:600;line-height:1;padding:4px 7px;border-radius:6px;background:var(--pill-muted-bg);color:var(--pill-muted-text)}
.badge.primary{background:var(--pill-bg);color:var(--pill-text)}
.tone-row{display:flex;align-items:center;gap:8px;margin:0 0 6px}
.tone-pill{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:8px;flex-shrink:0}
.error .tone-pill{background:var(--error-bg);color:var(--error);border:1px solid var(--error-border)}
.success .tone-pill{background:var(--success-bg);color:var(--success);border:1px solid var(--success-border)}
.tone-icon{width:16px;height:16px}
h1{font-size:18px;font-weight:700;line-height:1.25;letter-spacing:-.02em;margin:0 0 4px;color:var(--text)}
.tone-row h1{margin:0}
.error h1{color:var(--error)}
.success h1{color:var(--success)}
.intro{margin:0 0 12px;color:var(--muted);font-size:13.5px;line-height:1.45}
.details{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1px;background:var(--border);border:1px solid var(--border);border-radius:12px;overflow:hidden;margin:0 0 12px}
.detail-cell{background:var(--surface);padding:7px 10px;display:flex;flex-direction:column;gap:1px;min-width:0}
.detail-cell.full{grid-column:1 / -1;flex-direction:row;align-items:baseline;justify-content:space-between;gap:10px;padding:7px 10px}
.detail-label{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.03em;color:var(--subtle);flex-shrink:0}
.detail-value{font-size:13px;color:var(--text);font-weight:600;overflow-wrap:anywhere}
.detail-cell.full .detail-value{text-align:right}
.detail-value.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px;font-weight:500}
.actions{display:flex;flex-direction:column;gap:8px;margin:0 0 12px}
.btn{display:flex;align-items:center;justify-content:center;gap:8px;text-align:center;text-decoration:none;font-weight:600;font-size:15px;padding:13px 16px;border-radius:12px;background:var(--accent);color:var(--accent-text);box-shadow:0 5px 14px -6px rgba(17,158,255,.55);transition:background-color .15s ease,transform .1s ease}
.btn:hover{background:var(--accent-hover)}
.btn:active{transform:scale(.99)}
.btn.secondary{background:transparent;color:var(--accent);border:1px solid var(--border-strong);box-shadow:none}
.btn-icon{width:17px;height:17px;flex-shrink:0}
.steps-box{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:10px 12px;margin:0}
.steps-title{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--subtle);margin:0 0 8px}
.steps{list-style:none;padding:0;margin:0;counter-reset:step}
.steps li{counter-increment:step;display:flex;align-items:flex-start;gap:8px;font-size:12.5px;line-height:1.4;color:var(--text)}
.steps li+li{margin-top:6px}
.steps li::before{content:counter(step);width:19px;height:19px;border-radius:999px;background:var(--pill-bg);color:var(--pill-text);font-size:11px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;margin-top:0}
.note{font-size:12px;line-height:1.4;color:var(--muted);margin:10px 0 0;padding-top:10px;border-top:1px solid var(--border)}
.footer{text-align:center;font-size:11.5px;color:var(--subtle);margin:10px 0 0}
`

function renderAppBadges(badges: string[] | undefined): string {
  if (!badges?.length)
    return ''
  const items = badges.map((badge, index) => {
    const cls = index === 0 ? 'badge primary' : 'badge'
    return `<span class="${cls}">${escapeHtml(badge)}</span>`
  }).join('')
  return `<div class="badges">${items}</div>`
}

function renderAppHeader(app: PhonePageAppInfo): string {
  const icon = app.iconUrl
    ? `<div class="app-icon"><img src="${escapeHtml(app.iconUrl)}" alt="${escapeHtml(app.name)} icon"></div>`
    : `<div class="app-icon" aria-hidden="true">${escapeHtml(appMonogram(app.name))}</div>`
  const subtitle = app.subtitle ? `<p class="app-id">${escapeHtml(app.subtitle)}</p>` : ''
  const badges = renderAppBadges(app.badges)
  return `<div class="app-header">${icon}<div class="app-meta"><p class="app-name">${escapeHtml(app.name)}</p>${subtitle}${badges}</div></div>`
}

function renderDetails(details: PhonePageDetail[]): string {
  const halfIndices: number[] = []
  for (let i = 0; i < details.length; i++) {
    if (!details[i]!.full)
      halfIndices.push(i)
  }
  const orphanHalfIndex = halfIndices.length % 2 === 1 ? halfIndices.at(-1) : undefined
  const cells = details.map((detail, index) => {
    const isFull = Boolean(detail.full) || index === orphanHalfIndex
    const cellClass = isFull ? 'detail-cell full' : 'detail-cell'
    const valueClass = detail.mono ? 'detail-value mono' : 'detail-value'
    return `<div class="${cellClass}"><span class="detail-label">${escapeHtml(detail.label)}</span><span class="${valueClass}">${escapeHtml(detail.value)}</span></div>`
  }).join('')
  return `<div class="details">${cells}</div>`
}

function renderActions(actions: PhonePageAction[] | undefined): string {
  if (!actions?.length)
    return ''
  const buttons = actions.map((action) => {
    const cls = action.secondary ? 'btn secondary' : 'btn'
    const icon = action.icon ? ACTION_ICONS[action.icon] : ''
    return `<a class="${cls}" href="${escapeHtml(action.href)}">${icon}<span>${escapeHtml(action.label)}</span></a>`
  }).join('')
  return `<div class="actions">${buttons}</div>`
}

function renderSteps(steps: string[] | undefined, title: string | undefined): string {
  if (!steps?.length)
    return ''
  const heading = title ? `<p class="steps-title">${escapeHtml(title)}</p>` : ''
  const items = steps.map(step => `<li><span>${escapeHtml(step)}</span></li>`).join('')
  return `<div class="steps-box">${heading}<ol class="steps">${items}</ol></div>`
}

export function renderPhonePage(input: PhonePageInput): string {
  const tone = input.tone ?? 'default'
  const topBadge = input.badge ? `<span class="top-badge">${escapeHtml(input.badge)}</span>` : ''
  const appHeader = input.app ? renderAppHeader(input.app) : ''
  const heading = tone === 'success' || tone === 'error'
    ? `<div class="tone-row"><span class="tone-pill">${TONE_ICONS[tone]}</span><h1>${escapeHtml(input.heading)}</h1></div>`
    : `<h1>${escapeHtml(input.heading)}</h1>`
  const details = input.details?.length ? renderDetails(input.details) : ''
  const actions = renderActions(input.actions)
  const steps = renderSteps(input.steps, input.stepsTitle)
  const note = input.note ? `<p class="note">${escapeHtml(input.note)}</p>` : ''
  const footer = input.footer ? `<p class="footer">${escapeHtml(input.footer)}</p>` : ''

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(input.title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header class="topbar">
<p class="brand">${CAPGO_LOGO_SVG}<span>Capgo</span></p>
${topBadge}
</header>
<div class="card ${tone}">
${appHeader}
${heading}
${input.intro ? `<p class="intro">${escapeHtml(input.intro)}</p>` : ''}
${details}
${actions}
${steps}
${note}
</div>
${footer}
</main>
</body>
</html>`
}

export function phonePageResponse(input: PhonePageInput, status = 200): Response {
  return new Response(renderPhonePage(input), {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': PHONE_PAGE_CONTENT_SECURITY_POLICY,
    },
  })
}

/** XML escape for plist string values. */
export function escapeXml(value: string): string {
  return escapeHtml(value)
}
