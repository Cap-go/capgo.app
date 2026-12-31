/**
 * Lists the cloud terminal's Boat VMs and, only with DESTROY=true, deletes them. Run by
 * .github/workflows/destroy_terminal_boat_vms.yml; see docs/terminal-git-sync-deploy-gates.md.
 *
 * Fails closed: every page is fetched and checked before the first delete, and anything
 * unexpected throws. Errors never contain a response body, a header or the API key.
 */
import process from 'node:process'
import { boatApiBaseUrl, isValidBoatSandboxId } from '../cloudflare_workers/terminal/lib/boat.ts'

const LABEL_KEY = 'app'
const LABEL_VALUE = 'capgo-terminal'
const REQUEST_TIMEOUT_MS = 30_000

export interface DestroyOptions {
  apiKey: string | undefined
  /** Raw workflow input. Only the exact string `true` destroys. */
  destroy: string | undefined
  fetchImpl?: typeof fetch
  log?: (line: string) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validApiKey(raw: string | undefined): string {
  const key = raw?.trim() ?? ''
  if (!key)
    throw new Error('BOAT_API_KEY is not set')
  // Checked here because fetch would put an invalid header value in its error message.
  if (!/^[\x21-\x7E]+$/.test(key))
    throw new Error('BOAT_API_KEY has invalid characters')
  return key
}

function boatFetch(fetchImpl: typeof fetch, apiKey: string, method: string, path: string, headers: Record<string, string> = {}) {
  return fetchImpl(`${boatApiBaseUrl({})}${path}`, {
    method,
    headers: { ...headers, Authorization: `Bearer ${apiKey}` },
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
}

/** Checks one list response. Returns its VM ids and the next cursor, or null on the last page. */
function parsePage(body: unknown): { ids: string[], nextCursor: string | null } {
  if (!isRecord(body) || body.ok !== true || body.type !== 'sandbox.list' || !Array.isArray(body.sandboxes) || !isRecord(body.pageInfo))
    throw new Error('Unexpected Boat list response')
  const { hasMore, nextCursor } = body.pageInfo
  if (typeof hasMore !== 'boolean' || (hasMore && (typeof nextCursor !== 'string' || !nextCursor)))
    throw new Error('Unexpected Boat list pagination')
  const ids = body.sandboxes.map((sandbox: unknown) => {
    if (!isRecord(sandbox) || !isValidBoatSandboxId(sandbox.id))
      throw new Error('Boat listed a VM with an invalid id')
    if (!isRecord(sandbox.labels) || sandbox.labels[LABEL_KEY] !== LABEL_VALUE)
      throw new Error(`Boat listed ${sandbox.id} without the label ${LABEL_KEY}=${LABEL_VALUE}: the filter was not applied`)
    return sandbox.id
  })
  return { ids, nextCursor: hasMore ? nextCursor as string : null }
}

async function listTerminalVms(fetchImpl: typeof fetch, apiKey: string): Promise<string[]> {
  const ids = new Set<string>()
  const cursors = new Set<string>()
  let cursor: string | null = null
  do {
    const query = new URLSearchParams({ limit: '200', label: `${LABEL_KEY}=${LABEL_VALUE}` })
    if (cursor !== null)
      query.set('cursor', cursor)
    // Boat answers 400 to a query parameter it does not know, so a dropped filter stops here.
    const response = await boatFetch(fetchImpl, apiKey, 'GET', `/sandboxes?${query}`)
    if (response.status !== 200)
      throw new Error(`Boat list failed with HTTP ${response.status}`)
    const page = parsePage(await response.json().catch(() => undefined))
    for (const id of page.ids) {
      if (ids.has(id))
        throw new Error(`Boat listed ${id} twice`)
      ids.add(id)
    }
    cursor = page.nextCursor
    if (cursor !== null) {
      if (cursors.has(cursor))
        throw new Error('Boat repeated a pagination cursor')
      cursors.add(cursor)
    }
  } while (cursor !== null)
  return [...ids]
}

export async function destroyTerminalVms(options: DestroyOptions): Promise<string[]> {
  const { fetchImpl = fetch, log = console.log } = options
  const apiKey = validApiKey(options.apiKey)
  const ids = await listTerminalVms(fetchImpl, apiKey)
  log(`${ids.length} VM(s) with ${LABEL_KEY}=${LABEL_VALUE}`)
  for (const id of ids)
    log(id)
  if (options.destroy !== 'true') {
    log('Dry run: nothing was destroyed')
    return ids
  }
  const failed: string[] = []
  for (const id of ids) {
    // 202: accepted, Boat deletes in the background. 404: already gone.
    // 409 is a failure here, unlike in deleteBoatSandbox(), which reads it as "delete in progress"
    // so teardown can finish. Boat also answers 409 when it refuses the confirm header, and then
    // the VM still exists. Listing again tells the two apart: a VM being deleted is not listed.
    const status = await boatFetch(fetchImpl, apiKey, 'DELETE', `/sandboxes/${id}`, { 'X-Ascii-Confirm-Delete': id })
      .then(response => response.status, () => 0)
    if (status === 202 || status === 404) {
      log(`${id}: ${status === 202 ? 'delete accepted' : 'already gone'}`)
    }
    else {
      failed.push(id)
      log(`${id}: delete failed (${status ? `HTTP ${status}` : 'no response'})`)
    }
  }
  if (failed.length > 0)
    throw new Error(`${failed.length} of ${ids.length} VM(s) were not destroyed`)
  return ids
}

if (import.meta.main) {
  try {
    await destroyTerminalVms({ apiKey: process.env.BOAT_API_KEY, destroy: process.env.DESTROY })
  }
  catch (error) {
    console.error(error instanceof Error ? error.message : 'Unknown error')
    process.exit(1)
  }
}
