import { z } from 'zod/v3'
import { TERMINAL_COMMAND_MAX_BYTES, TERMINAL_WRITE_FILE_MAX_BYTES } from './constants.ts'
import { isCommandWithinSizeLimit } from './security.ts'

const utf8Bytes = (value: string) => new TextEncoder().encode(value).byteLength

const workspacePath = z.string().min(1).max(1024)

/** Input schemas shared by the session MCP tools and the TerminalInternal tool route. */
export const TERMINAL_TOOL_INPUT_SCHEMAS = {
  run_command: {
    command: z.string().min(1).max(TERMINAL_COMMAND_MAX_BYTES).refine(isCommandWithinSizeLimit, { message: 'command_too_long' }),
  },
  read_file: { path: workspacePath },
  write_file: {
    path: workspacePath,
    content: z.string().refine(value => utf8Bytes(value) <= TERMINAL_WRITE_FILE_MAX_BYTES, { message: 'content_too_large' }),
  },
} as const

export type TerminalToolName = keyof typeof TERMINAL_TOOL_INPUT_SCHEMAS

export const TERMINAL_TOOL_NAMES = Object.keys(TERMINAL_TOOL_INPUT_SCHEMAS) as TerminalToolName[]

export type TerminalToolCall =
  | { tool: 'run_command', arguments: { command: string } }
  | { tool: 'read_file', arguments: { path: string } }
  | { tool: 'write_file', arguments: { path: string, content: string } }

const toolCallSchema = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('run_command'), arguments: z.object(TERMINAL_TOOL_INPUT_SCHEMAS.run_command).strict() }),
  z.object({ tool: z.literal('read_file'), arguments: z.object(TERMINAL_TOOL_INPUT_SCHEMAS.read_file).strict() }),
  z.object({ tool: z.literal('write_file'), arguments: z.object(TERMINAL_TOOL_INPUT_SCHEMAS.write_file).strict() }),
])

export function parseTerminalToolCall(raw: unknown): { ok: true, call: TerminalToolCall } | { ok: false, message: string } {
  const parsed = toolCallSchema.safeParse(raw)
  if (!parsed.success)
    return { ok: false, message: parsed.error.issues.map(issue => `${issue.path.join('.') || 'body'}: ${issue.message}`).join('; ') }
  return { ok: true, call: parsed.data as TerminalToolCall }
}

const FILE_ERROR_MESSAGES: Record<string, string> = {
  ENOENT: 'The file or folder does not exist.',
  EISDIR: 'The path is a folder, not a file.',
  ENOTDIR: 'A part of the path is a file, not a folder.',
  EACCES: 'Permission denied.',
  EPERM: 'Operation not permitted.',
  ENOSPC: 'The workspace disk is full.',
  ENAMETOOLONG: 'The path is too long.',
}

/** File errors raised by the session's read/write scripts (see `sandboxFileError`), also after crossing JSRPC. */
function sandboxFileErrorCode(error: unknown): { code: string, operation?: string } | null {
  if (!(error instanceof Error) || error.name !== 'SandboxFileError')
    return null
  const { code, operation } = error as Error & { code?: unknown, operation?: unknown }
  if (typeof code !== 'string')
    return null
  return { code, operation: typeof operation === 'string' ? operation : undefined }
}

const TOOL_ERROR_STATUS: Record<string, number> = {
  session_ended: 410,
  session_forbidden: 403,
  empty_command: 400,
  command_too_long: 400,
  command_denied: 400,
  path_outside_workspace: 400,
}

/** Maps a tool failure to a JSON error the API and hosted MCP can show to the agent. */
export function terminalToolErrorResponse(error: unknown): Response {
  const message = error instanceof Error ? error.message : String(error)
  const status = TOOL_ERROR_STATUS[message]
  if (status)
    return Response.json({ error: message }, { status })
  // Boat API or VM failures (create, readiness, command transport) are transient for the caller.
  if (message.startsWith('boat_') || (error instanceof Error && error.name === 'BoatApiError')) {
    console.error(JSON.stringify({ event: 'terminal_sandbox_unavailable', message }))
    return Response.json({ error: 'terminal_unavailable' }, { status: 503 })
  }
  // Recognized sandbox filesystem errors map to fixed messages; the raw text stays in logs.
  const fileError = sandboxFileErrorCode(error)
  if (fileError) {
    const known = FILE_ERROR_MESSAGES[fileError.code]
    console.warn(JSON.stringify({ event: 'terminal_file_error', code: fileError.code, operation: fileError.operation, message }))
    return Response.json({ error: 'file_error', code: known ? fileError.code : 'UNKNOWN', message: known ?? 'The file operation failed.' }, { status: 400 })
  }
  console.error(JSON.stringify({ event: 'terminal_tool_failed', message }))
  return Response.json({ error: 'terminal_tool_failed' }, { status: 500 })
}
