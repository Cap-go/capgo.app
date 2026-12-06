/**
 * Minimal standalone HTML pages opened on a phone from a link the user's AI assistant gives
 * (iPhone registration, build install). No login, no scripts, no external resources.
 */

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
}

export interface PhonePageInput {
  title: string
  heading: string
  intro?: string
  actions?: PhonePageAction[]
  steps?: string[]
  note?: string
  tone?: 'default' | 'error' | 'success'
}

const STYLE = `
:root{color-scheme:light dark;--bg:#f7f7f8;--card:#fff;--text:#111827;--muted:#4b5563;--accent:#119eff;--accent-text:#fff;--border:#e5e7eb;--error:#b91c1c;--success:#047857}
@media (prefers-color-scheme:dark){:root{--bg:#0b0f17;--card:#151b26;--text:#f3f4f6;--muted:#9ca3af;--border:#273142;--error:#f87171;--success:#34d399}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
main{max-width:480px;margin:0 auto;padding:32px 16px}
.card{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:24px}
.brand{font-weight:600;color:var(--muted);font-size:14px;margin:0 0 16px}
h1{font-size:22px;line-height:1.3;margin:0 0 8px}.error h1{color:var(--error)}.success h1{color:var(--success)}
p{margin:0 0 16px;color:var(--muted)}
.btn{display:block;text-align:center;text-decoration:none;font-weight:600;padding:14px 16px;border-radius:12px;margin:0 0 12px;background:var(--accent);color:var(--accent-text)}
.btn.secondary{background:transparent;color:var(--accent);border:1px solid var(--accent)}
ol{padding-left:20px;margin:16px 0;color:var(--text)}li{margin:0 0 8px}
.note{font-size:14px;margin:16px 0 0}
`

export function renderPhonePage(input: PhonePageInput): string {
  const actions = (input.actions ?? [])
    .map(action => `<a class="btn${action.secondary ? ' secondary' : ''}" href="${escapeHtml(action.href)}">${escapeHtml(action.label)}</a>`)
    .join('')
  const steps = input.steps?.length ? `<ol>${input.steps.map(step => `<li>${escapeHtml(step)}</li>`).join('')}</ol>` : ''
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
<div class="card ${input.tone ?? 'default'}">
<p class="brand">Capgo</p>
<h1>${escapeHtml(input.heading)}</h1>
${input.intro ? `<p>${escapeHtml(input.intro)}</p>` : ''}
${actions}
${steps}
${input.note ? `<p class="note">${escapeHtml(input.note)}</p>` : ''}
</div>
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
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': 'default-src \'none\'; style-src \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'; frame-ancestors \'none\'',
    },
  })
}

/** XML escape for plist string values. */
export function escapeXml(value: string): string {
  return escapeHtml(value)
}
