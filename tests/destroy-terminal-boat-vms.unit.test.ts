import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { destroyTerminalVms } from '../scripts/destroy_terminal_boat_vms.ts'

const KEY = 'boat_test_key'
const vm = (id: string, labels: unknown = { app: 'capgo-terminal' }) => ({ id, state: 'ready', labels })
const page = (sandboxes: unknown, pageInfo: unknown = { hasMore: false, nextCursor: null, limit: 200 }) =>
  ({ ok: true, type: 'sandbox.list', sandboxes, pageInfo })

function setup(pages: unknown[], deleteStatus: (id: string) => number = () => 202) {
  const lines: string[] = []
  let next = 0
  const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
    if (init?.method === 'DELETE')
      return new Response(null, { status: deleteStatus(String(url).split('/').pop()!) })
    const answer = pages[next++]
    return answer instanceof Response ? answer : Response.json(answer)
  })
  const run = (destroy?: string, apiKey: string | undefined = KEY) =>
    destroyTerminalVms({ apiKey, destroy, fetchImpl, log: line => lines.push(line) })
  const deleted = () => fetchImpl.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([url]) => String(url).split('/').pop())
  return { run, deleted, lines, fetchImpl }
}

describe('destroy capgo-terminal Boat VMs', () => {
  it.each([undefined, '', 'false', 'TRUE', '1', 'yes', ' true'])('only lists when destroy is %j', async (destroy) => {
    const { run, deleted, lines, fetchImpl } = setup([page([vm('bx_aaaaaaaa'), vm('bx_bbbbbbbb')])])
    await run(destroy)
    expect(deleted()).toEqual([])
    expect(lines).toEqual(['2 VM(s) with app=capgo-terminal', 'bx_aaaaaaaa', 'bx_bbbbbbbb', 'Dry run: nothing was destroyed'])
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(url).toBe('https://boat.dev/api/v1/sandboxes?limit=200&label=app%3Dcapgo-terminal')
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', headers: { Authorization: `Bearer ${KEY}` } })
  })

  it('reads every page with the filter, then destroys only the listed VMs', async () => {
    const { run, deleted, lines, fetchImpl } = setup([
      page([vm('bx_aaaaaaaa')], { hasMore: true, nextCursor: 'c&1', limit: 200 }),
      page([vm('bx_bbbbbbbb')]),
    ], id => id === 'bx_bbbbbbbb' ? 404 : 202)
    await run('true')
    expect(fetchImpl.mock.calls.map(([, init]) => init!.method)).toEqual(['GET', 'GET', 'DELETE', 'DELETE'])
    expect(fetchImpl.mock.calls[1]![0]).toBe('https://boat.dev/api/v1/sandboxes?limit=200&label=app%3Dcapgo-terminal&cursor=c%261')
    expect(deleted()).toEqual(['bx_aaaaaaaa', 'bx_bbbbbbbb'])
    expect(fetchImpl.mock.calls[2]![1]!.headers).toMatchObject({ 'X-Ascii-Confirm-Delete': 'bx_aaaaaaaa' })
    expect(lines.join('\n')).not.toContain(KEY)
  })

  it('succeeds with nothing to destroy', async () => {
    const { run, deleted } = setup([page([])])
    await expect(run('true')).resolves.toEqual([])
    expect(deleted()).toEqual([])
  })

  const more = { hasMore: true, nextCursor: 'c1', limit: 200 }
  it.each<[string, unknown[]]>([
    ['an HTTP error', [Response.json(page([]), { status: 500 })]],
    ['a body that is not JSON', [new Response('<html>')]],
    ['an array', [[]]],
    ['ok other than true', [{ ...page([]), ok: false }]],
    ['another envelope type', [{ ...page([]), type: 'sandbox.error' }]],
    ['sandboxes that is not a list', [page({})]],
    ['no pageInfo', [{ ok: true, type: 'sandbox.list', sandboxes: [] }]],
    ['hasMore that is not a boolean', [page([], { hasMore: 'false', nextCursor: null })]],
    ['hasMore without a cursor', [page([], { hasMore: true, nextCursor: null })]],
    ['a repeated cursor', [page([], more), page([], more)]],
    ['an invalid id', [page([vm('../account')])]],
    ['a VM listed twice', [page([vm('bx_aaaaaaaa'), vm('bx_aaaaaaaa')])]],
    ['a foreign label', [page([vm('bx_aaaaaaaa'), vm('bx_bbbbbbbb', { app: 'other' })])]],
    ['no labels', [page([vm('bx_aaaaaaaa', null)])]],
    ['a foreign label on a later page', [page([vm('bx_aaaaaaaa')], more), page([vm('bx_bbbbbbbb', {})])]],
    ['an error on a later page', [page([vm('bx_aaaaaaaa')], more), new Response(null, { status: 502 })]],
  ])('destroys nothing after %s', async (_name, pages) => {
    const { run, deleted } = setup(pages)
    await expect(run('true')).rejects.toThrow(/Boat/)
    expect(deleted()).toEqual([])
  })

  it.each(['', '  ', 'bad\nkey'])('calls nothing with the API key %j and does not print it', async (apiKey) => {
    const { run, fetchImpl } = setup([])
    const error = await run('true', apiKey).catch(e => e)
    expect(error.message).toMatch(/^BOAT_API_KEY (?:is not set|has invalid characters)$/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it.each([401, 409, 500, 200])('fails when a delete answers %i, after trying the others', async (status) => {
    const { run, deleted } = setup([page([vm('bx_aaaaaaaa'), vm('bx_bbbbbbbb')])], id => id === 'bx_aaaaaaaa' ? status : 202)
    await expect(run('true')).rejects.toThrow('1 of 2 VM(s) were not destroyed')
    expect(deleted()).toEqual(['bx_aaaaaaaa', 'bx_bbbbbbbb'])
  })

  it('the workflow is manual, read only, off by default and passes values through env', () => {
    const workflow = readFileSync(new URL('../.github/workflows/destroy_terminal_boat_vms.yml', import.meta.url), 'utf8')
    expect(workflow).toMatch(/\non:\n {2}workflow_dispatch:\n {4}inputs:\n {6}destroy:\n[^]*?type: boolean\n {8}default: false\n\npermissions:\n {2}contents: read\n\n/)
    expect(workflow).toContain('DESTROY: ${{ inputs.destroy }}')
    expect(workflow.match(/^\s+run: .*$/gm)!.join('\n')).not.toContain('${{')
  })
})
