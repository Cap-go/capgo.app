import { describe, expect, it } from 'vitest'
import { assertApiKeyScopeExclusive, assertTerminalApiKeyPolicy } from '../cloudflare_workers/terminal/lib/apikey.ts'
import { TERMINAL_IDLE_MS, TERMINAL_MAX_SESSION_MINUTES } from '../cloudflare_workers/terminal/lib/constants.ts'
import {
  extractApiKey,
  parseSessionRoute,
} from '../cloudflare_workers/terminal/lib/http.ts'
import {
  assertSafeCommand,
  nextSessionAlarmAtMs,
  resolveWorkspacePath,
  sessionAlarmAtMs,
  shouldTeardownByAlarm,
  teardownReasonAtAlarm,
} from '../cloudflare_workers/terminal/lib/security.ts'
import {
  requestHasClientMcpHeaders,
  stripClientMcpHeaders,
  wsConnectAuth,
} from '../cloudflare_workers/terminal/lib/ws.ts'

describe('terminal security', () => {
  it('denies privileged commands', () => {
    expect(() => assertSafeCommand('sudo rm -rf /')).toThrow('command_denied')
    expect(() => assertSafeCommand('echo ok')).not.toThrow()
  })

  it('denies privilege tools only in command position', () => {
    for (const denied of ['sudo', 'sudo id', 'echo ok && sudo id', 'true; su -', 'ls | doas sh', '/usr/bin/sudo id', 'FOO=1 sudo id', 'echo $(sudo id)', 'echo `mount`', 'cd src\nmount /dev/sda /mnt'])
      expect(() => assertSafeCommand(denied), denied).toThrow('command_denied')
    for (const allowed of ['grep -rn mount src', 'npm run mount', 'echo sudo', 'cat docs/su.md', 'git log --grep=chroot', 'sudoku --help'])
      expect(() => assertSafeCommand(allowed), allowed).not.toThrow()
  })

  it('treats text after a closing backtick as arguments and still checks substitutions', () => {
    for (const allowed of ['echo "`printf ok` sudo id"', 'echo `printf ok` sudo', 'echo "$(printf ok) sudo id"'])
      expect(() => assertSafeCommand(allowed), allowed).not.toThrow()
    for (const denied of ['echo "`true; sudo id`"', 'echo "$(true; sudo id)"', 'echo `printf ok`; sudo id'])
      expect(() => assertSafeCommand(denied), denied).toThrow('command_denied')
  })

  it('locks paths to workspace', () => {
    expect(resolveWorkspacePath('src/main.ts')).toBe('/workspace/project/src/main.ts')
    expect(() => resolveWorkspacePath('../etc/passwd')).toThrow('path_outside_workspace')
    expect(resolveWorkspacePath('src/foo..bar.ts')).toBe('/workspace/project/src/foo..bar.ts')
    expect(() => resolveWorkspacePath('src/../etc/passwd')).toThrow('path_outside_workspace')
  })

  it('fires alarm teardown at max duration', () => {
    const started = 1_000
    const alarmAt = sessionAlarmAtMs(started, 60)
    expect(alarmAt).toBe(3_601_000)
    expect(shouldTeardownByAlarm(alarmAt, alarmAt)).toBe(true)
    expect(shouldTeardownByAlarm(alarmAt - 1, alarmAt)).toBe(false)
  })

  it('parses api keys from authorization header', () => {
    const bearer = new Request('https://api.capgo.app/terminal/health', {
      headers: { authorization: 'Bearer capg_test_key' },
    })
  expect(extractApiKey(bearer)).toBe('capg_test_key')
    const emptyBearer = new Request('https://api.capgo.app/terminal/health', {
      headers: { authorization: 'Bearer', capgkey: 'from_header' },
    })
    expect(extractApiKey(emptyBearer)).toBe('from_header')
  })

  it('rejects websocket paths with extra segments', () => {
    const key = 'org:com.app:session'
    expect(parseSessionRoute(`/terminal/ws/${encodeURIComponent(key)}`, '/terminal/ws/')).toBe(key)
    expect(parseSessionRoute(`/terminal/ws/${encodeURIComponent(key)}/extra`, '/terminal/ws/')).toBeNull()
  })

  it('schedules idle teardown before max duration', () => {
    const started = 10_000
    const now = started + 1_000
    const alarmAt = nextSessionAlarmAtMs(started, TERMINAL_MAX_SESSION_MINUTES, TERMINAL_IDLE_MS, now)
    expect(alarmAt).toBe(now + TERMINAL_IDLE_MS)
    expect(teardownReasonAtAlarm(started, TERMINAL_MAX_SESSION_MINUTES, alarmAt)).toBe('idle_timeout')
  })

  it('requires write or all on an app-scoped key', () => {
    expect(() => assertTerminalApiKeyPolicy(true, true)).not.toThrow()
    expect(() => assertTerminalApiKeyPolicy(false, true)).toThrow('apikey_app_forbidden')
    expect(() => assertTerminalApiKeyPolicy(true, false)).toThrow('apikey_not_app_scoped')
  })

  it('rejects api keys bound to org and app', () => {
    expect(() => assertApiKeyScopeExclusive(true, true)).toThrow('apikey_ambiguous_scope')
    expect(() => assertApiKeyScopeExclusive(true, false)).not.toThrow()
  })

  it('ws auth accepts only ws_token', () => {
    const url = new URL('https://api.capgo.app/terminal/ws/org%3Aapp%3As?ws_token=tok')
    expect(wsConnectAuth(new Request(url, { headers: { upgrade: 'websocket' } }), url).kind).toBe('ok')
    expect(wsConnectAuth(new Request(url, { headers: { authorization: 'Bearer k' } }), url).kind).toBe('reject_apikey')
    expect(wsConnectAuth(new Request('https://api.capgo.app/terminal/ws/x'), new URL('https://api.capgo.app/terminal/ws/x')).kind).toBe('unauthorized')
  })

  it('strips client-forged cf-mcp headers before ws upgrade', () => {
    const req = new Request('https://api.capgo.app/terminal/ws/k', {
      headers: {
        'cf-mcp-method': 'POST',
        'cf-mcp-message': 'e30=',
      },
    })
    expect(requestHasClientMcpHeaders(req)).toBe(true)
    const stripped = stripClientMcpHeaders(req)
    expect(stripped.headers.has('cf-mcp-method')).toBe(false)
    expect(stripped.headers.has('cf-mcp-message')).toBe(false)
  })
})