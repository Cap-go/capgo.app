import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../../supabase/functions/_backend/utils/hono.ts'
import type { EmailContent } from './render.ts'
import { quickError } from '../../../supabase/functions/_backend/utils/hono.ts'
import { cloudlog } from '../../../supabase/functions/_backend/utils/logging.ts'
import { getEnv } from '../../../supabase/functions/_backend/utils/utils.ts'
import { isSmtpConfigured, sendSmtpEmail } from './smtp.ts'

const DEFAULT_EMAIL_FROM = 'noreply@capgo.app'
const RECIPIENT_SUPPRESSED_CODE = 'E_RECIPIENT_SUPPRESSED'
const RECIPIENT_SUPPRESSED_PATTERN = /\bE_RECIPIENT_SUPPRESSED\b/

/**
 * True when Cloudflare Email Service permanently rejects a recipient because
 * the address is on its suppression list (repeated bounces or spam complaints).
 * Retrying the queue message cannot succeed.
 */
export function isRecipientSuppressedError(error: unknown): boolean {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current)
    const { code, message, cause } = current as { code?: unknown, message?: unknown, cause?: unknown }
    if (typeof code === 'string' && (code === RECIPIENT_SUPPRESSED_CODE || code.endsWith(`:${RECIPIENT_SUPPRESSED_CODE}`)))
      return true
    if (typeof message === 'string' && RECIPIENT_SUPPRESSED_PATTERN.test(message))
      return true
    current = cause
  }
  return typeof current === 'string' && RECIPIENT_SUPPRESSED_PATTERN.test(current)
}

/** True when the AUTH_EMAIL binding exists or the SMTP fallback is configured. */
export function isEmailDeliveryConfigured(c: Context<MiddlewareKeyVariables>): boolean {
  return !!c.env?.AUTH_EMAIL || isSmtpConfigured(c)
}

// The Cloudflare AUTH_EMAIL binding is used whenever it exists. SMTP is only a
// fallback for installs without it (local dev, self-hosted Workers).
export async function sendCloudflareEmail(c: Context<MiddlewareKeyVariables>, email: string, content: EmailContent, metadata: Record<string, string>) {
  const from = getEnv(c, 'EMAIL_FROM').trim() || DEFAULT_EMAIL_FROM
  const emailBinding = c.env?.AUTH_EMAIL
  if (emailBinding) {
    const result = await emailBinding.send({ to: email, from, ...content })
    cloudlog({ requestId: c.get('requestId'), message: 'email accepted by Cloudflare', ...metadata, messageId: result.messageId })
    return result.messageId
  }

  if (!isSmtpConfigured(c))
    quickError(500, 'cloudflare_email_unavailable', 'No email delivery configured: bind AUTH_EMAIL or set SMTP_HOST')

  const messageId = await sendSmtpEmail(c, { to: email, from, ...content })
  cloudlog({ requestId: c.get('requestId'), message: 'email accepted by SMTP server', ...metadata, messageId })
  return messageId
}
