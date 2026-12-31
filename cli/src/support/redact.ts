// Best-effort, conservative redaction for free-text logs before they touch disk.
// Order matters: multi-line PEM blocks first, then line-level token patterns.
const PEM_RE = /-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g

interface RedactionRule {
  re: RegExp
  replace: string
  apply: (match: string, g1: string, g2: string) => string
}

const RULES: RedactionRule[] = [
  { re: PEM_RE, replace: '[REDACTED PRIVATE KEY]', apply: () => '[REDACTED PRIVATE KEY]' },
  // Authorization: Bearer <token>
  { re: /(authorization\s*:\s*bearer\s+)[\w.\-+/=]+/gi, replace: '$1[REDACTED]', apply: (_m, g1) => `${g1}[REDACTED]` },
  // Capgo API keys
  { re: /\bcapg_[A-Za-z0-9]{8,}\b/g, replace: '[REDACTED]', apply: () => '[REDACTED]' },
  { re: /(capgkey\s*[=:]\s*)[\w-]{6,}/gi, replace: '$1[REDACTED]', apply: (_m, g1) => `${g1}[REDACTED]` },
  // generic key/secret/token/password = value
  { re: /\b(api[_-]?key|secret|token|password|passwd|pwd)(\s*[=:]\s*)["']?[\w.\-+/=]{6,}["']?/gi, replace: '$1$2[REDACTED]', apply: (_m, g1, g2) => `${g1}${g2}[REDACTED]` },
  // JSON-style secrets dumped from raw provider (Apple App Store Connect / Google
  // Play) API error bodies, and structured props on the ASC helper's `log` lines.
  // `p8`/`pem` cover a stray private-key-bearing prop the patterns above miss; the
  // closing quote anchors the key, so `"p8Path"` (a useful, non-secret path) is
  // left intact.
  { re: /("(?:access_token|refresh_token|id_token|client_secret|private[_-]?key|apple_key_content|api[_-]?key|token|secret|password|p8|pem)"\s*:\s*")[^"]+(")/gi, replace: '$1[REDACTED]$2', apply: (_m, g1, g2) => `${g1}[REDACTED]${g2}` },
]

export interface RedactionEdit {
  start: number
  end: number
  repLen: number
  cumDelta: number
}

export interface RedactedWithEdits {
  text: string
  editsPerPass: RedactionEdit[][]
}

export function redactSecrets(text: string): string {
  let out = text
  for (const { re, replace } of RULES)
    out = out.replace(re, replace)
  return out
}

// Identical output to `redactSecrets`, plus per-pass edit intervals so callers
// can map original character offsets into the redacted string and detect cuts
// that would bisect a multi-line secret.
export function redactSecretsWithEdits(text: string): RedactedWithEdits {
  let out = text
  const editsPerPass: RedactionEdit[][] = []
  for (const rule of RULES) {
    const edits: RedactionEdit[] = []
    let cumDelta = 0
    out = out.replace(rule.re, (...args: unknown[]) => {
      const match = args[0] as string
      const offset = args[args.length - 2] as number
      const rep = rule.apply(match, args[1] as string, args[2] as string)
      cumDelta += rep.length - match.length
      edits.push({ start: offset, end: offset + match.length, repLen: rep.length, cumDelta })
      return rep
    })
    editsPerPass.push(edits)
  }
  return { text: out, editsPerPass }
}
