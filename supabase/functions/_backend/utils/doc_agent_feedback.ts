import type { Context } from 'hono'
import { z } from 'zod'
import { sha256Hex } from '../mcp/oauth_utils.ts'
import { CacheHelper } from './cache.ts'
import { getClientIP } from './rate_limit.ts'
import { closeClient, getPgClient, withPgTransaction } from './pg.ts'

export const DOC_FEEDBACK_KINDS = ['question', 'frustration', 'bug', 'suggestion'] as const
export type DocFeedbackKind = typeof DOC_FEEDBACK_KINDS[number]

export const DOC_FEEDBACK_SOURCES = ['mcp', 'cli'] as const
export type DocFeedbackSource = typeof DOC_FEEDBACK_SOURCES[number]

export const DOC_FEEDBACK_MAX_MESSAGE_LENGTH = 4000
export const DOC_FEEDBACK_MAX_CONTEXT_LENGTH = 2000
export const DOC_FEEDBACK_DEDUPE_WINDOW_SECONDS = 7 * 24 * 60 * 60

const DOC_FEEDBACK_PAGE_HOST = 'capgo.app'

const API_KEY_RATE_LIMIT = { max: 120, ttlSeconds: 60 * 60 }
const IP_RATE_LIMIT = { max: 30, ttlSeconds: 60 * 60 }
const RATE_LIMIT_IP_PATH = '/rate-limit/doc-feedback/ip'
const RATE_LIMIT_KEY_PATH = '/rate-limit/doc-feedback/apikey'

const CAPGO_API_KEY_PREFIX = /capg_[a-z0-9_]+/gi
const BEARER_JWT = /\bBearer\s+[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/gi
const GENERIC_JWT = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g
const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi
const PASSWORD_LIKE = /(password|passwd|secret|api[_-]?key|token)\s*[:=]\s*\S+/gi

export const docFeedbackInputSchema = z.object({
  page: z.string().trim().min(1).max(2048),
  kind: z.enum(DOC_FEEDBACK_KINDS),
  message: z.string().trim().min(1).max(DOC_FEEDBACK_MAX_MESSAGE_LENGTH),
  context: z.string().trim().max(DOC_FEEDBACK_MAX_CONTEXT_LENGTH).optional(),
  orgId: z.string().uuid().optional(),
  cliVersion: z.string().trim().max(64).optional(),
  sdkVersion: z.string().trim().max(64).optional(),
})

export type DocFeedbackInput = z.infer<typeof docFeedbackInputSchema>

export interface DocFeedbackSubmitIdentity {
  userId: string | null
  orgId: string | null
  apikeyId: number | null
}

export interface DocFeedbackAck {
  id: string
  deduplicated: boolean
  repeatCount: number
}

export function scrubDocFeedbackText(value: string): string {
  return value
    .replace(CAPGO_API_KEY_PREFIX, '[redacted-api-key]')
    .replace(BEARER_JWT, 'Bearer [redacted-token]')
    .replace(GENERIC_JWT, '[redacted-jwt]')
    .replace(EMAIL_PATTERN, '[redacted-email]')
    .replace(PASSWORD_LIKE, '$1 [redacted]')
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

export function normalizeDocFeedbackMessageForHash(message: string): string {
  return collapseWhitespace(scrubDocFeedbackText(message)).toLowerCase()
}

export async function hashDocFeedbackMessage(message: string): Promise<string> {
  return sha256Hex(normalizeDocFeedbackMessageForHash(message))
}

export function normalizeDocFeedbackPage(page: string): { pagePath: string, pageUrl: string } {
  const trimmed = page.trim()
  let parsed: URL
  try {
    parsed = trimmed.startsWith('http://') || trimmed.startsWith('https://')
      ? new URL(trimmed)
      : new URL(trimmed.startsWith('/') ? trimmed : `/${trimmed}`, `https://${DOC_FEEDBACK_PAGE_HOST}`)
  }
  catch {
    throw new Error('invalid_doc_page')
  }
  if (parsed.hostname !== DOC_FEEDBACK_PAGE_HOST && parsed.hostname !== `www.${DOC_FEEDBACK_PAGE_HOST}`)
    throw new Error('invalid_doc_page_host')
  if (!parsed.pathname.startsWith('/docs'))
    throw new Error('invalid_doc_page_path')
  let pathname = parsed.pathname.replace(/\/{2,}/g, '/')
  if (pathname.length > 1 && pathname.endsWith('/'))
    pathname = pathname.slice(0, -1)
  const pageUrl = `${parsed.origin}${pathname}${parsed.search}${parsed.hash}`
  return { pagePath: pathname, pageUrl }
}

function buildContextPayload(input: DocFeedbackInput): Record<string, string> | null {
  const parts: Record<string, string> = {}
  if (input.context)
    parts.agent_context = scrubDocFeedbackText(input.context)
  if (input.cliVersion)
    parts.cli_version = input.cliVersion
  if (input.sdkVersion)
    parts.sdk_version = input.sdkVersion
  return Object.keys(parts).length ? parts : null
}

async function bumpRateLimit(c: Context, path: string, keyParams: Record<string, string>, limit: { max: number, ttlSeconds: number }): Promise<boolean> {
  const cache = new CacheHelper(c)
  const cacheKey = cache.buildRequest(path, keyParams)
  const existing = await cache.matchJson<{ count: number }>(cacheKey)
  const count = (existing?.count ?? 0) + 1
  await cache.putJson(cacheKey, { count }, limit.ttlSeconds)
  return count > limit.max
}

async function clientIpHash(c: Context): Promise<string | null> {
  const ip = getClientIP(c)
  if (ip === 'unknown')
    return null
  return sha256Hex(`doc-feedback-ip:${ip}`)
}

export async function isDocFeedbackRateLimited(c: Context, identity: DocFeedbackSubmitIdentity): Promise<boolean> {
  if (identity.apikeyId !== null) {
    return bumpRateLimit(c, RATE_LIMIT_KEY_PATH, { apikey_id: String(identity.apikeyId) }, API_KEY_RATE_LIMIT)
  }
  const ipHash = await clientIpHash(c)
  if (!ipHash)
    return false
  return bumpRateLimit(c, RATE_LIMIT_IP_PATH, { ip: ipHash }, IP_RATE_LIMIT)
}

export async function submitAgentDocFeedback(
  c: Context,
  input: DocFeedbackInput,
  identity: DocFeedbackSubmitIdentity,
  source: DocFeedbackSource,
): Promise<DocFeedbackAck> {
  const { pagePath, pageUrl } = normalizeDocFeedbackPage(input.page)
  const message = scrubDocFeedbackText(input.message)
  if (!collapseWhitespace(message))
    throw new Error('empty_message')
  const messageHash = await hashDocFeedbackMessage(message)
  const context = buildContextPayload(input)
  const ipHash = await clientIpHash(c)
  const orgId = identity.orgId ?? input.orgId ?? null

  const pg = await getPgClient(c, false)
  try {
    return await withPgTransaction(pg, async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`agent_doc_feedback:${pagePath}:${messageHash}`])
      const existing = await tx.query<{ id: string, repeat_count: number }>(
        `SELECT "id", "repeat_count"
         FROM "public"."agent_doc_feedback"
         WHERE "page_path" = $1
           AND "message_hash" = $2
           AND "last_seen_at" > now() - make_interval(secs => $3)
         ORDER BY "last_seen_at" DESC
         LIMIT 1`,
        [pagePath, messageHash, DOC_FEEDBACK_DEDUPE_WINDOW_SECONDS],
      )
      if (existing.rows[0]) {
        const row = existing.rows[0]
        const repeatCount = Number(row.repeat_count) + 1
        await tx.query(
          `UPDATE "public"."agent_doc_feedback"
           SET "repeat_count" = $2, "last_seen_at" = now()
           WHERE "id" = $1`,
          [row.id, repeatCount],
        )
        return { id: row.id, deduplicated: true, repeatCount }
      }
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO "public"."agent_doc_feedback" (
          "page_path", "page_url", "kind", "message", "message_hash", "context",
          "user_id", "org_id", "apikey_id", "ip_hash", "source"
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        RETURNING "id"`,
        [
          pagePath,
          pageUrl,
          input.kind,
          message,
          messageHash,
          context ? JSON.stringify(context) : null,
          identity.userId,
          orgId,
          identity.apikeyId,
          ipHash,
          source,
        ],
      )
      const id = inserted.rows[0]?.id
      if (!id)
        throw new Error('insert_failed')
      return { id, deduplicated: false, repeatCount: 1 }
    })
  }
  finally {
    closeClient(c, pg)
  }
}