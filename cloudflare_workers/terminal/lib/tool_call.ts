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

const TOOL_ERROR_STATUS: Record<string, number> = {
  session_ended: 410,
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
  // Sandbox file errors (missing file, directory, permissions) are the agent's to fix, not ours.
  if (/no such file|not found|ENOENT|is a directory|EISDIR|permission denied|EACCES/i.test(message))
    return Response.json({ error: 'file_error', message: message.slice(0, 500) }, { status: 400 })
  console.error(JSON.stringify({ event: 'terminal_tool_failed', message }))
  return Response.json({ error: 'terminal_tool_failed' }, { status: 500 })
}
