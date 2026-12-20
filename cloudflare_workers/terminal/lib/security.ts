import { TERMINAL_COMMAND_MAX_BYTES, TERMINAL_OUTPUT_MAX_BYTES, TERMINAL_WORKSPACE_ROOT } from './constants.ts'
import { sha256Hex } from './crypto.ts'

/**
 * Best-effort guard, not a security boundary: commands run as the unprivileged `capgo` user
 * (no sudo, no docker group) in a per-session Boat VM, and that is what limits privileges. The denylist
 * only rejects obvious privilege tools in command position (start of the command or after
 * `;`, `&`, `|`, `(`, a backtick, `$(` or a newline, optionally after `VAR=value` prefixes
 * or a path such as `/usr/bin/`). Separators inside quotes are arguments, so
 * `echo 'notes; sudo id'` is allowed, while `$(` and backticks inside double quotes still
 * run and are checked, and a closing backtick ends a substitution rather than starting a
 * command. Arguments such as `grep -rn mount src` are allowed, and obfuscated forms (for
 * example quoted names) are not detected. Assignment values and path segments exclude separators so a failed
 * match stops at the next separator, and commands are capped at `TERMINAL_COMMAND_MAX_BYTES` UTF-8 bytes.
 */
const COMMAND_DENY_RE = /(?:^|[;&|(`\n]|\$\()\s*(?:[A-Za-z_]\w*=[^\s;&|()`]*\s+)*(?:[^\s;&|()`/]*\/)*(?:sudo|su|mount|umount|chroot|nsenter|pkexec|doas|runuser)(?=$|[\s;&|)`])/i

export function buildSessionKey(orgId: string, appId: string, sessionId: string): string {
  return `${orgId}:${appId}:${sessionId}`
}

export type TerminalMcpTransport = 'sse' | 'streamable-http' | 'rpc'

/** McpAgent requires `transport:sessionId`; one name for WS + MCP on the same session. */
export async function terminalSessionIdHash(sessionKey: string): Promise<string> {
  return sha256Hex(sessionKey)
}

export async function terminalDurableObjectName(
  sessionKey: string,
  transport: TerminalMcpTransport = 'streamable-http',
): Promise<string> {
  const hash = await terminalSessionIdHash(sessionKey)
  return `${transport}:${hash}`
}

export async function terminalMcpSessionHeaderId(sessionKey: string): Promise<string> {
  return terminalSessionIdHash(sessionKey)
}

function utf8BytePrefix(bytes: Uint8Array, maxBytes: number): Uint8Array {
  if (bytes.length <= maxBytes)
    return bytes
  let end = maxBytes
  while (end > 0 && (bytes[end]! & 0xC0) === 0x80)
    end--
  return bytes.slice(0, end)
}

/**
 * Masks text the shell treats as plain arguments so separators inside it are not read as
 * command positions. Single-quoted text becomes spaces. Inside double quotes only `;`, `&`,
 * `|`, a newline and a bare `(` are masked, while `$(...)` and backtick substitutions are
 * scanned as commands again. A closing backtick becomes a space, so text after it is an
 * argument.
 */
function maskQuotedArguments(command: string): string {
  type Context = 'top' | 'single' | 'double' | 'backtick' | 'subshell'
  const stack: Context[] = ['top']
  let out = ''
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    const context = stack[stack.length - 1]!
    if (context === 'single') {
      if (ch === '\'')
        stack.pop()
      out += ch === '\'' ? ch : ' '
      continue
    }
    if (ch === '\\') {
      out += '  '
      i++
      continue
    }
    if (ch === '`') {
      if (context === 'backtick') {
        stack.pop()
        out += ' '
      }
      else {
        stack.push('backtick')
        out += ch
      }
      continue
    }
    if (ch === '$' && command[i + 1] === '(') {
      stack.push('subshell')
      out += '$('
      i++
      continue
    }
    if (context === 'double') {
      if (ch === '"')
        stack.pop()
      const isSeparator = ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '('
      out += isSeparator ? ' ' : ch
      continue
    }
    if (ch === '\'')
      stack.push('single')
    else if (ch === '"')
      stack.push('double')
    else if (ch === ')' && context === 'subshell')
      stack.pop()
    out += ch
  }
  return out
}

const utf8Encoder = new TextEncoder()

/** UTF-8 byte length; a string never has more UTF-16 code units than UTF-8 bytes. */
export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).length
}

/** True when the command passes the size limit in UTF-8 bytes. */
export function isCommandWithinSizeLimit(command: string): boolean {
  return command.length <= TERMINAL_COMMAND_MAX_BYTES && utf8ByteLength(command) <= TERMINAL_COMMAND_MAX_BYTES
}

/** Denylist check without the size limit; exported so tests can time it on large inputs. */
export function matchesCommandDenylist(command: string): boolean {
  return COMMAND_DENY_RE.test(maskQuotedArguments(command))
}

export function assertSafeCommand(command: string): void {
  const trimmed = command.trim()
  if (!trimmed)
    throw new Error('empty_command')
  if (!isCommandWithinSizeLimit(trimmed))
    throw new Error('command_too_long')
  if (matchesCommandDenylist(trimmed))
    throw new Error('command_denied')
}

export function resolveWorkspacePath(relativePath: string): string {
  const normalized = relativePath.replace(/^\/+/, '').trim()
  if (!normalized || normalized.includes('\0'))
    throw new Error('path_outside_workspace')
  if (normalized.split('/').some(segment => segment === '..'))
    throw new Error('path_outside_workspace')
  return `${TERMINAL_WORKSPACE_ROOT}/${normalized}`
}

export function capOutputBytes(chunk: string, bytesSoFar: number): { text: string, total: number, truncated: boolean } {
  const encoder = new TextEncoder()
  const next = encoder.encode(chunk)
  const room = TERMINAL_OUTPUT_MAX_BYTES - bytesSoFar
  if (room <= 0)
    return { text: '', total: bytesSoFar, truncated: true }
  if (next.length <= room)
    return { text: chunk, total: bytesSoFar + next.length, truncated: false }
  const slice = utf8BytePrefix(next, room)
  const text = new TextDecoder().decode(slice)
  const encoded = encoder.encode(text)
  return {
    text,
    total: bytesSoFar + encoded.length,
    truncated: encoded.length < next.length,
  }
}

export async function readTextWithByteCap(response: Response): Promise<{ text: string, truncated: boolean }> {
  const reader = response.body?.getReader()
  if (!reader)
    return { text: '', truncated: false }
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  let truncated = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        break
      const capped = capOutputBytes(decoder.decode(value, { stream: true }), bytes)
      bytes = capped.total
      truncated = truncated || capped.truncated
      text += capped.text
      if (truncated) {
        await reader.cancel().catch(() => {})
        break
      }
    }
    const flush = decoder.decode()
    if (flush) {
      const capped = capOutputBytes(flush, bytes)
      bytes = capped.total
      truncated = truncated || capped.truncated
      text += capped.text
    }
  }
  finally {
    reader.releaseLock()
  }
  return { text, truncated }
}

export function sessionAlarmAtMs(startedAtMs: number, maxDurationMinutes: number): number {
  return startedAtMs + maxDurationMinutes * 60 * 1000
}

export function shouldTeardownByAlarm(nowMs: number, alarmAtMs: number | null): boolean {
  if (alarmAtMs == null)
    return false
  return nowMs >= alarmAtMs
}

export function nextSessionAlarmAtMs(
  startedAtMs: number,
  maxDurationMinutes: number,
  idleMs: number,
  nowMs: number,
): number {
  const maxAt = sessionAlarmAtMs(startedAtMs, maxDurationMinutes)
  const idleAt = nowMs + idleMs
  return Math.min(maxAt, idleAt)
}

export function teardownReasonAtAlarm(
  startedAtMs: number,
  maxDurationMinutes: number,
  nowMs: number,
): 'max_duration_alarm' | 'idle_timeout' {
  const maxAt = sessionAlarmAtMs(startedAtMs, maxDurationMinutes)
  return nowMs >= maxAt ? 'max_duration_alarm' : 'idle_timeout'
}