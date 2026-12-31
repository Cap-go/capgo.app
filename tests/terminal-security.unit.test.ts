import { describe, expect, it } from 'vitest'
import { assertApiKeyScopeExclusive, assertTerminalApiKeyPolicy } from '../cloudflare_workers/terminal/lib/apikey.ts'
import { authErrorResponse } from '../cloudflare_workers/terminal/lib/errors.ts'
import { TERMINAL_COMMAND_MAX_BYTES, TERMINAL_IDLE_MS, TERMINAL_MAX_SESSION_MINUTES, TERMINAL_OUTPUT_MAX_BYTES } from '../cloudflare_workers/terminal/lib/constants.ts'
import {
  extractApiKey,
  normalizeTerminalPath,
  parseSessionRoute,
} from '../cloudflare_workers/terminal/lib/http.ts'
import {
  assertSafeCommand,
  buildSessionKey,
  capOutputBytes,
  isCommandWithinSizeLimit,
  isWithinUtf8ByteLimit,
  matchesCommandDenylist,
  nextSessionAlarmAtMs,
  resolveWorkspacePath,
  sessionAlarmAtMs,
  shouldTeardownByAlarm,
  teardownReasonAtAlarm,
  terminalDurableObjectName,
  utf8ByteLength,
} from '../cloudflare_workers/terminal/lib/security.ts'
import {
  requestHasClientMcpHeaders,
  stripClientMcpHeaders,
  wsConnectAuth,
} from '../cloudflare_workers/terminal/lib/ws.ts'
import { terminalMcpSessionHeaderId } from '../cloudflare_workers/terminal/lib/security.ts'

describe('terminal security', () => {
  it('builds stable session keys', () => {
    expect(buildSessionKey('org', 'com.app', 'sess'))
      .toBe('org:com.app:sess')
  })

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

  it('treats separators inside quotes as arguments', () => {
    for (const allowed of ['echo \'notes; sudo id\'', 'echo "notes; sudo id"', 'git commit -m "fix | su -"', 'printf \'a\nmount b\'', 'echo it\\; sudo'])
      expect(() => assertSafeCommand(allowed), allowed).not.toThrow()
    for (const denied of ['echo "$(sudo id)"', 'echo "`sudo id`"', 'echo \'x\'; sudo id', 'echo "x" && mount /mnt'])
      expect(() => assertSafeCommand(denied), denied).toThrow('command_denied')
  })

  it('treats text after a closing backtick as arguments and still checks substitutions', () => {
    for (const allowed of ['echo "`printf ok` sudo id"', 'echo `printf ok` sudo', 'echo "$(printf ok) sudo id"'])
      expect(() => assertSafeCommand(allowed), allowed).not.toThrow()
    for (const denied of ['echo "`true; sudo id`"', 'echo "$(true; sudo id)"', 'echo `printf ok`; sudo id'])
      expect(() => assertSafeCommand(denied), denied).toThrow('command_denied')
  })

  it('rejects long commands and checks long separator runs in linear time', () => {
    expect(() => assertSafeCommand(`echo ${'a'.repeat(TERMINAL_COMMAND_MAX_BYTES)}`)).toThrow('command_too_long')
    // 3 UTF-8 bytes per character: under the limit in UTF-16 code units, over it in bytes.
    const euros = `echo ${'\u20AC'.repeat(TERMINAL_COMMAND_MAX_BYTES / 3)}`
    expect(euros.length).toBeLessThan(TERMINAL_COMMAND_MAX_BYTES)
    expect(() => assertSafeCommand(euros)).toThrow('command_too_long')
    expect(isCommandWithinSizeLimit(euros)).toBe(false)
    expect(isCommandWithinSizeLimit(`echo ${'\u20AC'.repeat(100)}`)).toBe(true)
    // 64 KiB adversarial inputs: linear scanning takes a few ms, the old backtracking pattern took seconds.
    const started = performance.now()
    for (const piece of ['(', ';', '(a=', '(a=/', '(a/'])
      expect(matchesCommandDenylist(piece.repeat(Math.floor(64 * 1024 / piece.length)))).toBe(false)
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('locks paths to workspace', () => {
    expect(resolveWorkspacePath('src/main.ts')).toBe('/workspace/project/src/main.ts')
    expect(() => resolveWorkspacePath('../etc/passwd')).toThrow('path_outside_workspace')
    expect(resolveWorkspacePath('src/foo..bar.ts')).toBe('/workspace/project/src/foo..bar.ts')
    expect(() => resolveWorkspacePath('src/../etc/passwd')).toThrow('path_outside_workspace')
  })

  it('caps streamed output', () => {
    const first = capOutputBytes('abcdef', 0)
    expect(first.total).toBe(6)
    const limit = 256 * 1024
    const second = capOutputBytes('g'.repeat(limit), first.total)
    expect(second.truncated).toBe(true)
    expect(second.total).toBe(limit)
    expect(new TextEncoder().encode(second.text).length).toBe(limit - first.total)
  })

  it('does not expand past the byte cap on multibyte utf-8', () => {
    const limit = 256 * 1024
    const capped = capOutputBytes('é', limit - 1)
    expect(capped.text).toBe('')
    expect(capped.total).toBe(limit - 1)
    expect(capped.truncated).toBe(true)
  })

  it('keeps encoded totals on a utf-8 boundary', () => {
    const limit = 256 * 1024
    const first = capOutputBytes('a'.repeat(limit - 1), 0)
    const second = capOutputBytes('é', first.total)
    expect(second.text).toBe('')
    expect(second.total).toBe(limit - 1)
    expect(first.total + new TextEncoder().encode(second.text).length).toBeLessThanOrEqual(limit)
  })

  it('resets the output cap for each command', () => {
    const limit = 256 * 1024
    const first = capOutputBytes('a'.repeat(limit), 0)
    expect(first.truncated).toBe(false)
    const second = capOutputBytes('bb', 0)
    expect(second.total).toBe(2)
    expect(second.truncated).toBe(false)
  })

  it('truncates 2-byte, 3-byte, 4-byte emoji, BOM, and surrogate sequences at exact UTF-8 boundaries', () => {
    const limit = TERMINAL_OUTPUT_MAX_BYTES
    const encoder = new TextEncoder()

    // 2-byte UTF-8 ('é')
    expect(capOutputBytes('é', limit - 2)).toEqual({ text: 'é', total: limit, truncated: false })
    expect(capOutputBytes('é', limit - 1)).toEqual({ text: '', total: limit - 1, truncated: true })

    // 3-byte UTF-8 ('€', '漢')
    expect(capOutputBytes('€', limit - 3)).toEqual({ text: '€', total: limit, truncated: false })
    expect(capOutputBytes('€', limit - 2)).toEqual({ text: '', total: limit - 2, truncated: true })
    expect(capOutputBytes('漢', limit - 1)).toEqual({ text: '', total: limit - 1, truncated: true })

    // 4-byte UTF-8 emoji ('😀', surrogate pair)
    expect(capOutputBytes('😀', limit - 4)).toEqual({ text: '😀', total: limit, truncated: false })
    expect(capOutputBytes('😀', limit - 3)).toEqual({ text: '', total: limit - 3, truncated: true })
    expect(capOutputBytes('😀', limit - 2)).toEqual({ text: '', total: limit - 2, truncated: true })
    expect(capOutputBytes('😀', limit - 1)).toEqual({ text: '', total: limit - 1, truncated: true })

    // Surrogate pair straddling the room+1 UTF-16 slice boundary
    const room = 10
    for (const prefixLen of [6, 7, 8, 9, 10]) {
      const chunk = `${'a'.repeat(prefixLen)}😀xyz`
      const res = capOutputBytes(chunk, limit - room)
      expect(res.truncated).toBe(true)
      expect(encoder.encode(res.text).length).toBeLessThanOrEqual(room)
      expect(res.total).toBe(limit - room + encoder.encode(res.text).length)
      if (prefixLen <= 6)
        expect(res.text).toBe(`${'a'.repeat(prefixLen)}😀`)
      else
        expect(res.text).toBe('a'.repeat(prefixLen))
    }

    // Unpaired surrogates encode as U+FFFD (3 bytes) on truncation
    const unpairedHigh = capOutputBytes('a\uD800b', limit - 4)
    expect(unpairedHigh).toEqual({ text: 'a\uFFFD', total: limit, truncated: true })
    const unpairedCut = capOutputBytes('a\uD800b', limit - 3)
    expect(unpairedCut).toEqual({ text: 'a', total: limit - 2, truncated: true })
    const highThenPair = capOutputBytes('\uD800😀z', limit - 7)
    expect(highThenPair).toEqual({ text: '\uFFFD😀', total: limit, truncated: true })
    const reversedSurrogates = capOutputBytes('\uDC00\uD800z', limit - 6)
    expect(reversedSurrogates).toEqual({ text: '\uFFFD\uFFFD', total: limit, truncated: true })

    // Leading BOM in truncated chunk preserves exact TextDecoder behavior
    const bomTruncated = capOutputBytes(`\uFEFF${'a'.repeat(10)}`, limit - 5)
    expect(bomTruncated).toEqual({ text: 'aa', total: limit - 3, truncated: true })

    // Large chunk exceeding small remaining room
    const hugeChunk = `${'ab😀'.repeat(200_000)}`
    const hugeRes = capOutputBytes(hugeChunk, limit - 9)
    expect(hugeRes).toEqual({ text: 'ab😀ab', total: limit - 1, truncated: true })
  })

  it('fast-drains chunks once output byte capacity is exhausted', () => {
    const limit = TERMINAL_OUTPUT_MAX_BYTES
    expect(capOutputBytes('ignored output', limit)).toEqual({ text: '', total: limit, truncated: true })
    expect(capOutputBytes('', limit)).toEqual({ text: '', total: limit, truncated: true })
    expect(capOutputBytes('😀'.repeat(100_000), limit)).toEqual({ text: '', total: limit, truncated: true })
    expect(capOutputBytes('over cap', limit + 16)).toEqual({ text: '', total: limit + 16, truncated: true })
  })

  it('matches reference capOutputBytes byte-for-byte across random ASCII, UTF-8, emoji, and surrogate chunks', () => {
    const encoder = new TextEncoder()
    const referenceCapOutputBytes = (chunk: string, bytesSoFar: number) => {
      const next = encoder.encode(chunk)
      const room = TERMINAL_OUTPUT_MAX_BYTES - bytesSoFar
      if (room <= 0)
        return { text: '', total: bytesSoFar, truncated: true }
      if (next.length <= room)
        return { text: chunk, total: bytesSoFar + next.length, truncated: false }
      let end = room
      while (end > 0 && (next[end]! & 0xC0) === 0x80)
        end--
      const text = new TextDecoder().decode(next.slice(0, end))
      const encoded = encoder.encode(text)
      return {
        text,
        total: bytesSoFar + encoded.length,
        truncated: encoded.length < next.length,
      }
    }

    const alphabet = ['a', 'z', '\n', '0', 'é', 'ñ', '€', '漢', '😀', '🚀', '\uFEFF', '\uD800', '\uDC00']
    let seed = 0x12345678
    const nextRand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed
    }
    const randomChunk = (maxAtoms: number) => {
      const count = nextRand() % (maxAtoms + 1)
      let out = ''
      for (let i = 0; i < count; i++)
        out += alphabet[nextRand() % alphabet.length]!
      return out
    }

    const limit = TERMINAL_OUTPUT_MAX_BYTES
    const offsets = [0, limit - 32, limit - 7, limit - 4, limit - 3, limit - 2, limit - 1, limit, limit + 5]
    for (let i = 0; i < 250; i++) {
      const chunk = randomChunk(40)
      const bytesSoFar = offsets[i % offsets.length]!
      expect(capOutputBytes(chunk, bytesSoFar)).toEqual(referenceCapOutputBytes(chunk, bytesSoFar))
    }

    // Multi-chunk streaming parity across the cap boundary
    let actualBytes = limit - 64
    let refBytes = limit - 64
    let actualText = ''
    let refText = ''
    let actualTruncated = false
    let refTruncated = false
    for (let i = 0; i < 40; i++) {
      const chunk = randomChunk(12)
      const a = capOutputBytes(chunk, actualBytes)
      const r = referenceCapOutputBytes(chunk, refBytes)
      expect(a).toEqual(r)
      actualBytes = a.total
      refBytes = r.total
      actualText += a.text
      refText += r.text
      actualTruncated = actualTruncated || a.truncated
      refTruncated = refTruncated || r.truncated
    }
    expect(actualText).toBe(refText)
    expect(actualBytes).toBe(refBytes)
    expect(actualTruncated).toBe(refTruncated)
    expect(actualBytes).toBeLessThanOrEqual(limit)
  })

  it('validates UTF-8 byte limits accurately across fast-accept, exact-check, and fast-reject regions', () => {
    const encoder = new TextEncoder()
    const samples = ['', 'abc', 'ééé', '€€€', '😀🚀', '\uD800', '\uDC00', '\uD800a\uDC00', '\uDC00\uD800']
    for (const s of samples)
      expect(utf8ByteLength(s)).toBe(encoder.encode(s).byteLength)

    expect(isWithinUtf8ByteLimit('', 0)).toBe(true)
    expect(isWithinUtf8ByteLimit('a', 0)).toBe(false)
    // limit = 99: fast-accept up to length 33 (33 * 3 = 99), fast-reject above 99
    expect(isWithinUtf8ByteLimit('€'.repeat(33), 99)).toBe(true)
    expect(isWithinUtf8ByteLimit(`${'€'.repeat(33)}a`, 99)).toBe(false)
    expect(isWithinUtf8ByteLimit('é'.repeat(49), 99)).toBe(true)
    expect(isWithinUtf8ByteLimit(`${'é'.repeat(49)}a`, 99)).toBe(true)
    expect(isWithinUtf8ByteLimit('é'.repeat(50), 99)).toBe(false)
    expect(isWithinUtf8ByteLimit(`${'😀'.repeat(24)}aaa`, 99)).toBe(true)
    expect(isWithinUtf8ByteLimit('😀'.repeat(25), 99)).toBe(false)
    expect(isWithinUtf8ByteLimit('\uD800'.repeat(33), 99)).toBe(true)
    expect(isWithinUtf8ByteLimit(`${'\uD800'.repeat(33)}a`, 99)).toBe(false)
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

  it('normalizes terminal paths with a trailing slash', () => {
    expect(normalizeTerminalPath('/terminal/sessions/')).toBe('/terminal/sessions')
    expect(normalizeTerminalPath('/terminal/health')).toBe('/terminal/health')
  })

  it('schedules idle teardown before max duration', () => {
    const started = 10_000
    const now = started + 1_000
    const alarmAt = nextSessionAlarmAtMs(started, TERMINAL_MAX_SESSION_MINUTES, TERMINAL_IDLE_MS, now)
    expect(alarmAt).toBe(now + TERMINAL_IDLE_MS)
    expect(teardownReasonAtAlarm(started, TERMINAL_MAX_SESSION_MINUTES, alarmAt)).toBe('idle_timeout')
  })

  it('maps auth errors to status codes', () => {
    expect(authErrorResponse(new Error('invalid_apikey')).status).toBe(401)
    expect(authErrorResponse(new Error('apikey_expired')).status).toBe(401)
    expect(authErrorResponse(new Error('apikey_app_forbidden')).status).toBe(403)
    expect(authErrorResponse(new Error('apikey_not_app_scoped')).status).toBe(403)
    expect(authErrorResponse(new Error('app_org_mismatch')).status).toBe(403)
    expect(authErrorResponse(new Error('boom')).status).toBe(500)
  })

  it('builds colon-free durable object names', async () => {
    const key = buildSessionKey('org', 'com.app', 'sess')
    const a = await terminalDurableObjectName(key)
    const b = await terminalDurableObjectName(`${key}--extra`)
    expect(a.startsWith('streamable-http:')).toBe(true)
    expect(a.split(':').length).toBe(2)
    expect(a).toBe(await terminalDurableObjectName(key, 'streamable-http'))
    expect(a).not.toBe(b)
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

  it('maps session_key to stable mcp-session-id', async () => {
    const key = buildSessionKey('org', 'com.app', 'sess')
    const a = await terminalMcpSessionHeaderId(key)
    const b = await terminalMcpSessionHeaderId(key)
    expect(a).toBe(b)
    expect(a).toMatch(/^[a-f0-9]{64}$/)
  })
})