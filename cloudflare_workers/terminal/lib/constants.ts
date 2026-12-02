export const TERMINAL_IDLE_MS = 10 * 60 * 1000
export const TERMINAL_MAX_SESSION_MINUTES = 60
export const TERMINAL_MAX_CONCURRENCY_PER_ORG = 2
export const TERMINAL_COMMAND_TIMEOUT_MS = 120_000
export const TERMINAL_OUTPUT_MAX_BYTES = 256 * 1024
/** Largest accepted `run_command` input in UTF-8 bytes; larger commands are rejected before the denylist check. */
export const TERMINAL_COMMAND_MAX_BYTES = 8 * 1024
export const TERMINAL_WORKSPACE_ROOT = '/workspace/project'

export const TERMINAL_EGRESS_ALLOWLIST = [
  'registry.npmjs.org',
  'github.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
] as const/** Largest `write_file` content accepted from the hosted Capgo MCP and the public API, in UTF-8 bytes. */
export const TERMINAL_WRITE_FILE_MAX_BYTES = 1024 * 1024
/** Largest JSON body accepted on the TerminalInternal service binding. */
export const TERMINAL_INTERNAL_BODY_MAX_BYTES = TERMINAL_WRITE_FILE_MAX_BYTES + 16 * 1024
