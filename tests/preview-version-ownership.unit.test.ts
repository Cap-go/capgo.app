import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({
  closeClient: vi.fn(),
  getPgClient: vi.fn(),
}))

// Keep the real getPgExecutor, so its query logger runs unless the helper turns it off.
vi.mock('../backend/functions/_backend/utils/pg.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/pg.ts')>(),
  closeClient: mocks.closeClient,
  getPgClient: mocks.getPgClient,
}))

const { requirePreviewVersionOwnership } = await import('../backend/functions/_backend/utils/preview_version_ownership.ts')

const CAPGKEY = 'fixture-preview-key'
const context = { get: (name: string) => name === 'capgkey' ? CAPGKEY : undefined } as any
const ownership = vi.fn()
const query = vi.fn(async (text: string, values?: readonly unknown[]) => {
  if (text.includes('set_config'))
    return { rows: [{ headers: values![0] }] }
  if (text.includes('current_app_preview_apikey_rbac_id'))
    return { rows: [{ allowed: await ownership() }] }
  return { rows: [] }
})
const client = mockPgClient(query) as any
let log: ReturnType<typeof vi.spyOn>

describe('requirePreviewVersionOwnership', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ownership.mockResolvedValue(true)
    mocks.getPgClient.mockResolvedValue(client)
    log = vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    log.mockRestore()
  })

  it('sends the key to the database without writing it to the query log', async () => {
    await requirePreviewVersionOwnership(context, 123)

    expect(query).toHaveBeenCalledWith(expect.stringContaining('set_config'), [JSON.stringify({ capgkey: CAPGKEY })])
    expect(JSON.stringify(log.mock.calls)).not.toContain(CAPGKEY)
    expect(mocks.closeClient).toHaveBeenCalledExactlyOnceWith(context, client)
  })

  it('rolls back, closes its own connection and rethrows when the lookup fails', async () => {
    ownership.mockRejectedValue(new Error('lookup failed'))

    await expect(requirePreviewVersionOwnership(context, 123)).rejects.toThrow('lookup failed')
    expect(query.mock.calls.at(-1)![0]).toMatch(/^rollback$/i)
    expect(JSON.stringify(log.mock.calls)).not.toContain(CAPGKEY)
    expect(mocks.closeClient).toHaveBeenCalledExactlyOnceWith(context, client)
  })

  it('leaves a connection passed by the route open', async () => {
    ownership.mockResolvedValue(false)

    await expect(requirePreviewVersionOwnership(context, 123, client)).rejects.toMatchObject({ status: 403 })
    expect(mocks.getPgClient).not.toHaveBeenCalled()
    expect(mocks.closeClient).not.toHaveBeenCalled()
  })
})
