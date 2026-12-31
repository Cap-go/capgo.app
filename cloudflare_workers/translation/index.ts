import type { D1Database, ExecutionContext, MessageBatch, Queue } from '@cloudflare/workers-types'
import sourceMessageContexts from '../../messages/en.context.json' with { type: 'json' }
import sourceMessages from '../../messages/en.json' with { type: 'json' }
import { translationStyleGuide } from './style_guides.ts'

const CACHE_TTL_SECONDS = 5 * 60
// Keep unfinished catalogs through the queue's 96-hour retention window.
const PENDING_TRANSLATION_STORE_TTL_SECONDS = 97 * 60 * 60
const READY_TRANSLATION_STORE_TTL_SECONDS = 7 * 24 * 60 * 60
// Workers AI catalog checked 2026-11-14; neither model has planned deprecation.
const DEFAULT_TRANSLATION_MODEL = '@cf/qwen/qwen3.8-27b' // created_at: 2026-08-17
// Qwen has a separate, higher quota than the primary paid reviewer.
const DEFAULT_TRANSLATION_REVIEW_FALLBACK_MODEL = DEFAULT_TRANSLATION_MODEL
const DEFAULT_TRANSLATION_REVIEW_MODEL = '@cf/deepseek-ai/deepseek-v4.1-flash-1017' // created_at: 2026-10-17
// Bump when the prompt, style guides or default models change so every locale is
// translated again instead of serving catalogs made by the previous pipeline.
const TRANSLATION_PIPELINE_VERSION = 5
// Refresh catalogs made before missing answers stayed pending, without invalidating
// reviewed translation memory or regenerating every string in every locale.
const TRANSLATION_CATALOG_VERSION = 1
// Both passes return short structured translations, without reasoning tokens.
const THINKING_MODEL_PREFIXES = [
  '@cf/deepseek-ai/deepseek-v4',
  '@cf/google/gemma-4',
  '@cf/qwen/qwen3',
  '@cf/zai-org/glm-',
]
const MAX_BATCH_CHARACTERS = 6_000
const MAX_BATCH_ITEMS = 60
const TRANSLATION_ATTEMPTS = 3
const TRANSLATION_CACHE_ORIGIN = 'https://plugin.eu.capgo.app'
const TRANSLATION_CACHE_PATH = '/translation/messages-cache'
const TRANSLATION_ESCAPED_HEADER = 'X-Capgo-Translation-Escaped'
const TRANSLATION_ESCAPED_HEADER_VALUE = '1'
const MAX_IN_ISOLATE_READY_CACHE_ENTRIES = 16
const TRANSLATION_STORE_CLEANUP_INTERVAL_SECONDS = 60
const TRANSLATION_REQUEUE_AFTER_SECONDS = 60
const TRANSLATION_BATCH_LEASE_SECONDS = 15 * 60
const TRANSLATION_STORE_TABLE = 'translation_messages_cache'
const TRANSLATION_COOLDOWN_TABLE = 'translation_queue_cooldowns'
const MAX_RATE_LIMIT_DELAY_SECONDS = 60 * 60
// Translation memory: one row per translated string, keyed by a hash of its English
// text, translator context and pipeline version. A catalog change only sends new or
// edited strings to Workers AI; every other string is reused from here.
const TRANSLATION_MEMORY_TABLE = 'translation_memory'
// D1 caps a query at 100 bound parameters.
const TRANSLATION_MEMORY_LOOKUP_CHUNK = 90
const CLAIMED_TRANSLATION_BATCH_INDEX_OFFSET = 1_000_000_000
const PLACEHOLDER_PATTERN = /\{[\w.]+\}|%\w+%?|\$\d+/g
// Dollar syntax is ambiguous: these catalog keys contain literal prices, whereas
// e.g. confirm-overwrite-msg uses $1/$2 replacements. Keep all other keys strict.
const LITERAL_DOLLAR_AMOUNT_KEYS = new Set([
  'credits-auto-top-up-min',
  'credits-auto-top-up-threshold-invalid',
  'expert-service-desc',
  'channel-self-assign-home-balance',
])

const SUPPORTED_LANGUAGES = new Set([
  'de',
  'en',
  'es',
  'fr',
  'hi',
  'id',
  'it',
  'ja',
  'ko',
  'pl',
  'pt',
  'pt-br',
  'ru',
  'tr',
  'vi',
  'zh',
  'zh-cn',
])

const TRANSLATION_ALLOWED_LANGUAGES = new Set([
  'de',
  'es',
  'fr',
  'hi',
  'id',
  'it',
  'ja',
  'ko',
  'pl',
  'pt',
  'ru',
  'tr',
  'vi',
  'zh',
])

const LANGUAGE_NAMES: Record<string, string> = {
  'de': 'German',
  'en': 'English',
  'es': 'Spanish',
  'fr': 'French',
  'hi': 'Hindi',
  'id': 'Indonesian',
  'it': 'Italian',
  'ja': 'Japanese',
  'ko': 'Korean',
  'pl': 'Polish',
  'pt': 'Portuguese',
  'pt-br': 'Brazilian Portuguese',
  'ru': 'Russian',
  'tr': 'Turkish',
  'vi': 'Vietnamese',
  'zh': 'Simplified Chinese',
  'zh-cn': 'Simplified Chinese',
}

interface AiBinding {
  run: (model: string, input: unknown) => Promise<unknown>
}

interface TranslationWorkerBindings {
  AI?: AiBinding
  DB_TRANSLATIONS?: D1Database
  ENV_NAME?: string
  TRANSLATION_MESSAGES_QUEUE?: Queue<Required<TranslationQueuePayload>>
  TRANSLATION_MODEL?: string
  TRANSLATION_REVIEW_MODEL?: string
  TRANSLATION_REVIEW_FALLBACK_MODEL?: string
}

interface TranslationBody {
  // Checksum of the catalog the client already holds; matching it skips the ~300 KB payload.
  checksum?: string
  targetLanguage?: string
}

interface TranslationMessagesResponsePayload {
  checksum: string
  messages: Record<string, string>
  model: string
  status: 'ready'
}

type TranslationStoreStatus = 'pending' | 'ready'

interface TranslationStoreEntry {
  checksum: string
  messages: Record<string, string>
  model: string
  nextBatchIndex: number
  status: TranslationStoreStatus
  targetLanguage: string
  updatedAt: number
}

interface TranslationQueuePayload {
  batchIndex?: number
  checksum?: string
  model?: string
  targetLanguage?: string
}

type MessageEntry = [string, string, string]
type TranslationStoreEntryInput = Omit<TranslationStoreEntry, 'updatedAt'>

interface TranslationPromptMessage {
  context?: string
  text: string
}

interface ReadyTranslationWriteInput {
  batchCount?: number
  checksum: string
  claimedBatchIndex?: number
  env: TranslationWorkerBindings
  messages: Record<string, string>
  model: string
  nextBatchIndex: number
  readyRequest: Request
  requestId: string | undefined
  targetLanguage: string
}

interface TranslatedBatchPersistenceInput {
  batchIndex: number
  checksum: string
  env: TranslationWorkerBindings
  mergedMessages: Record<string, string>
  model: string
  readyRequest: Request
  requestId: string | undefined
  targetLanguage: string
}

class PublicHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

function catalogWithoutSchema(messages: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(messages).filter((entry): entry is [string, string] => entry[0] !== '$schema' && typeof entry[1] === 'string'),
  )
}

const sourceMessageCatalog = catalogWithoutSchema(sourceMessages as Record<string, unknown>)
const sourceMessageContextCatalog = catalogWithoutSchema(sourceMessageContexts as Record<string, unknown>)
// Context uses stable folder areas + UI role (not file names), so renames inside a
// folder do not invalidate translation caches. Area/role changes still should.
const sourceCatalogChecksumPromise = sha256Hex(JSON.stringify({
  contexts: sourceMessageContextCatalog,
  messages: sourceMessageCatalog,
  pipelineVersion: TRANSLATION_PIPELINE_VERSION,
})) // NOSONAR: top-level await is disallowed by lint config.
let translationStoreInitialized = false
let lastTranslationStoreCleanupAt = 0
const readyTranslationJsonCache = new Map<string, string>()

function inIsolateReadyCacheKey(checksum: string, targetLanguage: string) {
  return `${TRANSLATION_CATALOG_VERSION}:${checksum}:${targetLanguage}`
}

function getInIsolateReadyTranslationJson(checksum: string, targetLanguage: string) {
  const key = inIsolateReadyCacheKey(checksum, targetLanguage)
  const cached = readyTranslationJsonCache.get(key)
  if (cached === undefined)
    return null

  // Refresh LRU order: Map iterates in insertion order.
  readyTranslationJsonCache.delete(key)
  readyTranslationJsonCache.set(key, cached)
  return cached
}

function setInIsolateReadyTranslationJson(checksum: string, targetLanguage: string, serializedPayload: string) {
  const key = inIsolateReadyCacheKey(checksum, targetLanguage)
  if (readyTranslationJsonCache.has(key)) {
    readyTranslationJsonCache.delete(key)
  }
  else if (readyTranslationJsonCache.size >= MAX_IN_ISOLATE_READY_CACHE_ENTRIES) {
    const oldestKey = readyTranslationJsonCache.keys().next().value
    if (oldestKey !== undefined)
      readyTranslationJsonCache.delete(oldestKey)
  }
  readyTranslationJsonCache.set(key, serializedPayload)
}

function clearInIsolateReadyTranslationCache() {
  readyTranslationJsonCache.clear()
}

function resetTranslationCleanupStateForTest() {
  lastTranslationStoreCleanupAt = 0
}

async function runInBackgroundOrAwait(ctx: ExecutionContext | undefined, work: () => Promise<unknown>) {
  if (ctx?.waitUntil) {
    ctx.waitUntil(work())
    return
  }
  await work()
}

function fail(status: number, code: string, message: string): never {
  throw new PublicHttpError(status, code, message)
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Origin': '*',
  }
}

function jsonResponse(data: unknown, status = 200, headers: HeadersInit = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders(),
      'Content-Type': 'application/json',
      ...headers,
    },
  })
}

function errorResponse(status: number, code: string, message: string) {
  return jsonResponse({ error: code, message }, status)
}

function serializeError(error: unknown): unknown {
  if (error instanceof Error) {
    return {
      message: error.message,
      name: error.name,
      stack: error.stack,
      ...(error.cause ? { cause: serializeError(error.cause) } : {}),
    }
  }
  return error
}

function cloudlog(payload: Record<string, unknown>) {
  console.log(JSON.stringify(payload))
}

function cloudlogErr(payload: Record<string, unknown>) {
  console.error(JSON.stringify(payload))
}

async function parseJsonBody<T>(request: Request): Promise<T> {
  try {
    return await request.json() as T
  }
  catch {
    return {} as T
  }
}

function requestIdFrom(request: Request) {
  return request.headers.get('x-request-id') ?? crypto.randomUUID()
}

function getTranslationModel(env: TranslationWorkerBindings) {
  return env.TRANSLATION_MODEL || DEFAULT_TRANSLATION_MODEL
}

// TRANSLATION_REVIEW_MODEL overrides the reviewer; "none" skips the review pass.
function getTranslationReviewModel(env: TranslationWorkerBindings) {
  const reviewModel = env.TRANSLATION_REVIEW_MODEL?.trim() || DEFAULT_TRANSLATION_REVIEW_MODEL
  return reviewModel === 'none' ? null : reviewModel
}

// TRANSLATION_REVIEW_FALLBACK_MODEL overrides the backup; "none" disables it.
function getTranslationReviewFallbackModel(env: TranslationWorkerBindings) {
  const model = env.TRANSLATION_REVIEW_FALLBACK_MODEL?.trim() || DEFAULT_TRANSLATION_REVIEW_FALLBACK_MODEL
  return model === 'none' ? null : model
}

// Identifies the models behind a translation, for catalog checksums and translation memory.
function translationPipelineModel(env: TranslationWorkerBindings, model: string) {
  const reviewModel = getTranslationReviewModel(env)
  return reviewModel ? `${model} reviewed by ${reviewModel}` : model
}

function modelRequestOptions(model: string) {
  if (model.startsWith('@cf/deepseek-ai/deepseek-v4'))
    return { reasoning_effort: 'none' }
  return THINKING_MODEL_PREFIXES.some(prefix => model.startsWith(prefix))
    ? { chat_template_kwargs: { enable_thinking: false } }
    : {}
}

function targetLanguageLabel(targetLanguage: string) {
  const label = LANGUAGE_NAMES[targetLanguage]
  return typeof label === 'string' ? label : targetLanguage
}

function isTranslationLanguageAllowed(targetLanguage: string) {
  return TRANSLATION_ALLOWED_LANGUAGES.has(targetLanguage)
}

async function sha256Hex(value: string) {
  const data = new TextEncoder().encode(value)
  const hash = await crypto.subtle.digest('SHA-256', data)
  let encoded = ''
  for (const byte of new Uint8Array(hash))
    encoded += byte.toString(16).padStart(2, '0')
  return encoded
}

function recordOf(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return null
  return value as Record<string, unknown>
}

function extractContentText(content: unknown): string {
  if (typeof content === 'string')
    return content

  const parts: string[] = []
  if (Array.isArray(content)) {
    for (const item of content) {
      if (typeof item === 'string') {
        parts.push(item)
      }
      else {
        const itemRecord = recordOf(item)
        if (typeof itemRecord?.text === 'string') {
          parts.push(itemRecord.text)
        }
      }
    }
  }
  return parts.join('')
}

function extractAiFieldText(value: unknown): string {
  if (typeof value === 'string')
    return value

  if (Array.isArray(value))
    return extractContentText(value)

  const valueRecord = recordOf(value)
  return valueRecord ? extractAiText(valueRecord) : ''
}

function extractAiChoiceText(choice: unknown): string {
  const choiceRecord = recordOf(choice)
  if (typeof choiceRecord?.text === 'string')
    return choiceRecord.text

  const message = recordOf(choiceRecord?.message)
  return extractContentText(message?.content)
}

function extractAiText(result: unknown): string {
  if (typeof result === 'string')
    return result

  const resultRecord = recordOf(result)
  if (!resultRecord)
    return ''

  for (const key of ['response', 'text', 'result', 'output']) {
    const text = extractAiFieldText(resultRecord[key])
    if (text)
      return text
  }

  const choices = resultRecord.choices
  if (!Array.isArray(choices))
    return ''

  for (const choice of choices) {
    const text = extractAiChoiceText(choice)
    if (text)
      return text
  }

  return ''
}

function unwrapTranslatedMessage(translated: unknown): string | null {
  if (typeof translated === 'string') {
    if (!translated.trim())
      return null

    const trimmedForParse = translated.trim()
    if (!trimmedForParse.startsWith('{'))
      return translated

    const parsed = parseJsonCandidate(trimmedForParse)
    if (parsed === undefined)
      return translated

    const record = recordOf(parsed)
    if (!record)
      return translated
    if (typeof record.text !== 'string' || !record.text.trim())
      return null

    return record.text
  }

  const record = recordOf(translated)
  if (typeof record?.text !== 'string')
    return null
  if (!record.text.trim())
    return null
  return record.text
}

function translatedTextFromEntry(entry: unknown): string | null {
  return unwrapTranslatedMessage(entry)
}

function stringMapFromRecord(record: Record<string, unknown> | null): Record<string, string> | null {
  if (!record)
    return null

  const output: Record<string, string> = {}
  for (const [key, entry] of Object.entries(record)) {
    const value = translatedTextFromEntry(entry)
    if (value === null)
      return null
    output[key] = value
  }
  return output
}

function jsonCandidates(value: string) {
  const trimmed = value.trim()
  if (!trimmed)
    return []

  const candidates = [trimmed]
  const firstBrace = trimmed.indexOf('{')
  const lastBrace = trimmed.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace)
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1))

  return [...new Set(candidates)]
}

function parseJsonCandidate(value: string) {
  try {
    return JSON.parse(value) as unknown
  }
  catch {
    return undefined
  }
}

function parseTranslationObject(value: unknown): Record<string, string> | null {
  const record = recordOf(value)
  const wrappedRecord = stringMapFromRecord(recordOf(record?.translations))
  if (wrappedRecord)
    return wrappedRecord

  const flatRecord = stringMapFromRecord(record)
  if (flatRecord)
    return flatRecord

  if (typeof value !== 'string')
    return null

  for (const candidate of jsonCandidates(value)) {
    const parsed = parseJsonCandidate(candidate)
    const parsedRecord = parsed === undefined ? null : parseTranslationObject(parsed)
    if (parsedRecord)
      return parsedRecord
  }
  return null
}

// Some models emit typographic hyphens and spaces (U+2011, U+202F) that break search and copy-paste.
function normalizeTranslatedText(text: string) {
  return text.replace(/\u2011/g, '-').replace(/\u202F/g, '\u00A0')
}

// The model's translation, or null when it is missing, empty or drops a placeholder.
function acceptedTranslation(source: string, translated: unknown, key = '') {
  const unwrapped = unwrapTranslatedMessage(translated)
  const candidate = unwrapped ? normalizeTranslatedText(unwrapped) : null
  if (!candidate)
    return null

  const placeholders = (source.match(PLACEHOLDER_PATTERN) ?? [])
    .filter(token => !token.startsWith('$') || !LITERAL_DOLLAR_AMOUNT_KEYS.has(key))
  const missingPlaceholder = placeholders.some(token => !candidate.includes(token))
  return missingPlaceholder ? null : candidate
}

function keepTranslation(source: string, translated: unknown) {
  return acceptedTranslation(source, translated) ?? source
}

function shouldFlushBatch(current: MessageEntry[], currentCharacters: number, nextCharacters: number) {
  return current.length > 0 && (current.length >= MAX_BATCH_ITEMS || currentCharacters + nextCharacters > MAX_BATCH_CHARACTERS)
}

function messageContextFor(key: string, contexts: Record<string, string> = sourceMessageContextCatalog) {
  const context = contexts[key]
  return typeof context === 'string' ? context.trim() : ''
}

function buildBatches(messages: Record<string, string>, contexts: Record<string, string> = sourceMessageContextCatalog) {
  const batches: MessageEntry[][] = []
  let current: MessageEntry[] = []
  let currentCharacters = 0

  const flush = () => {
    if (!current.length)
      return
    batches.push(current)
    current = []
    currentCharacters = 0
  }

  for (const [key, message] of Object.entries(messages)) {
    const context = messageContextFor(key, contexts)
    const entry: MessageEntry = [key, message, context]
    const entryCharacters = key.length + message.length + context.length
    if (shouldFlushBatch(current, currentCharacters, entryCharacters))
      flush()
    current.push(entry)
    currentCharacters += entryCharacters
  }

  flush()
  return batches
}

const translationResponseSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    translations: {
      type: 'object',
      additionalProperties: {
        type: 'string',
      },
    },
  },
  required: ['translations'],
}

function translationPrompt(targetLanguage: string) {
  const language = targetLanguageLabel(targetLanguage)
  return [
    `You are a senior native ${language} software localizer translating the Capgo web console (a developer-tools SaaS) from English to ${language}.`,
    'The result must read as if a native developer wrote it in the target language: translate meaning, not words, with correct grammar and agreement.',
    'Each input value is an object with text (translate this) and optional context (where/how the text is used in the Capgo console UI).',
    'Use context to disambiguate meaning, tone, and part of speech (button label vs title vs status vs empty state).',
    'Translate only the text field. Do not translate or copy context into the output. Keep short UI labels short.',
    'Keep code, URLs, commands, and placeholders unchanged. Keep numeric values unchanged, but format numbers, decimals and currencies the way the target language writes them. Every placeholder like {count}, %name%, or $1 must be copied exactly.',
    translationStyleGuide(targetLanguage),
    'Return JSON only, with a translations object keyed by the exact input keys.',
    'Each translations value must be a plain string of the translated text only, never a JSON object or {text, context} wrapper.',
  ].join('\n')
}

function reviewPrompt(targetLanguage: string) {
  const language = targetLanguageLabel(targetLanguage)
  return [
    `You are a senior native ${language} reviewer for the Capgo web console (a developer-tools SaaS).`,
    `Each input value has the English text, optional UI context, and a draft ${language} translation.`,
    'Fix mistranslations, wrong terminology, literal or unnatural phrasing, grammar and agreement errors, wrong register, English Title Case, untranslated English, translated product names, and broken placeholders.',
    'Keep the draft when it is already correct and natural. Keep short UI labels short. Every placeholder like {count}, %name%, or $1 must be copied exactly.',
    translationStyleGuide(targetLanguage),
    'Return JSON only, with a translations object keyed by the exact input keys, each value a plain string with the final translation.',
  ].join('\n')
}

function translationBatchPayload(batch: MessageEntry[]) {
  const messages: Record<string, TranslationPromptMessage> = {}
  for (const [key, text, context] of batch) {
    messages[key] = context
      ? { text, context }
      : { text }
  }
  return { messages }
}

function translationRequestBody(systemPrompt: string, payload: unknown, options: Record<string, unknown> = {}) {
  return {
    temperature: 0,
    max_tokens: 8192,
    ...options,
    response_format: {
      type: 'json_schema',
      json_schema: translationResponseSchema,
    },
    messages: [
      {
        role: 'system',
        content: systemPrompt,
      },
      {
        role: 'user',
        content: JSON.stringify(payload),
      },
    ],
  }
}

function translationRequest(model: string, targetLanguage: string, batch: MessageEntry[]) {
  return translationRequestBody(translationPrompt(targetLanguage), translationBatchPayload(batch), modelRequestOptions(model))
}

function reviewBatchPayload(batch: MessageEntry[], drafts: Record<string, string>) {
  const messages: Record<string, TranslationPromptMessage & { draft: string }> = {}
  for (const [key, text, context] of batch) {
    messages[key] = context
      ? { text, context, draft: drafts[key] ?? text }
      : { text, draft: drafts[key] ?? text }
  }
  return { messages }
}

function reviewRequest(model: string, targetLanguage: string, batch: MessageEntry[], drafts: Record<string, string>) {
  return translationRequestBody(reviewPrompt(targetLanguage), reviewBatchPayload(batch, drafts), modelRequestOptions(model))
}

// Accepted translations by key; null marks a missing or invalid entry.
type AcceptedTranslations = Record<string, string | null>

// Only valid AI answers count as completed messages. Missing answers remain absent
// so the next queue step can retry them; remembered holds reusable reviewed strings.
interface TranslatedBatch {
  messages: Record<string, string>
  remembered: Record<string, string>
}

function translatedBatch(batch: MessageEntry[], translations: Record<string, string>): AcceptedTranslations {
  if (!batch.some(([key]) => typeof translations[key] === 'string'))
    throw new Error('Workers AI returned no translated messages')

  return Object.fromEntries(batch.map(([key, source]) => [
    key,
    acceptedTranslation(source, translations[key], key),
  ] as const))
}

function acceptedOnly(translations: AcceptedTranslations) {
  return Object.fromEntries(Object.entries(translations).filter((entry): entry is [string, string] => entry[1] !== null))
}

class TranslationCooldownError extends Error {
  constructor(readonly delaySeconds: number, cause?: unknown) {
    super('Translation is waiting for its rate-limit cooldown', { cause })
  }
}

class TranslationLeaseBusyError extends Error {
  constructor(readonly delaySeconds: number) {
    super('Translation batch lease has not expired')
  }
}

function isAiRateLimitError(error: unknown) {
  const record = recordOf(error)
  return record?.status === 429 || record?.statusCode === 429 || record?.code === 3021
    || /\b(?:429|3021)\b|rate[ -]?limit|too many requests/i.test(error instanceof Error ? error.message : String(error))
}

function translationRetryDelay(error: unknown, attempts: number) {
  if (error instanceof TranslationCooldownError || error instanceof TranslationLeaseBusyError)
    return error.delaySeconds
  if (!isAiRateLimitError(error))
    return 30
  return Math.min(MAX_RATE_LIMIT_DELAY_SECONDS, 120 * 2 ** Math.min(5, Math.max(0, attempts - 1)) + Math.floor(Math.random() * 30))
}

function normalizeTranslationError(error: unknown) {
  return error instanceof Error ? error : new Error(String(error))
}

async function runTranslationRequest(ai: AiBinding, model: string, request: unknown, batch: MessageEntry[], logContext: Record<string, unknown>, maxAttempts = TRANSLATION_ATTEMPTS) {
  let lastError: Error | null = null

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const result = await ai.run(model, request)
      const translations = parseTranslationObject(extractAiText(result) || result)
      if (!translations)
        throw new Error('Workers AI returned invalid JSON')
      return translatedBatch(batch, translations)
    }
    catch (error) {
      if (isAiRateLimitError(error))
        throw error
      lastError = normalizeTranslationError(error)
      cloudlog({
        ...logContext,
        model,
        attempt,
        batchSize: batch.length,
        error: lastError.message,
      })
    }
  }

  throw lastError ?? new Error('Message translation failed')
}

// Keep the second pass even when the primary reviewer has exhausted its quota.
// Fallback output is served but not stored as primary-reviewed translation memory.
async function reviewTranslatedBatch(ai: AiBinding, reviewModel: string, targetLanguage: string, batch: MessageEntry[], drafts: Record<string, string>, fallbackModel: string | null) {
  const review = (model: string, maxAttempts = TRANSLATION_ATTEMPTS) => runTranslationRequest(ai, model, reviewRequest(model, targetLanguage, batch, drafts), batch, {
    message: 'Message translation review failed',
    targetLanguage,
  }, maxAttempts)
  try {
    return { translations: await review(reviewModel), remember: true }
  }
  catch (error) {
    if (!isAiRateLimitError(error))
      return null
    if (!fallbackModel || fallbackModel === reviewModel)
      throw error
    cloudlog({ message: 'Using fallback translation reviewer after rate limit', targetLanguage, reviewModel, fallbackModel })
    try {
      const translations = await review(fallbackModel, 1)
      if (!Object.values(translations).some(value => value !== null))
        throw new Error('Fallback reviewer returned no valid translations')
      return { translations, remember: false }
    }
    catch {
      // A failed fallback must not downgrade a rate-limited review to an
      // unreviewed ready catalog. Retain the primary cooldown and queue budget.
      throw error
    }
  }
}

// A reviewed string equal to the English source is a valid correction (product names
// such as Observe stay in English). A missing or invalid review entry keeps the draft.
// Drafts from a failed review are served but not remembered, so a later catalog change
// gets them reviewed.
async function translateBatch(ai: AiBinding, model: string, targetLanguage: string, batch: MessageEntry[], reviewModel: string | null = null, fallbackModel: string | null = null): Promise<TranslatedBatch> {
  const drafts = await runTranslationRequest(ai, model, translationRequest(model, targetLanguage, batch), batch, {
    message: 'Message translation batch failed',
    targetLanguage,
  })
  const draftMessages = acceptedOnly(drafts)
  const reviewed = reviewModel
    ? await reviewTranslatedBatch(ai, reviewModel, targetLanguage, batch, draftMessages, fallbackModel)
    : null
  const reviewedMessages = reviewed ? acceptedOnly(reviewed.translations) : {}
  // A rate-limit fallback must actually review an entry before it can complete it.
  const messages = reviewed && !reviewed.remember
    ? reviewedMessages
    : { ...draftMessages, ...reviewedMessages }
  // Never enqueue an endless chain of new jobs for the same invalid response.
  if (!Object.keys(messages).length)
    throw new Error('Workers AI returned no valid translations')

  const remembered = reviewed?.remember ? reviewedMessages : {}
  return {
    messages,
    remembered: reviewModel ? remembered : draftMessages,
  }
}

function messageCatalogOf(value: unknown): Record<string, string> {
  if (typeof value === 'string') {
    try {
      return messageCatalogOf(JSON.parse(value))
    }
    catch {
      return {}
    }
  }

  const record = recordOf(value)
  if (!record)
    return {}

  const output: Record<string, string> = {}
  for (const [key, entry] of Object.entries(record)) {
    const unwrapped = unwrapTranslatedMessage(entry)
    if (unwrapped !== null)
      output[key] = unwrapped
  }
  return output
}

function escapeVueI18nAtSigns(message: string) {
  if (!message.includes('@'))
    return message

  const escapedAtSign = '{\'@\'}'
  let output = ''

  for (let index = 0; index < message.length;) {
    if (message.startsWith(escapedAtSign, index)) {
      output += escapedAtSign
      index += escapedAtSign.length
    }
    else if (message[index] === '@') {
      output += escapedAtSign
      index += 1
    }
    else {
      output += message[index]
      index += 1
    }
  }

  return output
}

function vueI18nMessageCatalog(messages: Record<string, unknown>) {
  const output: Record<string, string> = {}
  for (const [key, message] of Object.entries(messages)) {
    const unwrapped = unwrapTranslatedMessage(message)
    if (unwrapped !== null)
      output[key] = escapeVueI18nAtSigns(unwrapped)
  }
  return output
}

function getTranslationStore(env: TranslationWorkerBindings) {
  if (!env.DB_TRANSLATIONS)
    fail(503, 'translation_unavailable', 'Cloudflare D1 translation store is not configured')

  return env.DB_TRANSLATIONS
}

function getTranslationQueue(env: TranslationWorkerBindings) {
  if (!env.TRANSLATION_MESSAGES_QUEUE)
    fail(503, 'translation_unavailable', 'Cloudflare translation queue is not configured')

  return env.TRANSLATION_MESSAGES_QUEUE
}

async function ensureTranslationStore(db: D1Database) {
  if (translationStoreInitialized)
    return

  await db.prepare(
    `CREATE TABLE IF NOT EXISTS ${TRANSLATION_STORE_TABLE} (
       target_language TEXT NOT NULL,
       checksum TEXT NOT NULL,
       model TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'ready')),
       messages TEXT NOT NULL DEFAULT '{}',
       next_batch_index INTEGER NOT NULL DEFAULT 0 CHECK(next_batch_index >= 0),
       expires_at INTEGER NOT NULL,
       created_at INTEGER NOT NULL DEFAULT (unixepoch()),
       updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
       PRIMARY KEY (target_language, checksum)
     )`,
  ).run()
  await db.prepare(
    `CREATE INDEX IF NOT EXISTS idx_${TRANSLATION_STORE_TABLE}_expires_at
     ON ${TRANSLATION_STORE_TABLE} (expires_at)`,
  ).run()
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS ${TRANSLATION_MEMORY_TABLE} (
       target_language TEXT NOT NULL,
       source_hash TEXT NOT NULL,
       translated TEXT NOT NULL,
       model TEXT NOT NULL,
       updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
       PRIMARY KEY (target_language, source_hash)
     )`,
  ).run()
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS ${TRANSLATION_COOLDOWN_TABLE} (
       target_language TEXT NOT NULL,
       checksum TEXT NOT NULL,
       retry_after INTEGER NOT NULL,
       PRIMARY KEY (target_language, checksum)
     )`,
  ).run()
  translationStoreInitialized = true
}

function parseTranslationStoreEntry(row: unknown): TranslationStoreEntry | null {
  const record = recordOf(row)
  if (!record)
    return null

  const status = record.status
  const checksum = record.checksum
  const model = record.model
  const targetLanguage = record.target_language
  const nextBatchIndex = Number(record.next_batch_index)
  const updatedAt = Number(record.updated_at)
  if ((status !== 'pending' && status !== 'ready') || typeof checksum !== 'string' || typeof model !== 'string' || typeof targetLanguage !== 'string' || !Number.isInteger(nextBatchIndex) || !Number.isFinite(updatedAt))
    return null

  return {
    checksum,
    messages: messageCatalogOf(record.messages),
    model,
    nextBatchIndex,
    status,
    targetLanguage,
    updatedAt,
  }
}

function readyPayloadFromStore(entry: TranslationStoreEntry): TranslationMessagesResponsePayload {
  return {
    checksum: entry.checksum,
    messages: vueI18nMessageCatalog(entry.messages),
    model: entry.model,
    status: 'ready',
  }
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000)
}

function translationStoreEntry(input: TranslationStoreEntryInput): TranslationStoreEntry {
  return {
    ...input,
    updatedAt: nowSeconds(),
  }
}

function translationQueuePayload(checksum: string, targetLanguage: string, model: string, batchIndex: number): Required<TranslationQueuePayload> {
  return {
    batchIndex,
    checksum,
    model,
    targetLanguage,
  }
}

function isPendingTranslationStale(entry: TranslationStoreEntry) {
  return entry.status === 'pending' && nowSeconds() - entry.updatedAt >= TRANSLATION_REQUEUE_AFTER_SECONDS
}

function isReadyTranslationFresh(entry: TranslationStoreEntry) {
  return entry.status === 'ready' && nowSeconds() - entry.updatedAt < CACHE_TTL_SECONDS
}

function isTranslationBatchLeaseExpired(entry: TranslationStoreEntry) {
  return entry.status === 'pending' && nowSeconds() - entry.updatedAt >= TRANSLATION_BATCH_LEASE_SECONDS
}

function claimedTranslationBatchIndex(nextBatchIndex: number) {
  return nextBatchIndex >= CLAIMED_TRANSLATION_BATCH_INDEX_OFFSET ? nextBatchIndex - CLAIMED_TRANSLATION_BATCH_INDEX_OFFSET : null
}

function translationBatchIndexFromStore(nextBatchIndex: number) {
  return claimedTranslationBatchIndex(nextBatchIndex) ?? nextBatchIndex
}

function translationBatchClaimMarker(batchIndex: number) {
  return CLAIMED_TRANSLATION_BATCH_INDEX_OFFSET + batchIndex
}

async function deleteExpiredTranslationStoreEntries(db: D1Database, requestId?: string) {
  const now = nowSeconds()
  if (now - lastTranslationStoreCleanupAt < TRANSLATION_STORE_CLEANUP_INTERVAL_SECONDS)
    return

  const previousCleanupAt = lastTranslationStoreCleanupAt
  lastTranslationStoreCleanupAt = now
  try {
    await db.prepare(`DELETE FROM ${TRANSLATION_STORE_TABLE} WHERE expires_at <= unixepoch()`).run()
    await db.prepare(`DELETE FROM ${TRANSLATION_COOLDOWN_TABLE} WHERE retry_after <= unixepoch()`).run()
  }
  catch (error) {
    lastTranslationStoreCleanupAt = previousCleanupAt
    cloudlogErr({
      requestId,
      message: 'Unable to clean up expired translation store entries',
      error: serializeError(error),
    })
  }
}

async function runExpiredTranslationStoreCleanup(db: D1Database, ctx?: ExecutionContext, requestId?: string) {
  const now = nowSeconds()
  if (now - lastTranslationStoreCleanupAt < TRANSLATION_STORE_CLEANUP_INTERVAL_SECONDS)
    return

  await runInBackgroundOrAwait(ctx, () => deleteExpiredTranslationStoreEntries(db, requestId))
}

// Persist the delay separately from the batch lease: browsers and duplicate queue
// deliveries must not turn a scheduled retry into an immediate inference request.
async function translationCooldownSeconds(env: TranslationWorkerBindings, checksum: string, targetLanguage: string) {
  const db = getTranslationStore(env)
  await ensureTranslationStore(db)
  const row = await db.prepare(
    `SELECT retry_after - unixepoch() AS delay_seconds FROM ${TRANSLATION_COOLDOWN_TABLE}
     WHERE target_language = ? AND checksum = ? AND retry_after > unixepoch()`,
  ).bind(targetLanguage, checksum).first<{ delay_seconds: number }>()
  return row?.delay_seconds ?? 0
}

async function saveTranslationCooldown(env: TranslationWorkerBindings, body: TranslationQueuePayload, delaySeconds: number) {
  const db = getTranslationStore(env)
  await ensureTranslationStore(db)
  await db.prepare(
    `INSERT INTO ${TRANSLATION_COOLDOWN_TABLE} (target_language, checksum, retry_after)
     VALUES (?, ?, unixepoch() + ?)
     ON CONFLICT (target_language, checksum) DO UPDATE
     SET retry_after = MAX(retry_after, excluded.retry_after)`,
  ).bind(body.targetLanguage, body.checksum, delaySeconds).run()
}

async function readTranslationStoreEntry(env: TranslationWorkerBindings, checksum: string, targetLanguage: string, ctx?: ExecutionContext, requestId?: string) {
  const db = getTranslationStore(env)
  await ensureTranslationStore(db)
  await runExpiredTranslationStoreCleanup(db, ctx, requestId)
  const row = await db.prepare(
    `SELECT checksum, messages, model, next_batch_index, status, target_language, updated_at
     FROM ${TRANSLATION_STORE_TABLE}
     WHERE target_language = ?
       AND checksum = ?
       AND expires_at > unixepoch()
     LIMIT 1`,
  ).bind(targetLanguage, checksum).first()

  return parseTranslationStoreEntry(row)
}

async function readLatestReadyTranslationStoreEntry(env: TranslationWorkerBindings, targetLanguage: string, ctx?: ExecutionContext, requestId?: string) {
  const db = getTranslationStore(env)
  await ensureTranslationStore(db)
  await runExpiredTranslationStoreCleanup(db, ctx, requestId)
  const row = await db.prepare(
    `SELECT checksum, messages, model, next_batch_index, status, target_language, updated_at
     FROM ${TRANSLATION_STORE_TABLE}
     WHERE target_language = ?
       AND status = 'ready'
       AND expires_at > unixepoch()
     ORDER BY updated_at DESC
     LIMIT 1`,
  ).bind(targetLanguage).first()

  return parseTranslationStoreEntry(row)
}

function translationStoreTtlSeconds(entry: Pick<TranslationStoreEntry, 'status'>) {
  return entry.status === 'pending' ? PENDING_TRANSLATION_STORE_TTL_SECONDS : READY_TRANSLATION_STORE_TTL_SECONDS
}

async function upsertTranslationStoreEntry(db: D1Database, entry: TranslationStoreEntry, ttlSeconds = translationStoreTtlSeconds(entry)) {
  await db.prepare(
    `INSERT INTO ${TRANSLATION_STORE_TABLE} (
       target_language,
       checksum,
       model,
       status,
       messages,
       next_batch_index,
       expires_at,
       updated_at
     )
     VALUES (?, ?, ?, ?, ?, ?, unixepoch() + ?, unixepoch())
     ON CONFLICT (target_language, checksum) DO UPDATE
     SET model = excluded.model,
         status = excluded.status,
         messages = excluded.messages,
         next_batch_index = excluded.next_batch_index,
         expires_at = excluded.expires_at,
         updated_at = unixepoch()`,
  ).bind(entry.targetLanguage, entry.checksum, entry.model, entry.status, JSON.stringify(entry.messages), entry.nextBatchIndex, ttlSeconds).run()
}

async function writeTranslationStoreEntry(env: TranslationWorkerBindings, entry: TranslationStoreEntry) {
  const db = getTranslationStore(env)
  await ensureTranslationStore(db)
  await deleteExpiredTranslationStoreEntries(db)
  await upsertTranslationStoreEntry(db, entry)
}

async function writeClaimedTranslationStoreEntry(env: TranslationWorkerBindings, entry: TranslationStoreEntry, batchIndex: number) {
  const db = getTranslationStore(env)
  await ensureTranslationStore(db)
  await deleteExpiredTranslationStoreEntries(db)
  const result = await db.prepare(
    `UPDATE ${TRANSLATION_STORE_TABLE}
     SET model = ?,
         status = ?,
         messages = ?,
         next_batch_index = ?,
         expires_at = unixepoch() + ?,
         updated_at = unixepoch()
     WHERE target_language = ?
       AND checksum = ?
       AND status = 'pending'
       AND next_batch_index = ?
       AND expires_at > unixepoch()`,
  ).bind(entry.model, entry.status, JSON.stringify(entry.messages), entry.nextBatchIndex, translationStoreTtlSeconds(entry), entry.targetLanguage, entry.checksum, translationBatchClaimMarker(batchIndex)).run()

  return result.meta.changes > 0
}

async function insertPendingTranslationStoreEntry(env: TranslationWorkerBindings, entry: TranslationStoreEntry) {
  const db = getTranslationStore(env)
  await ensureTranslationStore(db)
  await deleteExpiredTranslationStoreEntries(db)
  const result = await db.prepare(
    `INSERT INTO ${TRANSLATION_STORE_TABLE} (
       target_language,
       checksum,
       model,
       status,
       messages,
       next_batch_index,
       expires_at,
       updated_at
     )
     VALUES (?, ?, ?, ?, ?, ?, unixepoch() + ?, unixepoch())
     ON CONFLICT (target_language, checksum) DO UPDATE
     SET model = excluded.model,
         status = excluded.status,
         messages = excluded.messages,
         next_batch_index = excluded.next_batch_index,
         expires_at = excluded.expires_at,
         updated_at = unixepoch()
     WHERE ${TRANSLATION_STORE_TABLE}.expires_at <= unixepoch()`,
  ).bind(entry.targetLanguage, entry.checksum, entry.model, entry.status, JSON.stringify(entry.messages), entry.nextBatchIndex, PENDING_TRANSLATION_STORE_TTL_SECONDS).run()

  return result.meta.changes > 0
}

async function touchTranslationStoreEntry(env: TranslationWorkerBindings, entry: TranslationStoreEntry) {
  const db = getTranslationStore(env)
  await ensureTranslationStore(db)
  await db.prepare(
    `UPDATE ${TRANSLATION_STORE_TABLE}
     SET expires_at = unixepoch() + ?,
         updated_at = unixepoch()
     WHERE target_language = ?
       AND checksum = ?`,
  ).bind(translationStoreTtlSeconds(entry), entry.targetLanguage, entry.checksum).run()
}

async function touchTranslationStoreEntrySafe(env: TranslationWorkerBindings, entry: TranslationStoreEntry, requestId?: string) {
  try {
    await touchTranslationStoreEntry(env, entry)
  }
  catch (error) {
    cloudlogErr({
      requestId,
      message: 'Unable to touch translation store entry',
      error: serializeError(error),
      targetLanguage: entry.targetLanguage,
    })
  }
}

async function claimTranslationBatch(env: TranslationWorkerBindings, checksum: string, targetLanguage: string, batchIndex: number) {
  const db = getTranslationStore(env)
  await ensureTranslationStore(db)
  const result = await db.prepare(
    `UPDATE ${TRANSLATION_STORE_TABLE}
     SET next_batch_index = ?,
         expires_at = unixepoch() + ?,
         updated_at = unixepoch()
     WHERE target_language = ?
       AND checksum = ?
       AND status = 'pending'
       AND next_batch_index = ?
       AND expires_at > unixepoch()
       AND NOT EXISTS (
         SELECT 1 FROM ${TRANSLATION_COOLDOWN_TABLE}
         WHERE target_language = ? AND checksum = ? AND retry_after > unixepoch()
       )`,
  ).bind(translationBatchClaimMarker(batchIndex), PENDING_TRANSLATION_STORE_TTL_SECONDS, targetLanguage, checksum, batchIndex, targetLanguage, checksum).run()

  return result.meta.changes > 0
}

async function releaseTranslationBatchClaim(env: TranslationWorkerBindings, checksum: string, targetLanguage: string, batchIndex: number, expectedUpdatedAt: number | null = null) {
  const db = getTranslationStore(env)
  await ensureTranslationStore(db)
  const result = await db.prepare(
    `UPDATE ${TRANSLATION_STORE_TABLE}
     SET next_batch_index = ?,
         expires_at = unixepoch() + ?,
         updated_at = unixepoch()
     WHERE target_language = ?
       AND checksum = ?
       AND status = 'pending'
       AND next_batch_index = ?
       AND (? IS NULL OR updated_at = ?)`,
  ).bind(batchIndex, PENDING_TRANSLATION_STORE_TTL_SECONDS, targetLanguage, checksum, translationBatchClaimMarker(batchIndex), expectedUpdatedAt, expectedUpdatedAt).run()

  return result.meta.changes > 0
}

async function deleteTranslationStoreEntry(env: TranslationWorkerBindings, entry: TranslationStoreEntry) {
  const db = getTranslationStore(env)
  await ensureTranslationStore(db)
  await db.prepare(
    `DELETE FROM ${TRANSLATION_STORE_TABLE}
     WHERE target_language = ?
       AND checksum = ?`,
  ).bind(entry.targetLanguage, entry.checksum).run()
}

function translationMemoryHash(text: string, context: string) {
  return sha256Hex(JSON.stringify([TRANSLATION_PIPELINE_VERSION, text, context]))
}

function untranslatedMessages(messages: Record<string, string>) {
  return Object.fromEntries(Object.entries(sourceMessageCatalog).filter(([key]) => typeof messages[key] !== 'string'))
}

async function readTranslationMemory(env: TranslationWorkerBindings, targetLanguage: string, pipelineModel: string, messages: Record<string, string>) {
  const entries = await Promise.all(Object.entries(messages).map(async ([key, text]) => [key, await translationMemoryHash(text, messageContextFor(key))] as const))
  if (!entries.length)
    return {}

  const db = getTranslationStore(env)
  await ensureTranslationStore(db)
  const hashes = [...new Set(entries.map(([, hash]) => hash))]
  const statements = []
  for (let index = 0; index < hashes.length; index += TRANSLATION_MEMORY_LOOKUP_CHUNK) {
    const chunk = hashes.slice(index, index + TRANSLATION_MEMORY_LOOKUP_CHUNK)
    statements.push(db.prepare(
      `SELECT source_hash, translated FROM ${TRANSLATION_MEMORY_TABLE}
       WHERE target_language = ?
         AND model = ?
         AND source_hash IN (${chunk.map(() => '?').join(', ')})`,
    ).bind(targetLanguage, pipelineModel, ...chunk))
  }

  const translatedByHash = new Map<string, string>()
  for (const result of await db.batch(statements)) {
    for (const row of result.results ?? []) {
      const record = recordOf(row)
      if (typeof record?.source_hash === 'string' && typeof record.translated === 'string')
        translatedByHash.set(record.source_hash, record.translated)
    }
  }

  const reused: Record<string, string> = {}
  for (const [key, hash] of entries) {
    const translated = translatedByHash.get(hash)
    if (translated !== undefined)
      reused[key] = translated
  }
  return reused
}

// Only accepted, reviewed strings reach this point (see translateBatch): fallbacks to
// English and unreviewed drafts get another chance on the next catalog change.
async function writeTranslationMemory(env: TranslationWorkerBindings, targetLanguage: string, model: string, translated: Record<string, string>) {
  const remembered = Object.entries(translated).filter(([key]) => sourceMessageCatalog[key] !== undefined)
  if (!remembered.length)
    return

  const db = getTranslationStore(env)
  await ensureTranslationStore(db)
  const rows = await Promise.all(remembered.map(async ([key, text]) => [await translationMemoryHash(sourceMessageCatalog[key], messageContextFor(key)), text] as const))
  await db.batch(rows.map(([hash, text]) => db.prepare(
    `INSERT INTO ${TRANSLATION_MEMORY_TABLE} (target_language, source_hash, translated, model, updated_at)
     VALUES (?, ?, ?, ?, unixepoch())
     ON CONFLICT (target_language, source_hash) DO UPDATE
     SET translated = excluded.translated,
         model = excluded.model,
         updated_at = excluded.updated_at`,
  ).bind(targetLanguage, hash, text, model)))
}

async function reuseTranslationMemory(env: TranslationWorkerBindings, targetLanguage: string, model: string, messages: Record<string, string>, requestId?: string) {
  try {
    const reused = await readTranslationMemory(env, targetLanguage, translationPipelineModel(env, model), untranslatedMessages(messages))
    cloudlog({
      requestId,
      message: 'Reused translation memory',
      targetLanguage,
      reusedCount: Object.keys(reused).length,
    })
    return { ...messages, ...reused }
  }
  catch (error) {
    cloudlogErr({
      requestId,
      message: 'Unable to read translation memory',
      error: serializeError(error),
      targetLanguage,
    })
    return messages
  }
}

async function rememberTranslatedBatch(env: TranslationWorkerBindings, targetLanguage: string, model: string, translated: Record<string, string>, requestId?: string) {
  try {
    await writeTranslationMemory(env, targetLanguage, translationPipelineModel(env, model), translated)
  }
  catch (error) {
    cloudlogErr({
      requestId,
      message: 'Unable to write translation memory',
      error: serializeError(error),
      targetLanguage,
    })
  }
}

function workerCache() {
  return (caches as CacheStorage & { default: Cache }).default
}

function buildTranslationCacheRequest(checksum: string, targetLanguage: string) {
  const url = new URL(TRANSLATION_CACHE_PATH, TRANSLATION_CACHE_ORIGIN)
  url.searchParams.set('checksum', checksum)
  url.searchParams.set('lang', targetLanguage)
  return new Request(url.toString())
}

function readyResponseHeaders() {
  return {
    ...corsHeaders(),
    'Cache-Control': `public, max-age=0, s-maxage=${CACHE_TTL_SECONDS}`,
    'Content-Type': 'application/json',
  }
}

function readyJsonStringResponse(serializedPayload: string) {
  return new Response(serializedPayload, {
    status: 200,
    headers: readyResponseHeaders(),
  })
}

function serializeReadyPayload(entry: TranslationStoreEntry) {
  return JSON.stringify(readyPayloadFromStore(entry))
}

async function parseLegacyCachedReadyPayload(cached: Response) {
  try {
    const payload = await cached.json() as TranslationMessagesResponsePayload
    return { ...payload, messages: vueI18nMessageCatalog(payload.messages) }
  }
  catch {
    return null
  }
}

async function warmInIsolateCacheFromResponse(response: Response, checksum: string, targetLanguage: string) {
  try {
    const serialized = await response.text()
    if (serialized)
      setInIsolateReadyTranslationJson(checksum, targetLanguage, serialized)
  }
  catch {
    // Ignore background isolate warm failures; the pass-through response still succeeds.
  }
}

async function matchReadyTranslationResponse(
  requestId: string | undefined,
  readyRequest: Request,
  checksum: string,
  targetLanguage: string,
  ctx?: ExecutionContext,
) {
  const cached = await workerCache().match(readyRequest)
  if (!cached)
    return null

  if (
    cached.status === 200
    && cached.headers.get(TRANSLATION_ESCAPED_HEADER) === TRANSLATION_ESCAPED_HEADER_VALUE
    && cached.body !== null
  ) {
    // Stream already-escaped, already-serialized Cache API responses directly without
    // re-parsing, re-escaping, or re-stringifying. Warm the in-isolate cache from a clone.
    const cloneForIsolate = cached.clone()
    await runInBackgroundOrAwait(ctx, () => warmInIsolateCacheFromResponse(cloneForIsolate, checksum, targetLanguage))
    return new Response(cached.body, {
      status: 200,
      headers: readyResponseHeaders(),
    })
  }

  // Legacy Cache API entry written without X-Capgo-Translation-Escaped: unwrap and escape.
  const payload = await parseLegacyCachedReadyPayload(cached)
  if (!payload)
    return null

  const serialized = JSON.stringify(payload)
  if (payload.checksum === checksum) {
    setInIsolateReadyTranslationJson(checksum, targetLanguage, serialized)
    await runInBackgroundOrAwait(ctx, () => cacheReadyTranslationSerializedPayload(requestId, readyRequest, serialized, targetLanguage))
  }
  return readyJsonStringResponse(serialized)
}

async function hasCachedReadyTranslation(checksum: string, targetLanguage: string, readyRequest: Request) {
  if (getInIsolateReadyTranslationJson(checksum, targetLanguage) !== null)
    return true

  const cached = await workerCache().match(readyRequest)
  if (!cached)
    return false

  try {
    await cached.body?.cancel()
  }
  catch {
    // Ignore body cancellation errors when only probing cache presence.
  }
  return cached.status === 200
}

async function cacheReadyTranslationSerializedPayload(
  requestId: string | undefined,
  readyRequest: Request,
  serializedPayload: string,
  targetLanguage: string,
) {
  try {
    await workerCache().put(readyRequest, new Response(serializedPayload, {
      headers: {
        'Cache-Control': `public, max-age=${CACHE_TTL_SECONDS}`,
        'Content-Type': 'application/json',
        [TRANSLATION_ESCAPED_HEADER]: TRANSLATION_ESCAPED_HEADER_VALUE,
      },
    }))
  }
  catch (error) {
    cloudlogErr({
      requestId,
      message: 'Unable to cache ready translation payload',
      error: serializeError(error),
      targetLanguage,
      cacheKey: readyRequest.url,
    })
  }
}

async function enqueueTranslationBatch(env: TranslationWorkerBindings, payload: Required<TranslationQueuePayload>, requestId?: string) {
  const queue = getTranslationQueue(env)
  await queue.send(payload, { contentType: 'json' })
  cloudlog({
    requestId,
    message: 'Queued message catalog translation batch',
    batchIndex: payload.batchIndex,
    targetLanguage: payload.targetLanguage,
  })
}

async function queueTranslationIfNeeded(env: TranslationWorkerBindings, payload: Required<TranslationQueuePayload>, requestId?: string) {
  const pendingEntry = translationStoreEntry({
    checksum: payload.checksum,
    messages: {},
    model: payload.model,
    nextBatchIndex: payload.batchIndex,
    status: 'pending',
    targetLanguage: payload.targetLanguage,
  })

  const claimed = await insertPendingTranslationStoreEntry(env, pendingEntry)
  if (!claimed) {
    const existingEntry = await readTranslationStoreEntry(env, payload.checksum, payload.targetLanguage)
    if (existingEntry)
      return existingEntry

    fail(503, 'translation_unavailable', 'Translation queue is not available')
  }

  try {
    await enqueueTranslationBatch(env, payload, requestId)
  }
  catch (error) {
    await deleteTranslationStoreEntry(env, pendingEntry).catch(() => {})
    throw error
  }

  return pendingEntry
}

function normalizeBatchIndex(value: unknown) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0)
    return 0
  return value
}

const pipelineChecksums = new Map<string, Promise<string>>()

// The catalog checksum covers the configured models too, so changing TRANSLATION_MODEL
// or TRANSLATION_REVIEW_MODEL re-translates every locale instead of serving catalogs
// made by the previous models.
async function currentSourceChecksum(env: TranslationWorkerBindings) {
  const pipeline = translationPipelineModel(env, getTranslationModel(env))
  let checksum = pipelineChecksums.get(pipeline)
  if (!checksum) {
    checksum = sourceCatalogChecksumPromise.then(source => sha256Hex(JSON.stringify([source, pipeline, TRANSLATION_CATALOG_VERSION])))
    pipelineChecksums.set(pipeline, checksum)
  }
  return checksum
}

function pendingTranslationResponse(checksum: string) {
  return jsonResponse({ checksum, status: 'pending' }, 202, {
    'Cache-Control': 'no-store',
    'Retry-After': '10',
  })
}

async function readyTranslationResponse(
  requestId: string | undefined,
  readyRequest: Request,
  entry: TranslationStoreEntry,
  targetLanguage: string,
  ctx?: ExecutionContext,
) {
  const serializedPayload = serializeReadyPayload(entry)
  setInIsolateReadyTranslationJson(entry.checksum, targetLanguage, serializedPayload)
  await runInBackgroundOrAwait(ctx, () => cacheReadyTranslationSerializedPayload(requestId, readyRequest, serializedPayload, targetLanguage))
  return readyJsonStringResponse(serializedPayload)
}

function latestReadyTranslationResponse(entry: TranslationStoreEntry, checksum: string) {
  return jsonResponse(readyPayloadFromStore(entry), 200, {
    'Cache-Control': 'no-store',
    'X-Capgo-Translation-Refreshing-Checksum': checksum,
    'X-Capgo-Translation-Stale': '1',
  })
}

async function readyOrLatestTranslationResponse(
  requestId: string | undefined,
  readyRequest: Request,
  entry: TranslationStoreEntry,
  targetLanguage: string,
  checksum: string,
  ctx?: ExecutionContext,
) {
  if (entry.checksum === checksum)
    return readyTranslationResponse(requestId, readyRequest, entry, targetLanguage, ctx)

  return latestReadyTranslationResponse(entry, checksum)
}

async function requeueStaleTranslation(env: TranslationWorkerBindings, storedEntry: TranslationStoreEntry, checksum: string, targetLanguage: string, requestId: string) {
  if (await translationCooldownSeconds(env, checksum, targetLanguage))
    return

  const claimedBatchIndex = claimedTranslationBatchIndex(storedEntry.nextBatchIndex)
  if (claimedBatchIndex !== null && !isTranslationBatchLeaseExpired(storedEntry))
    return

  try {
    await enqueueTranslationBatch(env, translationQueuePayload(
      checksum,
      targetLanguage,
      storedEntry.model,
      translationBatchIndexFromStore(storedEntry.nextBatchIndex),
    ), requestId)
    if (claimedBatchIndex === null)
      await touchTranslationStoreEntry(env, storedEntry)
  }
  catch (error) {
    cloudlogErr({
      requestId,
      message: 'Unable to requeue stale message catalog translation',
      error: serializeError(error),
      targetLanguage,
    })
    fail(503, 'translation_unavailable', 'Translation queue is not available')
  }
}

async function currentReadyTranslationResponse(
  env: TranslationWorkerBindings,
  requestId: string | undefined,
  readyRequest: Request,
  entry: TranslationStoreEntry,
  targetLanguage: string,
  checksum: string,
  ctx?: ExecutionContext,
) {
  if (isReadyTranslationFresh(entry))
    return readyOrLatestTranslationResponse(requestId, readyRequest, entry, targetLanguage, checksum, ctx)

  if (entry.checksum !== checksum)
    return null

  await runInBackgroundOrAwait(ctx, () => touchTranslationStoreEntrySafe(env, entry, requestId))
  return readyTranslationResponse(requestId, readyRequest, entry, targetLanguage, ctx)
}

async function queueCurrentTranslationResponse(
  env: TranslationWorkerBindings,
  requestId: string,
  readyRequest: Request,
  checksum: string,
  targetLanguage: string,
  model: string,
  ctx?: ExecutionContext,
) {
  const queuedEntry = await queueTranslationIfNeeded(env, translationQueuePayload(checksum, targetLanguage, model, 0), requestId)
  if (queuedEntry.status === 'ready') {
    await runInBackgroundOrAwait(ctx, () => touchTranslationStoreEntrySafe(env, queuedEntry, requestId))
    return readyTranslationResponse(requestId, readyRequest, queuedEntry, targetLanguage, ctx)
  }
  if (queuedEntry.status === 'pending' && isPendingTranslationStale(queuedEntry))
    await requeueStaleTranslation(env, queuedEntry, checksum, targetLanguage, requestId)
  return null
}

async function handleTranslationMessages(request: Request, env: TranslationWorkerBindings, ctx?: ExecutionContext) {
  const requestId = requestIdFrom(request)
  const body = await parseJsonBody<TranslationBody>(request)
  const targetLanguage = typeof body.targetLanguage === 'string' ? body.targetLanguage.trim().toLowerCase() : ''
  if (!SUPPORTED_LANGUAGES.has(targetLanguage))
    fail(400, 'unsupported_translation_language', 'Target language is not supported')

  if (targetLanguage === 'en')
    fail(400, 'unsupported_translation_language', 'English messages are already bundled')

  if (!isTranslationLanguageAllowed(targetLanguage))
    fail(400, 'unsupported_translation_language', 'Target language is not enabled')

  const checksum = await currentSourceChecksum(env)
  if (body.checksum === checksum)
    return jsonResponse({ checksum, status: 'not_modified' }, 200, { 'Cache-Control': 'no-store' })

  const inIsolateJson = getInIsolateReadyTranslationJson(checksum, targetLanguage)
  if (inIsolateJson !== null)
    return readyJsonStringResponse(inIsolateJson)

  const model = getTranslationModel(env)
  const readyRequest = buildTranslationCacheRequest(checksum, targetLanguage)

  const cachedResponse = await matchReadyTranslationResponse(requestId, readyRequest, checksum, targetLanguage, ctx)
  if (cachedResponse)
    return cachedResponse

  // Probe the exact primary key (target_language, checksum) before scanning
  // historical rows so steady-state D1 reads use a direct point lookup.
  const currentEntry = await readTranslationStoreEntry(env, checksum, targetLanguage, ctx, requestId)
  if (currentEntry?.status === 'ready') {
    if (!isReadyTranslationFresh(currentEntry))
      await runInBackgroundOrAwait(ctx, () => touchTranslationStoreEntrySafe(env, currentEntry, requestId))
    return readyTranslationResponse(requestId, readyRequest, currentEntry, targetLanguage, ctx)
  }

  const latestReadyEntry = await readLatestReadyTranslationStoreEntry(env, targetLanguage, ctx, requestId)
  if (latestReadyEntry) {
    const readyResponse = await currentReadyTranslationResponse(env, requestId, readyRequest, latestReadyEntry, targetLanguage, checksum, ctx)
    if (readyResponse)
      return readyResponse
  }

  try {
    if (currentEntry?.status === 'pending') {
      if (isPendingTranslationStale(currentEntry))
        await requeueStaleTranslation(env, currentEntry, checksum, targetLanguage, requestId)
    }
    else {
      const queuedResponse = await queueCurrentTranslationResponse(env, requestId, readyRequest, checksum, targetLanguage, model, ctx)
      if (queuedResponse)
        return queuedResponse
    }
  }
  catch (error) {
    cloudlogErr({
      requestId,
      message: 'Unable to queue message catalog translation',
      error: serializeError(error),
      targetLanguage,
    })
    if (latestReadyEntry)
      return latestReadyTranslationResponse(latestReadyEntry, checksum)
    fail(503, 'translation_unavailable', 'Translation queue is not available')
  }

  if (latestReadyEntry)
    return latestReadyTranslationResponse(latestReadyEntry, checksum)

  return pendingTranslationResponse(checksum)
}

function queuedTargetLanguage(body: TranslationQueuePayload, requestId: string | undefined) {
  const targetLanguage = typeof body.targetLanguage === 'string' ? body.targetLanguage.trim().toLowerCase() : ''
  if (SUPPORTED_LANGUAGES.has(targetLanguage) && targetLanguage !== 'en' && isTranslationLanguageAllowed(targetLanguage))
    return targetLanguage

  cloudlogErr({
    requestId,
    message: 'Ignoring disabled or unsupported queued translation language',
    targetLanguage,
  })
  return null
}

function queuedModel(body: TranslationQueuePayload, env: TranslationWorkerBindings) {
  return typeof body.model === 'string' && body.model.trim() ? body.model : getTranslationModel(env)
}

function logStaleQueuedMessage(body: TranslationQueuePayload, checksum: string, targetLanguage: string, requestId: string | undefined) {
  cloudlog({
    requestId,
    message: 'Ignoring stale queued translation message',
    queuedChecksum: body.checksum,
    checksum,
    targetLanguage,
  })
}

async function cacheReadyStoreEntry(env: TranslationWorkerBindings, checksum: string, targetLanguage: string, requestId: string | undefined, readyRequest: Request) {
  const storedEntry = await readTranslationStoreEntry(env, checksum, targetLanguage)
  if (storedEntry?.status === 'ready') {
    const serializedPayload = serializeReadyPayload(storedEntry)
    setInIsolateReadyTranslationJson(checksum, targetLanguage, serializedPayload)
    await cacheReadyTranslationSerializedPayload(requestId, readyRequest, serializedPayload, targetLanguage)
  }
  return storedEntry
}

async function nextProcessableBatchIndex(env: TranslationWorkerBindings, storedEntry: TranslationStoreEntry, checksum: string, targetLanguage: string, batchIndex: number) {
  const claimedBatchIndex = claimedTranslationBatchIndex(storedEntry.nextBatchIndex)
  if (claimedBatchIndex === null)
    return storedEntry.nextBatchIndex

  if (batchIndex !== claimedBatchIndex)
    return null

  if (!isTranslationBatchLeaseExpired(storedEntry)) {
    const remainingSeconds = TRANSLATION_BATCH_LEASE_SECONDS - (nowSeconds() - storedEntry.updatedAt)
    throw new TranslationLeaseBusyError(Math.max(1, remainingSeconds))
  }

  const released = await releaseTranslationBatchClaim(env, checksum, targetLanguage, batchIndex, storedEntry.updatedAt)
  return released ? claimedBatchIndex : null
}

async function writeReadyTranslation(input: ReadyTranslationWriteInput) {
  const {
    batchCount,
    checksum,
    claimedBatchIndex,
    env,
    messages,
    model,
    nextBatchIndex,
    readyRequest,
    requestId,
    targetLanguage,
  } = input
  const readyEntry = translationStoreEntry({
    checksum,
    messages,
    model,
    nextBatchIndex,
    status: 'ready',
    targetLanguage,
  })
  const written = claimedBatchIndex === undefined
    ? (await writeTranslationStoreEntry(env, readyEntry), true)
    : await writeClaimedTranslationStoreEntry(env, readyEntry, claimedBatchIndex)
  if (!written)
    return false

  const serializedPayload = serializeReadyPayload(readyEntry)
  setInIsolateReadyTranslationJson(checksum, targetLanguage, serializedPayload)
  await cacheReadyTranslationSerializedPayload(requestId, readyRequest, serializedPayload, targetLanguage)

  if (batchCount !== undefined) {
    cloudlog({
      requestId,
      message: 'Message catalog translation cached',
      targetLanguage,
      batchCount,
    })
  }
  return true
}

async function persistTranslatedBatch(input: TranslatedBatchPersistenceInput) {
  const {
    batchIndex,
    checksum,
    env,
    mergedMessages,
    model,
    readyRequest,
    requestId,
    targetLanguage,
  } = input
  const followingBatchIndex = batchIndex + 1

  if (!Object.keys(untranslatedMessages(mergedMessages)).length) {
    await writeReadyTranslation({
      batchCount: followingBatchIndex,
      checksum,
      claimedBatchIndex: batchIndex,
      env,
      messages: mergedMessages,
      model,
      nextBatchIndex: followingBatchIndex,
      readyRequest,
      requestId,
      targetLanguage,
    })
    return
  }

  const written = await writeClaimedTranslationStoreEntry(env, translationStoreEntry({
    checksum,
    messages: mergedMessages,
    model,
    nextBatchIndex: followingBatchIndex,
    status: 'pending',
    targetLanguage,
  }), batchIndex)
  if (!written)
    return

  await enqueueTranslationBatch(env, translationQueuePayload(checksum, targetLanguage, model, followingBatchIndex), requestId)
}

async function processTranslationQueueBatch(env: TranslationWorkerBindings, body: TranslationQueuePayload, attempts: number, requestId?: string) {
  const targetLanguage = queuedTargetLanguage(body, requestId)
  if (!targetLanguage)
    return

  const checksum = await currentSourceChecksum(env)
  if (body.checksum !== checksum) {
    logStaleQueuedMessage(body, checksum, targetLanguage, requestId)
    return
  }

  const model = queuedModel(body, env)
  const ai = env.AI
  if (!ai)
    fail(503, 'translation_unavailable', 'Workers AI binding is not configured')

  const readyRequest = buildTranslationCacheRequest(checksum, targetLanguage)
  if (await hasCachedReadyTranslation(checksum, targetLanguage, readyRequest))
    return

  const storedEntry = await cacheReadyStoreEntry(env, checksum, targetLanguage, requestId, readyRequest)
  if (storedEntry?.status !== 'pending')
    return

  const cooldownSeconds = await translationCooldownSeconds(env, checksum, targetLanguage)
  if (cooldownSeconds > 0)
    throw new TranslationCooldownError(cooldownSeconds)

  const batchIndex = normalizeBatchIndex(body.batchIndex)
  const nextBatchIndex = await nextProcessableBatchIndex(env, storedEntry, checksum, targetLanguage, batchIndex)
  if (nextBatchIndex === null)
    return

  if (batchIndex !== nextBatchIndex) {
    await enqueueTranslationBatch(env, translationQueuePayload(checksum, targetLanguage, model, nextBatchIndex), requestId)
    return
  }

  const claimed = await claimTranslationBatch(env, checksum, targetLanguage, batchIndex)
  if (!claimed)
    return

  try {
    // Each queue step translates the next batch of strings still missing from this
    // catalog. The first step fills in every string already in translation memory, so
    // an en.json change only sends its new or edited strings to Workers AI.
    const messages = batchIndex === 0
      ? await reuseTranslationMemory(env, targetLanguage, model, storedEntry.messages, requestId)
      : storedEntry.messages
    const batch = buildBatches(untranslatedMessages(messages))[0]
    if (!batch) {
      await writeReadyTranslation({
        batchCount: batchIndex,
        checksum,
        claimedBatchIndex: batchIndex,
        env,
        messages,
        model,
        nextBatchIndex: batchIndex + 1,
        readyRequest,
        requestId,
        targetLanguage,
      })
      return
    }

    const translatedBatch = await translateBatch(ai, model, targetLanguage, batch, getTranslationReviewModel(env), getTranslationReviewFallbackModel(env))
    await rememberTranslatedBatch(env, targetLanguage, model, translatedBatch.remembered, requestId)

    const mergedMessages = {
      ...messages,
      ...translatedBatch.messages,
    }
    await persistTranslatedBatch({
      batchIndex,
      checksum,
      env,
      mergedMessages,
      model,
      readyRequest,
      requestId,
      targetLanguage,
    })
  }
  catch (error) {
    try {
      if (isAiRateLimitError(error)) {
        const delaySeconds = translationRetryDelay(error, attempts)
        await saveTranslationCooldown(env, body, delaySeconds)
        throw new TranslationCooldownError(delaySeconds, error)
      }
    }
    finally {
      await releaseTranslationBatchClaim(env, checksum, targetLanguage, batchIndex)
    }
    throw error
  }
}

async function fetchHandler(request: Request, env: TranslationWorkerBindings, ctx?: ExecutionContext) {
  if (request.method === 'OPTIONS')
    return new Response(null, { status: 204, headers: corsHeaders() })

  const url = new URL(request.url)
  if (request.method === 'POST' && (url.pathname === '/translation/messages' || url.pathname === '/messages'))
    return handleTranslationMessages(request, env, ctx)

  return errorResponse(404, 'not_found', 'Not found')
}

export default {
  async fetch(request: Request, env: TranslationWorkerBindings, ctx?: ExecutionContext) {
    try {
      return await fetchHandler(request, env, ctx)
    }
    catch (error) {
      if (error instanceof PublicHttpError)
        return errorResponse(error.status, error.code, error.message)

      cloudlogErr({
        requestId: requestIdFrom(request),
        message: 'Translation worker request failed',
        error: serializeError(error),
      })
      return errorResponse(500, 'internal_error', 'Internal server error')
    }
  },
  async queue(batch: MessageBatch<TranslationQueuePayload>, env: TranslationWorkerBindings, _ctx: ExecutionContext) {
    await Promise.all(batch.messages.map(async (message) => {
      try {
        await processTranslationQueueBatch(env, message.body, message.attempts)
        message.ack()
      }
      catch (error) {
        cloudlogErr({
          message: 'Translation queue consumer error',
          error: serializeError(error),
          queueMessage: message.body,
          attempt: message.attempts,
        })
        message.retry({ delaySeconds: translationRetryDelay(error, message.attempts) })
      }
    }))
  },
}

export const __translationWorkerTestUtils__ = {
  buildBatches,
  buildTranslationCacheRequest,
  claimedTranslationBatchIndex,
  clearInIsolateReadyTranslationCache,
  currentSourceChecksum,
  escapeVueI18nAtSigns,
  getInIsolateReadyTranslationJson,
  getTranslationReviewModel,
  getTranslationReviewFallbackModel,
  isReadyTranslationFresh,
  isTranslationBatchLeaseExpired,
  keepTranslation,
  MAX_IN_ISOLATE_READY_CACHE_ENTRIES,
  modelRequestOptions,
  normalizeBatchIndex,
  parseTranslationObject,
  resetTranslationCleanupStateForTest,
  reviewPrompt,
  reviewRequest,
  setInIsolateReadyTranslationJson,
  translateBatch,
  translationBatchPayload,
  translationBatchClaimMarker,
  translationBatchIndexFromStore,
  translationMemoryHash,
  translationPrompt,
  translationRequest,
  translationRetryDelay,
  translationStoreTtlSeconds,
  TRANSLATION_CACHE_ORIGIN,
  TRANSLATION_ESCAPED_HEADER,
  unwrapTranslatedMessage,
}
