import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../../supabase/functions/_backend/utils/hono.ts'
import type { EmailContent } from './render.ts'
import { quickError } from '../../../supabase/functions/_backend/utils/hono.ts'
import { cloudlog } from '../../../supabase/functions/_backend/utils/logging.ts'
import { getEnv } from '../../../supabase/functions/_backend/utils/utils.ts'
import { isSmtpConfigured, sendSmtpEmail } from './smtp.ts'

const DEFAULT_EMAIL_FROM = 'noreply@capgo.app'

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
