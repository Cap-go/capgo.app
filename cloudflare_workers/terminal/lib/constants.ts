export const TERMINAL_IDLE_MS = 10 * 60 * 1000
/**
 * Ceilings sent to terminal_session_reserve. The org's plan sets the actual values
 * (plans.terminal_max_session_minutes, plans.terminal_concurrency) and the reservation
 * returns the session's max duration.
 */
export const TERMINAL_MAX_SESSION_MINUTES = 120
export const TERMINAL_MAX_CONCURRENCY_PER_ORG = 10
/** Used only when a session Durable Object never received its reserved max duration. */
export const TERMINAL_DEFAULT_SESSION_MINUTES = 60
export const TERMINAL_COMMAND_TIMEOUT_MS = 120_000
export const TERMINAL_OUTPUT_MAX_BYTES = 256 * 1024
/** Largest accepted `run_command` input in UTF-8 bytes; larger commands are rejected before the denylist check. */
export const TERMINAL_COMMAND_MAX_BYTES = 8 * 1024
export const TERMINAL_WORKSPACE_ROOT = '/workspace/project'
/** Unprivileged Linux user that runs every sandbox command (no sudo, no docker group). */
export const TERMINAL_SANDBOX_USER = 'capgo'
export const TERMINAL_SANDBOX_HOME = '/home/capgo'
/** Node 24 copied out of the Boat image's nvm (only Boat's own user can read nvm). */
export const TERMINAL_NODE_DIR = '/opt/capgo-node'
/** Extra Boat VM lifetime past the session's longest length, so a lost delete cannot run forever. */
export const TERMINAL_SANDBOX_TTL_GRACE_SECONDS = 15 * 60
/** Largest `write_file` content accepted from the hosted Capgo MCP and the public API, in UTF-8 bytes. */
export const TERMINAL_WRITE_FILE_MAX_BYTES = 1024 * 1024
/**
 * Largest JSON body accepted on the TerminalInternal service binding. JSON escaping can grow
 * each content byte to six (`\u0000`), so the envelope allows the worst case for a file at the
 * 1 MiB decoded limit plus metadata; the decoded content check stays at 1 MiB.
 */
export const TERMINAL_INTERNAL_BODY_MAX_BYTES = 6 * TERMINAL_WRITE_FILE_MAX_BYTES + 64 * 1024
