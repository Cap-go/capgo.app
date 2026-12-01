import type { Context } from 'hono'
import { parseSnippetFileKey, snippetFileAppTag, snippetFileTag } from '../files/snippet_file_cache.ts'
import { purgeUpdatesCacheTags } from '../triggers/updates_cache_purge.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'

/**
 * Evicts the snippet's cached delta file reads (files/snippet_file_cache.ts)
 * from every data center once their R2 objects are gone. Purge by tag in each
 * plugin zone, with the updates cache purge token. Best effort: a failure is
 * logged and the snippet's 7-day refill (FILE_CACHE_MAX_AGE_MS) is the
 * backstop. Keys the snippet never caches are skipped.
 */
export async function purgeSnippetFileCache(c: Context, keys: readonly string[]) {
  const tags = [...new Set(keys.filter(key => parseSnippetFileKey(key)).map(snippetFileTag))]
  if (tags.length === 0)
    return
  await purgeSnippetTags(c, tags, { files: tags.length })
}

/** Evicts every cached delta file read of a deleted app. */
export async function purgeSnippetAppFiles(c: Context, ownerOrg: string, appId: string) {
  await purgeSnippetTags(c, [snippetFileAppTag(ownerOrg, appId)], { appId })
}

async function purgeSnippetTags(c: Context, tags: string[], context: Record<string, unknown>) {
  try {
    const result = await purgeUpdatesCacheTags(c, tags)
    if (!result.configured)
      cloudlog({ requestId: c.get('requestId'), message: 'snippet file cache purge skipped (not configured)', ...context })
    else if (result.failed > 0)
      cloudlogErr({ requestId: c.get('requestId'), message: 'snippet file cache purge failed', failed: result.failed, calls: result.calls, ...context })
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'snippet file cache purge error', error: serializeError(error), ...context })
  }
}
