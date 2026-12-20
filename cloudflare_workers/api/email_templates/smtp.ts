import type { Context } from 'hono'
import type { WorkerMailerOptions } from 'worker-mailer'
import type { MiddlewareKeyVariables } from '../../../supabase/functions/_backend/utils/hono.ts'
import type { EmailContent } from './render.ts'
import { getEnv } from '../../../supabase/functions/_backend/utils/utils.ts'

export interface OutgoingEmail extends EmailContent {
  to: string
  from: string
}

const DEFAULT_SMTP_PORT = 465
const CONNECT_TIMEOUT_MS = 10_000
const RESPONSE_TIMEOUT_MS = 15_000
const LINE_BREAK = /[\r\n]/

export function isSmtpConfigured(c: Context<MiddlewareKeyVariables>): boolean {
  return getEnv(c, 'SMTP_HOST').trim() !== ''
}

function smtpPort(c: Context<MiddlewareKeyVariables>): number {
  const raw = getEnv(c, 'SMTP_PORT').trim()
  if (!raw)
    return DEFAULT_SMTP_PORT
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('SMTP_PORT must be a port number')
  return port
}

function smtpOptions(c: Context<MiddlewareKeyVariables>): WorkerMailerOptions {
  const username = getEnv(c, 'SMTP_USER')
  // Never use worker-mailer's STARTTLS mode: when the server does not
  // advertise STARTTLS it carries on in plaintext and sends AUTH in the clear.
  // Either TLS from the first byte (default, usually port 465) or plain SMTP,
  // which only an explicit SMTP_TLS=false enables, for local development.
  const tls = getEnv(c, 'SMTP_TLS').trim().toLowerCase() !== 'false'
  return {
    host: getEnv(c, 'SMTP_HOST').trim(),
    port: smtpPort(c),
    secure: tls,
    startTls: false,
    credentials: username ? { username, password: getEnv(c, 'SMTP_PASS') } : undefined,
    authType: ['plain', 'login', 'cram-md5'],
    socketTimeoutMs: CONNECT_TIMEOUT_MS,
    responseTimeoutMs: RESPONSE_TIMEOUT_MS,
  }
}

// worker-mailer writes these values into SMTP commands and headers as given;
// a line break would let the value inject extra commands or headers.
function assertNoLineBreaks(message: OutgoingEmail) {
  const values = [message.to, message.from, message.subject, ...(message.attachments ?? []).map(attachment => attachment.filename)]
  if (values.some(value => LINE_BREAK.test(value)))
    throw new Error('SMTP email field contains a line break')
}

/** Sends one email over SMTP and returns its Message-ID. */
export async function sendSmtpEmail(c: Context<MiddlewareKeyVariables>, message: OutgoingEmail): Promise<string> {
  assertNoLineBreaks(message)
  const options = smtpOptions(c)
  // Loaded on use: Node unit tests import this file and cannot load cloudflare:sockets.
  const { WorkerMailer } = await import('worker-mailer')
  const messageId = `<${crypto.randomUUID()}@${message.from.split('@').pop()}>`
  const mailer = await WorkerMailer.connect(options)
  try {
    await mailer.send({
      from: message.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      headers: { 'Message-ID': messageId },
      attachments: message.attachments?.map(({ filename, content, type }) => ({ filename, content, mimeType: type })),
    })
  }
  finally {
    await mailer.close()
  }
  return messageId
}
