import { describe, expect, it, vi } from 'vitest'
import translationWorker, { __translationWorkerTestUtils__ } from '../cloudflare_workers/translation/index.ts'
import sourceMessageContexts from '../messages/en.context.json'
import sourceMessages from '../messages/en.json'

function stubWorkerCache(matchedResponse: Response | null = null) {
  __translationWorkerTestUtils__.clearInIsolateReadyTranslationCache()
  const cache = {
    match: vi.fn(async () => matchedResponse),
    put: vi.fn(async () => undefined),
  }
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { default: cache },
  })
  return cache
}

function createTranslationStoreMock(latestReadyEntry: Record<string, unknown> | null) {
  return {
    prepare: vi.fn((sql: string) => ({
      bind: vi.fn(() => ({
        first: vi.fn(async () => {
          if (sql.includes('status = \'ready\'') && sql.includes('ORDER BY updated_at DESC'))
            return latestReadyEntry
          return null
        }),
        run: vi.fn(async () => ({ meta: { changes: 1 } })),
      })),
      run: vi.fn(async () => ({ meta: { changes: 1 } })),
    })),
  }
}

interface QueueStoreStatement {
  params: unknown[]
  sql: string
}

// Enough D1 for one queue step: a pending catalog entry, batch claims, and translation memory.
function createQueueStoreMock(memory: Map<string, string>) {
  const writes: QueueStoreStatement[] = []
  // Rows only match the pipeline that wrote them (draft-model, review disabled).
  const memoryRows = (params: unknown[]) => (params[1] === 'draft-model' ? params.slice(2) : [])
    .filter((hash): hash is string => typeof hash === 'string' && memory.has(hash))
    .map(hash => ({ source_hash: hash, translated: memory.get(hash) }))
  const statement = (sql: string, params: unknown[] = []) => ({
    sql,
    params,
    bind: (...nextParams: unknown[]) => statement(sql, nextParams),
    first: async () => {
      if (sql.includes('SELECT checksum, messages')) {
        return {
          checksum: params[1],
          messages: '{}',
          model: 'draft-model',
          next_batch_index: 0,
          status: 'pending',
          target_language: params[0],
          updated_at: Math.floor(Date.now() / 1000),
        }
      }
      return null
    },
    run: async () => {
      writes.push({ sql, params })
      return { meta: { changes: 1 } }
    },
  })
  return {
    writes,
    db: {
      prepare: vi.fn((sql: string) => statement(sql)),
      batch: vi.fn(async (statements: QueueStoreStatement[]) => statements.map((item) => {
        if (item.sql.includes(`SELECT source_hash`))
          return { results: memoryRows(item.params) }
        writes.push(item)
        return { results: [] }
      })),
    },
  }
}

async function rememberAllMessagesExcept(skippedKeys: string[]) {
  const memory = new Map<string, string>()
  const contexts = sourceMessageContexts as Record<string, string>
  await Promise.all(Object.entries(sourceMessages as Record<string, unknown>).map(async ([key, text]) => {
    if (key === '$schema' || typeof text !== 'string' || skippedKeys.includes(key))
      return
    memory.set(await __translationWorkerTestUtils__.translationMemoryHash(text, contexts[key]?.trim() ?? ''), `fr:${key}`)
  }))
  return memory
}

async function runQueueStep(memory: Map<string, string>, ai: { run: ReturnType<typeof vi.fn> }) {
  stubWorkerCache()
  const store = createQueueStoreMock(memory)
  const queue = { send: vi.fn() }
  const message = {
    ack: vi.fn(),
    body: {
      batchIndex: 0,
      checksum: await __translationWorkerTestUtils__.currentSourceChecksum({ TRANSLATION_REVIEW_MODEL: 'none' }),
      model: 'draft-model',
      targetLanguage: 'fr',
    },
    retry: vi.fn(),
  }
  await translationWorker.queue({ messages: [message] } as any, {
    AI: ai,
    DB_TRANSLATIONS: store.db,
    TRANSLATION_MESSAGES_QUEUE: queue,
    TRANSLATION_REVIEW_MODEL: 'none',
  } as any, {} as any)
  expect(message.ack).toHaveBeenCalledTimes(1)
  return { queue, writes: store.writes }
}

function readyCatalogWrite(writes: QueueStoreStatement[]) {
  const write = writes.find(item => item.sql.includes(`UPDATE translation_messages_cache`) && item.params[1] === 'ready')
  return write ? JSON.parse(write.params[2] as string) as Record<string, string> : null
}

describe('translation queue helpers', () => {
  it.concurrent('keeps translator context for every English message key', () => {
    const messageKeys = Object.keys(sourceMessages).filter(key => key !== '$schema')
    const contextKeys = Object.keys(sourceMessageContexts)

    expect(contextKeys.sort()).toEqual(messageKeys.sort())
    expect(Object.values(sourceMessageContexts).every(value => typeof value === 'string' && value.trim().length > 0)).toBe(true)
  })

  it.concurrent('splits the English catalog into bounded queue batches', () => {
    const batches = __translationWorkerTestUtils__.buildBatches(sourceMessages as Record<string, string>)

    expect(batches.length).toBeGreaterThan(1)
    expect(batches.every(batch => batch.length <= 60)).toBe(true)
  })

  it.concurrent('includes usage context in translation batch payloads', () => {
    const payload = __translationWorkerTestUtils__.translationBatchPayload([
      ['Current', 'Current', 'Used in Capgo web console areas: pages/settings/organization. Role: filter or date-range option label.'],
      ['save', 'Save', ''],
    ])

    expect(payload).toEqual({
      messages: {
        Current: {
          text: 'Current',
          context: 'Used in Capgo web console areas: pages/settings/organization. Role: filter or date-range option label.',
        },
        save: {
          text: 'Save',
        },
      },
    })
    expect(__translationWorkerTestUtils__.translationPrompt('fr')).toContain('Use context to disambiguate')
  })

  it.concurrent('adds the French glossary only to French prompts', () => {
    const frenchPrompt = __translationWorkerTestUtils__.translationPrompt('fr')
    expect(frenchPrompt).toContain('channel -> canal')
    expect(frenchPrompt).toContain('AI -> IA')
    expect(__translationWorkerTestUtils__.reviewPrompt('fr')).toContain('channel -> canal')

    const germanPrompt = __translationWorkerTestUtils__.translationPrompt('de')
    expect(germanPrompt).toContain('to German')
    expect(germanPrompt).toContain('Keep the English developer terms')
    expect(germanPrompt).not.toContain('channel -> canal')
  })

  it.concurrent('disables thinking only for hybrid reasoning models', () => {
    const batch: [string, string, string][] = [['save', 'Save', '']]
    expect(__translationWorkerTestUtils__.translationRequest('@cf/deepseek-ai/deepseek-v4.1-flash-1017', 'fr', batch))
      .toMatchObject({ reasoning_effort: 'none', temperature: 0 })
    expect(__translationWorkerTestUtils__.reviewRequest('@cf/deepseek-ai/deepseek-v4.1-flash-1017', 'fr', batch, { save: 'Enregistrer' }))
      .toMatchObject({ reasoning_effort: 'none', max_tokens: 8192 })
    expect(__translationWorkerTestUtils__.translationRequest('@cf/qwen/qwen3.8-27b', 'fr', batch))
      .toMatchObject({ chat_template_kwargs: { enable_thinking: false } })
    expect(__translationWorkerTestUtils__.translationRequest('@cf/custom/non-reasoning-model', 'fr', batch))
      .not.toHaveProperty('chat_template_kwargs')
  })

  it.concurrent('applies the review pass and keeps drafts when the review fails', async () => {
    const batch: [string, string, string][] = [['channel', 'Channel', ''], ['observe', 'Observe', ''], ['save', 'Save', '']]
    const reviewedAi = {
      run: vi.fn()
        .mockResolvedValueOnce({ response: JSON.stringify({ translations: { channel: 'Chaîne', observe: 'Observer', save: 'Enregistrer' } }) })
        .mockResolvedValueOnce({ response: JSON.stringify({ translations: { channel: 'Canal', observe: 'Observe' } }) }),
    }
    // A review back to the English source is kept; a missing review entry keeps the draft.
    await expect(__translationWorkerTestUtils__.translateBatch(reviewedAi, 'translator', 'fr', batch, 'reviewer', 'fallback'))
      .resolves
      .toEqual({
        messages: { channel: 'Canal', observe: 'Observe', save: 'Enregistrer' },
        remembered: { channel: 'Canal', observe: 'Observe' },
      })
    expect(reviewedAi.run).toHaveBeenLastCalledWith('reviewer', expect.objectContaining({
      messages: expect.arrayContaining([
        expect.objectContaining({ role: 'user', content: expect.stringContaining('"draft":"Chaîne"') }),
      ]),
    }))

    const failingReviewAi = {
      run: vi.fn()
        .mockResolvedValueOnce({ response: JSON.stringify({ translations: { channel: 'Canal', save: 'Enregistrer' } }) })
        .mockRejectedValue(new Error('review unavailable')),
    }
    // Unreviewed drafts are served but not remembered, so a later catalog change reviews them.
    await expect(__translationWorkerTestUtils__.translateBatch(failingReviewAi, 'translator', 'fr', batch, 'reviewer', 'fallback'))
      .resolves
      .toEqual({ messages: { channel: 'Canal', save: 'Enregistrer' }, remembered: {} })
    expect(failingReviewAi.run.mock.calls.map(([model]) => model)).toEqual(['translator', 'reviewer', 'reviewer', 'reviewer'])
  })

  it.concurrent('leaves invalid placeholder answers missing while retaining valid reviewed answers', async () => {
    const ai = {
      run: vi.fn()
        .mockResolvedValueOnce({ response: JSON.stringify({ translations: { usage: 'Utilisé', save: 'Sauvegarder' } }) })
        .mockResolvedValueOnce({ response: JSON.stringify({ translations: { usage: 'Utilisation', save: 'Enregistrer' } }) }),
    }
    await expect(__translationWorkerTestUtils__.translateBatch(ai, 'translator', 'fr', [
      ['usage', 'Used {count} times', ''], ['save', 'Save', ''],
    ], 'reviewer')).resolves.toEqual({ messages: { save: 'Enregistrer' }, remembered: { save: 'Enregistrer' } })
  })

  it.concurrent('reviews with DeepSeek V4.1 Flash by default and lets env override or disable it', () => {
    expect(__translationWorkerTestUtils__.getTranslationReviewModel({})).toBe('@cf/deepseek-ai/deepseek-v4.1-flash-1017')
    expect(__translationWorkerTestUtils__.getTranslationReviewModel({ TRANSLATION_REVIEW_MODEL: '@cf/custom/model' })).toBe('@cf/custom/model')
    expect(__translationWorkerTestUtils__.getTranslationReviewModel({ TRANSLATION_REVIEW_MODEL: 'none' })).toBeNull()
  })

  it.concurrent('accepts localized currency while preserving positional dollar placeholders', async () => {
    const translations = {
      'credits-auto-top-up-min': 'Le minimum est de 10 $.',
      'credits-auto-top-up-threshold-invalid': 'Saisissez un montant d’au moins 10 $.',
      'expert-service-desc': 'Aide pratique pour votre application Capacitor, facturée 250 $/heure.',
      'channel-self-assign-home-balance': '24 680,40 $',
    }
    const batch = Object.keys(translations).map(key => [key, (sourceMessages as Record<string, string>)[key], ''] as [string, string, string])
    const ai = { run: vi.fn().mockResolvedValue({ response: JSON.stringify({ translations }) }) }
    await expect(__translationWorkerTestUtils__.translateBatch(ai, 'translator', 'fr', batch, 'reviewer'))
      .resolves.toEqual({ messages: translations, remembered: translations })
    expect(__translationWorkerTestUtils__.keepTranslation('Device: $1, channel: $2', 'Appareil, canal')).toBe('Device: $1, channel: $2')
    expect(__translationWorkerTestUtils__.keepTranslation('Value: $10', 'Valeur')).toBe('Value: $10')
  })

  it.concurrent('uses a fallback reviewer only after a rate limit and never remembers it as the primary reviewer', async () => {
    const ai = { run: vi.fn()
      .mockResolvedValueOnce({ response: '{"translations":{"save":"Sauvegarder"}}' })
      .mockRejectedValueOnce(new Error('3021: rate limiting'))
      .mockResolvedValueOnce({ response: '{"translations":{"save":"Enregistrer"}}' }) }
    await expect(__translationWorkerTestUtils__.translateBatch(ai, 'translator', 'fr', [['save', 'Save', '']], 'reviewer', 'fallback'))
      .resolves.toEqual({ messages: { save: 'Enregistrer' }, remembered: {} })
    expect(ai.run.mock.calls.map(([model]) => model)).toEqual(['translator', 'reviewer', 'fallback'])
    expect(ai.run.mock.calls[2][1]).toEqual(__translationWorkerTestUtils__.reviewRequest('fallback', 'fr', [['save', 'Save', '']], { save: 'Sauvegarder' }))
  })

  it.concurrent('leaves entries with missing or invalid fallback reviews unfinished', async () => {
    const ai = { run: vi.fn()
      .mockResolvedValueOnce({ response: '{"translations":{"save":"Sauvegarder","usage":"Utilisé {count} fois"}}' })
      .mockRejectedValueOnce(new Error('3021: rate limiting'))
      .mockResolvedValueOnce({ response: '{"translations":{"usage":"Utilisé"}}' }) }
    await expect(__translationWorkerTestUtils__.translateBatch(ai, 'translator', 'fr', [['save', 'Save', ''], ['usage', 'Used {count} times', '']], 'reviewer', 'fallback'))
      .rejects.toThrow('3021')
  })

  it.concurrent('does not retry a throttled reviewer as its own fallback', async () => {
    const ai = { run: vi.fn()
      .mockResolvedValueOnce({ response: '{"translations":{"save":"Enregistrer"}}' })
      .mockRejectedValue(new Error('3021: rate limiting')) }
    await expect(__translationWorkerTestUtils__.translateBatch(ai, 'translator', 'fr', [['save', 'Save', '']], 'reviewer', 'reviewer'))
      .rejects.toThrow('3021')
    expect(ai.run).toHaveBeenCalledTimes(2)
  })

  it.concurrent('supports an explicit fallback model override or opt-out without invalidating existing catalogs', async () => {
    expect(__translationWorkerTestUtils__.getTranslationReviewFallbackModel({})).toBe('@cf/qwen/qwen3.8-27b')
    expect(__translationWorkerTestUtils__.getTranslationReviewFallbackModel({ TRANSLATION_REVIEW_FALLBACK_MODEL: 'other' })).toBe('other')
    expect(__translationWorkerTestUtils__.getTranslationReviewFallbackModel({ TRANSLATION_REVIEW_FALLBACK_MODEL: 'none' })).toBeNull()
    expect(await __translationWorkerTestUtils__.currentSourceChecksum({ TRANSLATION_REVIEW_FALLBACK_MODEL: 'other' }))
      .toBe(await __translationWorkerTestUtils__.currentSourceChecksum({}))
  })

  it.concurrent('replaces typographic non-breaking hyphens in translations', () => {
    expect(__translationWorkerTestUtils__.keepTranslation('Are you sure?', 'Êtes\u2011vous sûr ?')).toBe('Êtes-vous sûr ?')
  })

  it.concurrent('keeps source text when translation drops a placeholder', () => {
    expect(__translationWorkerTestUtils__.keepTranslation('Used {count} times', 'Utilise plusieurs fois')).toBe('Used {count} times')
  })

  it.concurrent('unwraps AI {text,context} blobs before keeping translations', () => {
    expect(__translationWorkerTestUtils__.unwrapTranslatedMessage(
      '{"text":"Mot de passe","context":"Used in Capgo web console areas: pages."}',
    )).toBe('Mot de passe')
    expect(__translationWorkerTestUtils__.keepTranslation(
      'Password',
      '{"text":"Mot de passe","context":"Used in Capgo web console areas: pages."}',
    )).toBe('Mot de passe')
    expect(__translationWorkerTestUtils__.keepTranslation(
      'Create a free account',
      '{"text":"Créer un compte gratuit"}',
    )).toBe('Créer un compte gratuit')
    expect(__translationWorkerTestUtils__.unwrapTranslatedMessage('Compte')).toBe('Compte')
    expect(__translationWorkerTestUtils__.unwrapTranslatedMessage('Save ')).toBe('Save ')
    expect(__translationWorkerTestUtils__.keepTranslation('Save ', 'Save ')).toBe('Save ')
    expect(__translationWorkerTestUtils__.unwrapTranslatedMessage('{"text":" "}')).toBeNull()
    expect(__translationWorkerTestUtils__.unwrapTranslatedMessage({ text: ' ' })).toBeNull()
    expect(__translationWorkerTestUtils__.unwrapTranslatedMessage('{}')).toBeNull()
    expect(__translationWorkerTestUtils__.unwrapTranslatedMessage('{"context":"x"}')).toBeNull()
    expect(__translationWorkerTestUtils__.keepTranslation('Password', '{}')).toBe('Password')
    expect(__translationWorkerTestUtils__.keepTranslation('Password', '{"text":" "}')).toBe('Password')
    expect(__translationWorkerTestUtils__.keepTranslation('Password', { text: 'Mot de passe ' })).toBe('Mot de passe ')
    expect(__translationWorkerTestUtils__.unwrapTranslatedMessage({ text: ' Mot de passe ' })).toBe(' Mot de passe ')
    expect(__translationWorkerTestUtils__.unwrapTranslatedMessage('{not-json')).toBe('{not-json')
  })

  it.concurrent('parses object-shaped translation values from Workers AI', () => {
    expect(__translationWorkerTestUtils__.parseTranslationObject({
      translations: {
        password: { text: 'Mot de passe', context: 'short UI label' },
        save: 'Enregistrer ',
      },
    })).toEqual({
      password: 'Mot de passe',
      save: 'Enregistrer ',
    })
  })

  it.concurrent('escapes raw and adjacent at signs for Vue i18n', () => {
    expect(__translationWorkerTestUtils__.escapeVueI18nAtSigns('Sans le signe @.')).toBe('Sans le signe {\'@\'}.')
    expect(__translationWorkerTestUtils__.escapeVueI18nAtSigns('@@capgo/cli@latest')).toBe('{\'@\'}{\'@\'}capgo/cli{\'@\'}latest')
  })

  it.concurrent('preserves escaped at signs across repeated passes', () => {
    const escaped = 'Sans le signe {\'@\'}.'

    expect(__translationWorkerTestUtils__.escapeVueI18nAtSigns(escaped)).toBe(escaped)
    expect(__translationWorkerTestUtils__.escapeVueI18nAtSigns(
      __translationWorkerTestUtils__.escapeVueI18nAtSigns('Sans le signe @.'),
    )).toBe(escaped)
  })

  it.concurrent('normalizes invalid queued batch indexes to the first batch', () => {
    expect(__translationWorkerTestUtils__.normalizeBatchIndex(-1)).toBe(0)
    expect(__translationWorkerTestUtils__.normalizeBatchIndex(1.5)).toBe(0)
    expect(__translationWorkerTestUtils__.normalizeBatchIndex(2)).toBe(2)
  })

  it.concurrent('maps claimed queue batch indexes back to their batch', () => {
    const marker = __translationWorkerTestUtils__.translationBatchClaimMarker(2)

    expect(marker).toBeGreaterThan(2)
    expect(__translationWorkerTestUtils__.claimedTranslationBatchIndex(marker)).toBe(2)
    expect(__translationWorkerTestUtils__.claimedTranslationBatchIndex(2)).toBeNull()
    expect(__translationWorkerTestUtils__.translationBatchIndexFromStore(marker)).toBe(2)
  })

  it.concurrent('keeps ready translations long enough to reuse while pending refreshes', () => {
    expect(__translationWorkerTestUtils__.translationStoreTtlSeconds({ status: 'ready' })).toBeGreaterThan(
      __translationWorkerTestUtils__.translationStoreTtlSeconds({ status: 'pending' }),
    )
  })

  it.concurrent('keeps active batch claims leased past stale polling checks', () => {
    type TranslationStoreEntryForTest = Parameters<typeof __translationWorkerTestUtils__.isTranslationBatchLeaseExpired>[0]

    const now = Math.floor(Date.now() / 1000)
    const entry: TranslationStoreEntryForTest = {
      checksum: 'checksum',
      messages: {},
      model: 'model',
      nextBatchIndex: __translationWorkerTestUtils__.translationBatchClaimMarker(0),
      status: 'pending',
      targetLanguage: 'fr',
      updatedAt: now - 61,
    }

    expect(__translationWorkerTestUtils__.isTranslationBatchLeaseExpired(entry)).toBe(false)
    expect(__translationWorkerTestUtils__.isTranslationBatchLeaseExpired({ ...entry, updatedAt: now - (15 * 60 + 1) })).toBe(true)
  })

  it.concurrent('checks ready translation freshness with a 5 minute window', () => {
    const now = Math.floor(Date.now() / 1000)

    expect(__translationWorkerTestUtils__.isReadyTranslationFresh({
      checksum: 'checksum',
      messages: {},
      model: 'model',
      nextBatchIndex: 1,
      status: 'ready',
      targetLanguage: 'fr',
      updatedAt: now - 299,
    })).toBe(true)
    expect(__translationWorkerTestUtils__.isReadyTranslationFresh({
      checksum: 'checksum',
      messages: {},
      model: 'model',
      nextBatchIndex: 1,
      status: 'ready',
      targetLanguage: 'fr',
      updatedAt: now - 300,
    })).toBe(false)
  })

  it('serves a recent saved translation without queueing a refresh', async () => {
    stubWorkerCache()
    const now = Math.floor(Date.now() / 1000)
    const latestReadyEntry = {
      checksum: 'previous-checksum',
      messages: JSON.stringify({
        'account': 'Compte',
        'discord-username-help': 'Sans le signe @.',
        'password': '{"text":"Mot de passe","context":"Used in Capgo web console areas: pages."}',
      }),
      model: 'model',
      next_batch_index: 1,
      status: 'ready',
      target_language: 'fr',
      updated_at: now - 30,
    }
    const db = createTranslationStoreMock(latestReadyEntry)
    const queue = {
      send: vi.fn(),
    }
    const response = await translationWorker.fetch(new Request('https://api.capgo.app/translation/messages', {
      body: JSON.stringify({ targetLanguage: 'fr' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    }), {
      DB_TRANSLATIONS: db,
      TRANSLATION_MESSAGES_QUEUE: queue,
    } as any)
    const payload = await response.json() as { checksum: string, messages: Record<string, string>, status: string }

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-capgo-translation-stale')).toBe('1')
    expect(payload).toEqual({
      checksum: 'previous-checksum',
      messages: {
        'account': 'Compte',
        'discord-username-help': 'Sans le signe {\'@\'}.',
        'password': 'Mot de passe',
      },
      model: 'model',
      status: 'ready',
    })
    expect(queue.send).not.toHaveBeenCalled()
  })

  it('sanitizes legacy ready translation cache hits', async () => {
    stubWorkerCache(new Response(JSON.stringify({
      checksum: 'checksum',
      messages: {
        'discord-username-help': 'Sans le signe @.',
        'password': '{"text":"Mot de passe","context":"Used in Capgo web console areas: pages."}',
        'create-a-free-account': '{"text":"Créer un compte gratuit"}',
        'blank-wrapper': '{"text":" "}',
        'object-wrapper': { text: 'Valeur legacy', context: 'legacy object blob' },
        'save': 'Save ',
      },
      model: 'model',
      status: 'ready',
    })))
    const response = await translationWorker.fetch(new Request('https://api.capgo.app/translation/messages', {
      body: JSON.stringify({ targetLanguage: 'fr' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    }), {} as any)
    const payload = await response.json() as { messages: Record<string, string> }

    expect(response.status).toBe(200)
    expect(payload.messages['discord-username-help']).toBe('Sans le signe {\'@\'}.')
    expect(payload.messages.password).toBe('Mot de passe')
    expect(payload.messages['create-a-free-account']).toBe('Créer un compte gratuit')
    expect(payload.messages['blank-wrapper']).toBeUndefined()
    expect(payload.messages['object-wrapper']).toBe('Valeur legacy')
    expect(payload.messages.save).toBe('Save ')
  })

  it('serves the last saved translation and queues a refresh when the checksum changed', async () => {
    stubWorkerCache()
    const now = Math.floor(Date.now() / 1000)
    const latestReadyEntry = {
      checksum: 'previous-checksum',
      messages: JSON.stringify({ account: 'Compte' }),
      model: 'model',
      next_batch_index: 1,
      status: 'ready',
      target_language: 'fr',
      updated_at: now - 301,
    }
    const db = createTranslationStoreMock(latestReadyEntry)
    const queue = {
      send: vi.fn(),
    }
    const response = await translationWorker.fetch(new Request('https://api.capgo.app/translation/messages', {
      body: JSON.stringify({ targetLanguage: 'fr' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    }), {
      DB_TRANSLATIONS: db,
      TRANSLATION_MESSAGES_QUEUE: queue,
    } as any)
    const payload = await response.json() as { checksum: string, messages: Record<string, string>, status: string }

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(payload.status).toBe('ready')
    expect(payload.checksum).toBe('previous-checksum')
    expect(queue.send).toHaveBeenCalledTimes(1)
  })

  it('queues the first translation and tells the frontend to retry later', async () => {
    stubWorkerCache()
    const db = createTranslationStoreMock(null)
    const queue = {
      send: vi.fn(),
    }
    const response = await translationWorker.fetch(new Request('https://api.capgo.app/translation/messages', {
      body: JSON.stringify({ targetLanguage: 'fr' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    }), {
      DB_TRANSLATIONS: db,
      TRANSLATION_MESSAGES_QUEUE: queue,
    } as any)
    const payload = await response.json() as { status: string }

    expect(response.status).toBe(202)
    expect(payload.status).toBe('pending')
    expect(queue.send).toHaveBeenCalledTimes(1)
  })

  it('rejects supported aliases outside the public generation allow-list before queueing', async () => {
    const queue = {
      send: vi.fn(),
    }
    const response = await translationWorker.fetch(new Request('https://api.capgo.app/translation/messages', {
      body: JSON.stringify({ targetLanguage: 'pt-br' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    }), {
      TRANSLATION_MESSAGES_QUEUE: queue,
    } as any)
    const payload = await response.json() as { error: string, message: string }

    expect(response.status).toBe(400)
    expect(payload.error).toBe('unsupported_translation_language')
    expect(payload.message).toBe('Target language is not enabled')
    expect(queue.send).not.toHaveBeenCalled()
  })

  it('ignores queued translations outside the generation allow-list before AI work', async () => {
    const ai = {
      run: vi.fn(),
    }
    const message = {
      ack: vi.fn(),
      body: {
        batchIndex: 0,
        checksum: 'checksum',
        model: 'model',
        targetLanguage: 'pt-br',
      },
      retry: vi.fn(),
    }

    await translationWorker.queue({ messages: [message] } as any, { AI: ai } as any, {} as any)

    expect(ai.run).not.toHaveBeenCalled()
    expect(message.ack).toHaveBeenCalledTimes(1)
    expect(message.retry).not.toHaveBeenCalled()
  })
  it('only sends strings missing from translation memory to Workers AI', async () => {
    const changedKeys = ['account', 'password']
    const memory = await rememberAllMessagesExcept(changedKeys)
    const ai = {
      run: vi.fn(async () => ({ response: JSON.stringify({ translations: { account: 'Compte', password: 'Mot de passe' } }) })),
    }

    const { queue, writes } = await runQueueStep(memory, ai)

    expect(ai.run).toHaveBeenCalledTimes(1)
    const request = (ai.run.mock.calls[0] as unknown[])[1] as { messages: Array<{ content: string }> }
    expect(Object.keys(JSON.parse(request.messages[1].content).messages).sort()).toEqual(changedKeys)
    const catalog = readyCatalogWrite(writes)
    expect(catalog?.account).toBe('Compte')
    expect(catalog?.password).toBe('Mot de passe')
    expect(catalog?.dashboard).toBe('fr:dashboard')
    expect(Object.keys(catalog ?? {}).length).toBe(Object.keys(sourceMessages).filter(key => key !== '$schema').length)
    const remembered = writes.filter(item => item.sql.includes('INSERT INTO translation_memory'))
    expect(remembered.map(item => item.params[2]).sort()).toEqual(['Compte', 'Mot de passe'])
    expect(queue.send).not.toHaveBeenCalled()
  })

  it('finishes a catalog without Workers AI when every string is in translation memory', async () => {
    const ai = { run: vi.fn() }

    const { writes } = await runQueueStep(await rememberAllMessagesExcept([]), ai)

    expect(ai.run).not.toHaveBeenCalled()
    expect(readyCatalogWrite(writes)?.dashboard).toBe('fr:dashboard')
  })

  it('keeps missing answers pending while remembering explicit unchanged answers', async () => {
    const memory = await rememberAllMessagesExcept(['account', 'password'])
    const ai = {
      run: vi.fn(async () => ({ response: JSON.stringify({ translations: { password: 'Password' } }) })),
    }

    const { queue, writes } = await runQueueStep(memory, ai)

    // A missing answer is neither completed nor remembered; a valid answer equal
    // to the source (a name kept in English) is.
    expect(readyCatalogWrite(writes)).toBeNull()
    expect(queue.send).toHaveBeenCalledWith(expect.objectContaining({ batchIndex: 1 }), { contentType: 'json' })
    const remembered = writes.filter(item => item.sql.includes('INSERT INTO translation_memory'))
    expect(remembered.map(item => item.params[2])).toEqual(['Password'])
  })

  it.concurrent('changes the catalog checksum when the translation or review model changes', async () => {
    const checksum = await __translationWorkerTestUtils__.currentSourceChecksum({})

    expect(checksum).toBe(await __translationWorkerTestUtils__.currentSourceChecksum({}))
    expect(checksum).not.toBe(await __translationWorkerTestUtils__.currentSourceChecksum({ TRANSLATION_REVIEW_MODEL: 'none' }))
    expect(checksum).not.toBe(await __translationWorkerTestUtils__.currentSourceChecksum({ TRANSLATION_MODEL: '@cf/custom/model' }))
  })

  it.concurrent('keys translation memory by text and context', async () => {
    const hash = await __translationWorkerTestUtils__.translationMemoryHash('Save', 'button')

    expect(hash).toBe(await __translationWorkerTestUtils__.translationMemoryHash('Save', 'button'))
    expect(hash).not.toBe(await __translationWorkerTestUtils__.translationMemoryHash('Save', 'page title'))
    expect(hash).not.toBe(await __translationWorkerTestUtils__.translationMemoryHash('Save changes', 'button'))
  })

  it.concurrent('builds Cache API keys on canonical plugin.eu.capgo.app and never .capgo.local', () => {
    const req = __translationWorkerTestUtils__.buildTranslationCacheRequest('abc123', 'fr')
    const url = new URL(req.url)

    expect(url.origin).toBe('https://plugin.eu.capgo.app')
    expect(url.hostname).toBe('plugin.eu.capgo.app')
    expect(url.hostname).not.toContain('.capgo.local')
    expect(url.pathname).toBe('/translation/messages-cache')
    expect(url.searchParams.get('checksum')).toBe('abc123')
    expect(url.searchParams.get('lang')).toBe('fr')
  })

  it.concurrent('maintains exact output parity for escapeVueI18nAtSigns including fast-path and edge cases', () => {
    const referenceEscape = (message: string) => {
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

    const edgeCases = [
      '',
      'Plain text without at sign',
      '@',
      '@@',
      '{\'@\'}',
      '{\'@\'}@{\'@\'}',
      '@leading and trailing@',
      'contact support@capgo.app or {\'@\'}handle',
      '{@}',
      '{\'@\'',
    ]
    for (const sample of edgeCases)
      expect(__translationWorkerTestUtils__.escapeVueI18nAtSigns(sample)).toBe(referenceEscape(sample))

    for (const [key, value] of Object.entries(sourceMessages as Record<string, unknown>)) {
      if (key === '$schema' || typeof value !== 'string')
        continue
      expect(__translationWorkerTestUtils__.escapeVueI18nAtSigns(value)).toBe(referenceEscape(value))
    }
  })

  it('streams escaped Cache API hits directly without re-parsing and warms the in-isolate cache', async () => {
    const checksum = await __translationWorkerTestUtils__.currentSourceChecksum({})
    const rawPayload = JSON.stringify({
      checksum,
      messages: { 'account': 'Compte', 'discord-username-help': 'Sans le signe {\'@\'}.' },
      model: 'model',
      status: 'ready',
    })
    const cachedResponse = new Response(rawPayload, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        [__translationWorkerTestUtils__.TRANSLATION_ESCAPED_HEADER]: '1',
      },
    })
    const cache = stubWorkerCache(cachedResponse)
    const parseSpy = vi.spyOn(JSON, 'parse')
    const waitUntilPromises: Promise<unknown>[] = []
    const ctx = { waitUntil: vi.fn((promise: Promise<unknown>) => waitUntilPromises.push(promise)) } as any

    try {
      const response = await translationWorker.fetch(new Request('https://api.capgo.app/translation/messages', {
        body: JSON.stringify({ targetLanguage: 'fr' }),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      }), {} as any, ctx)

      expect(response.status).toBe(200)
      expect(await response.text()).toBe(rawPayload)
      // Cached response body must not be re-parsed on pass-through hit.
      expect(parseSpy).not.toHaveBeenCalledWith(rawPayload)
      // Cache API lookup must use the canonical plugin.eu.capgo.app host.
      const matchedReq = (cache.match.mock.calls[0] as unknown as [Request])[0]
      expect(new URL(matchedReq.url).origin).toBe('https://plugin.eu.capgo.app')

      await Promise.all(waitUntilPromises)

      // Second request in the same isolate hits the in-isolate LRU cache without calling caches.default.match again.
      const secondResponse = await translationWorker.fetch(new Request('https://api.capgo.app/translation/messages', {
        body: JSON.stringify({ targetLanguage: 'fr' }),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
      }), {} as any, ctx)

      expect(secondResponse.status).toBe(200)
      expect(await secondResponse.text()).toBe(rawPayload)
      expect(cache.match).toHaveBeenCalledTimes(1)
    }
    finally {
      parseSpy.mockRestore()
    }
  })

  it('bounds the in-isolate ready cache to 16 LRU entries and invalidates on checksum change', async () => {
    __translationWorkerTestUtils__.clearInIsolateReadyTranslationCache()
    const maxEntries = __translationWorkerTestUtils__.MAX_IN_ISOLATE_READY_CACHE_ENTRIES
    expect(maxEntries).toBe(16)

    for (let index = 0; index < maxEntries; index += 1)
      __translationWorkerTestUtils__.setInIsolateReadyTranslationJson(`checksum-${index}`, 'fr', `{"i":${index}}`)

    // Touch checksum-0 so checksum-1 becomes the least recently used entry.
    expect(__translationWorkerTestUtils__.getInIsolateReadyTranslationJson('checksum-0', 'fr')).toBe('{"i":0}')

    // Inserting a 17th entry evicts checksum-1 (LRU), preserving checksum-0.
    __translationWorkerTestUtils__.setInIsolateReadyTranslationJson('checksum-16', 'fr', '{"i":16}')
    expect(__translationWorkerTestUtils__.getInIsolateReadyTranslationJson('checksum-1', 'fr')).toBeNull()
    expect(__translationWorkerTestUtils__.getInIsolateReadyTranslationJson('checksum-0', 'fr')).toBe('{"i":0}')
    expect(__translationWorkerTestUtils__.getInIsolateReadyTranslationJson('checksum-16', 'fr')).toBe('{"i":16}')

    // Checksum change automatically misses the old in-isolate entry.
    const cache = stubWorkerCache()
    const checksumDefault = await __translationWorkerTestUtils__.currentSourceChecksum({})
    const checksumCustom = await __translationWorkerTestUtils__.currentSourceChecksum({ TRANSLATION_MODEL: '@cf/custom/model' })
    expect(checksumCustom).not.toBe(checksumDefault)

    __translationWorkerTestUtils__.setInIsolateReadyTranslationJson(checksumDefault, 'fr', JSON.stringify({
      checksum: checksumDefault,
      messages: { account: 'Compte' },
      model: 'default-model',
      status: 'ready',
    }))

    // Default model hits in-isolate cache without touching Cache API or D1.
    const warmHit = await translationWorker.fetch(new Request('https://api.capgo.app/translation/messages', {
      body: JSON.stringify({ targetLanguage: 'fr' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    }), {} as any)
    expect(warmHit.status).toBe(200)
    expect((await warmHit.json() as { checksum: string }).checksum).toBe(checksumDefault)
    expect(cache.match).not.toHaveBeenCalled()

    // Different model checksum misses in-isolate cache and falls through to Cache API + D1.
    const db = createTranslationStoreMock(null)
    const queue = { send: vi.fn() }
    const changedModelResponse = await translationWorker.fetch(new Request('https://api.capgo.app/translation/messages', {
      body: JSON.stringify({ targetLanguage: 'fr' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    }), {
      DB_TRANSLATIONS: db,
      TRANSLATION_MESSAGES_QUEUE: queue,
      TRANSLATION_MODEL: '@cf/custom/model',
    } as any)
    expect(changedModelResponse.status).toBe(202)
    expect(cache.match).toHaveBeenCalledTimes(1)
  })

  it('cancels cached response bodies cleanly in queue batch boolean checks without parsing JSON', async () => {
    const checksum = await __translationWorkerTestUtils__.currentSourceChecksum({ TRANSLATION_REVIEW_MODEL: 'none' })
    const cancelSpy = vi.fn(async () => undefined)
    const jsonSpy = vi.fn(async () => {
      throw new Error('queue boolean check must not parse cached JSON')
    })
    const cachedResponse = {
      body: { cancel: cancelSpy },
      headers: new Headers({ [__translationWorkerTestUtils__.TRANSLATION_ESCAPED_HEADER]: '1' }),
      json: jsonSpy,
      status: 200,
    } as unknown as Response
    const cache = stubWorkerCache(cachedResponse)
    const ai = { run: vi.fn() }
    const db = { prepare: vi.fn() }
    const message = {
      ack: vi.fn(),
      attempts: 1,
      body: {
        batchIndex: 0,
        checksum,
        model: 'draft-model',
        targetLanguage: 'fr',
      },
      retry: vi.fn(),
    }

    await translationWorker.queue({ messages: [message] } as any, {
      AI: ai,
      DB_TRANSLATIONS: db,
      TRANSLATION_REVIEW_MODEL: 'none',
    } as any, {} as any)

    expect(message.ack).toHaveBeenCalledTimes(1)
    expect(cancelSpy).toHaveBeenCalledTimes(1)
    expect(jsonSpy).not.toHaveBeenCalled()
    expect(db.prepare).not.toHaveBeenCalled()
    expect(ai.run).not.toHaveBeenCalled()
    const matchedReq = (cache.match.mock.calls[0] as unknown as [Request])[0]
    expect(new URL(matchedReq.url).origin).toBe('https://plugin.eu.capgo.app')
  })

  it('probes PK first and runs cache.put, touch, and expired cleanup via ctx.waitUntil', async () => {
    const cache = stubWorkerCache()
    __translationWorkerTestUtils__.resetTranslationCleanupStateForTest()
    const checksum = await __translationWorkerTestUtils__.currentSourceChecksum({})
    const staleReadyAt = Math.floor(Date.now() / 1000) - 600
    const executedSql: string[] = []
    let releaseCleanup!: () => void
    const cleanupGate = new Promise<void>((resolve) => {
      releaseCleanup = resolve
    })
    let releaseTouch!: () => void
    const touchGate = new Promise<void>((resolve) => {
      releaseTouch = resolve
    })
    let releaseCachePut!: () => void
    const cachePutGate = new Promise<void>((resolve) => {
      releaseCachePut = resolve
    })

    cache.put.mockImplementation(async () => {
      await cachePutGate
    })

    const db = {
      prepare: vi.fn((sql: string) => ({
        bind: vi.fn(() => ({
          first: vi.fn(async () => {
            executedSql.push(sql)
            if (sql.includes('AND checksum = ?')) {
              return {
                checksum,
                messages: JSON.stringify({ 'account': 'Compte', 'discord-username-help': 'Sans @' }),
                model: 'model',
                next_batch_index: 1,
                status: 'ready',
                target_language: 'fr',
                updated_at: staleReadyAt,
              }
            }
            return null
          }),
          run: vi.fn(async () => {
            executedSql.push(sql)
            if (sql.includes('UPDATE translation_messages_cache'))
              await touchGate
            return { meta: { changes: 1 } }
          }),
        })),
        run: vi.fn(async () => {
          executedSql.push(sql)
          if (sql.includes('DELETE FROM translation_messages_cache'))
            await cleanupGate
          return { meta: { changes: 1 } }
        }),
      })),
    }

    const waitUntilPromises: Promise<unknown>[] = []
    const ctx = {
      waitUntil: vi.fn((promise: Promise<unknown>) => {
        waitUntilPromises.push(promise)
      }),
    } as any

    // Response resolves immediately even while cleanup, touch, and cache.put are still pending!
    const response = await translationWorker.fetch(new Request('https://api.capgo.app/translation/messages', {
      body: JSON.stringify({ targetLanguage: 'fr' }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    }), {
      DB_TRANSLATIONS: db,
    } as any, ctx)

    expect(response.status).toBe(200)
    const payload = await response.json() as { checksum: string, messages: Record<string, string> }
    expect(payload.checksum).toBe(checksum)
    expect(payload.messages['discord-username-help']).toBe('Sans {\'@\'}')

    // PK query hit directly — never fell back to ORDER BY updated_at DESC scan.
    expect(executedSql.some(sql => sql.includes('AND checksum = ?'))).toBe(true)
    expect(executedSql.some(sql => sql.includes('ORDER BY updated_at DESC'))).toBe(false)
    // Cleanup, touch, and cache.put were all scheduled via ctx.waitUntil without blocking fetch.
    expect(ctx.waitUntil).toHaveBeenCalledTimes(3)

    releaseCleanup()
    releaseTouch()
    releaseCachePut()
    await Promise.all(waitUntilPromises)

    expect(cache.put).toHaveBeenCalledTimes(1)
    const [putRequest, putResponse] = cache.put.mock.calls[0] as unknown as [Request, Response]
    expect(new URL(putRequest.url).origin).toBe('https://plugin.eu.capgo.app')
    expect(putResponse.headers.get(__translationWorkerTestUtils__.TRANSLATION_ESCAPED_HEADER)).toBe('1')
    expect(executedSql.some(sql => sql.includes('DELETE FROM translation_messages_cache'))).toBe(true)
    expect(executedSql.some(sql => sql.includes('UPDATE translation_messages_cache'))).toBe(true)
  })
})
