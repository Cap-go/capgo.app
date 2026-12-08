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
  /** Short reassurance chips under the intro (e.g. what data is read). */
  facts?: string[]
  note?: string
  tone?: 'default' | 'error' | 'success'
}

const LOGO = '<svg viewBox="0 0 1024 1024" width="28" height="28" aria-hidden="true"><rect width="1024" height="1024" rx="224" fill="#001827"/><path fill="#fff" fill-rule="evenodd" transform="translate(512 512) rotate(-45) scale(0.85)" d="M-190-340H190A150 150 0 0 1 340-190V190A150 150 0 0 1 190 340H-190A150 150 0 0 1-340 190V-190A150 150 0 0 1-190-340ZM-160-145A45 45 0 0 1-70-145V145A45 45 0 0 1-160 145V50H-195A45 45 0 0 1-240 5V-5A45 45 0 0 1-195-50H-160ZM160-145A45 45 0 0 0 70-145V145A45 45 0 0 0 160 145V50H195A45 45 0 0 0 240 5V-5A45 45 0 0 0 195-50H160Z"/></svg>'

const ICONS: Record<NonNullable<PhonePageInput['tone']>, string> = {
  default: '<path d="M8 2.5h8A1.5 1.5 0 0 1 17.5 4v16a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 20V4A1.5 1.5 0 0 1 8 2.5Z"/><path d="M10.5 18.5h3"/>',
  success: '<path d="m6 12.5 4 4 8-9"/>',
  error: '<path d="M12 7.5v6"/><path d="M12 17h.01"/>',
}

const STYLE = `
:root{color-scheme:light dark;--bg:#f4f6f9;--card:#fff;--text:#0b1524;--muted:#5b6678;--accent:#119eff;--accent-press:#0a86dc;--accent-soft:#e7f4ff;--border:#e3e8ef;--error:#d92d20;--error-soft:#fdecea;--success:#079455;--success-soft:#e6f6ee;--note:#f7f9fc}
@media (prefers-color-scheme:dark){:root{--bg:#000d16;--card:#0c1b28;--text:#f1f5f9;--muted:#98a6b8;--accent-soft:#0b2a42;--border:#1c2e40;--error:#f97066;--error-soft:#3a1512;--success:#47cd89;--success-soft:#0b2e1f;--note:#0f2333}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:var(--bg);color:var(--text);font:16px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:440px;margin:0 auto;padding:20px 16px 40px}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:17px;letter-spacing:-.01em;margin:0 0 20px}
.card{background:var(--card);border:1px solid var(--border);border-radius:20px;padding:28px 20px 24px;box-shadow:0 1px 2px rgba(16,24,40,.04),0 8px 24px rgba(16,24,40,.06)}
.icon{width:56px;height:56px;border-radius:16px;display:grid;place-items:center;margin:0 0 18px;background:var(--accent-soft);color:var(--accent)}
.icon svg{width:28px;height:28px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.success .icon{background:var(--success-soft);color:var(--success);border-radius:50%}
.error .icon{background:var(--error-soft);color:var(--error);border-radius:50%}
h1{font-size:24px;line-height:1.25;letter-spacing:-.02em;margin:0 0 10px}
.intro{margin:0 0 20px;color:var(--muted)}
.facts{display:flex;flex-wrap:wrap;gap:6px;margin:-8px 0 22px;padding:0;list-style:none}
.facts li{font-size:13px;font-weight:500;color:var(--muted);background:var(--note);border:1px solid var(--border);border-radius:999px;padding:3px 10px}
.btn{display:block;text-align:center;text-decoration:none;font-weight:600;font-size:17px;padding:15px 16px;border-radius:14px;margin:0 0 10px;background:var(--accent);color:#fff}
.btn:active{background:var(--accent-press)}
.btn.secondary{background:transparent;color:var(--accent);border:1.5px solid var(--accent)}
.steps{list-style:none;counter-reset:s;margin:24px 0 0;padding:20px 0 0;border-top:1px solid var(--border)}
.steps li{counter-increment:s;position:relative;padding:0 0 18px 42px;font-size:15px}
.steps li:last-child{padding-bottom:0}
.steps li::before{content:counter(s);position:absolute;left:0;top:-1px;width:28px;height:28px;border-radius:50%;display:grid;place-items:center;font-size:14px;font-weight:700;background:var(--accent-soft);color:var(--accent)}
.steps li:not(:last-child)::after{content:"";position:absolute;left:13.5px;top:31px;bottom:3px;width:1px;background:var(--border)}
.note{margin:20px 0 0;padding:12px 14px;border-radius:12px;background:var(--note);border:1px solid var(--border);font-size:14px;color:var(--muted)}
footer{text-align:center;font-size:12px;color:var(--muted);margin:20px 0 0}
`

export function renderPhonePage(input: PhonePageInput): string {
  const tone = input.tone ?? 'default'
  const actions = (input.actions ?? [])
    .map(action => `<a class="btn${action.secondary ? ' secondary' : ''}" href="${escapeHtml(action.href)}">${escapeHtml(action.label)}</a>`)
    .join('')
  const facts = input.facts?.length ? `<ul class="facts">${input.facts.map(fact => `<li>${escapeHtml(fact)}</li>`).join('')}</ul>` : ''
  const steps = input.steps?.length ? `<ol class="steps">${input.steps.map(step => `<li>${escapeHtml(step)}</li>`).join('')}</ol>` : ''
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(input.title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<div class="brand">${LOGO}Capgo</div>
<div class="card ${tone}">
<div class="icon"><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[tone]}</svg></div>
<h1>${escapeHtml(input.heading)}</h1>
${input.intro ? `<p class="intro">${escapeHtml(input.intro)}</p>` : ''}
${facts}
${actions}
${steps}
${input.note ? `<p class="note">${escapeHtml(input.note)}</p>` : ''}
</div>
<footer>Secure link from Capgo · capgo.app</footer>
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
