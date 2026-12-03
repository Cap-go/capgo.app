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
/** Where Cloudflare places the egress interception CA inside the container at runtime. */
export const TERMINAL_EGRESS_CA_PATH = '/etc/cloudflare/certs/cloudflare-containers-ca.crt'

export const TERMINAL_EGRESS_ALLOWLIST = [
  'registry.npmjs.org',
  'github.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
  // Signed upload targets handed out by the hosted Capgo MCP, so an agent can upload a bundle
  // (capgo_prepare_bundle_upload, R2 presigned PUT) or a native build input
  // (capgo_get_build_upload_url, one-time token) from the sandbox. Both need the signed URL;
  // no Capgo API key is ever placed in the sandbox.
  '9ee3d7479a3c359681e3fab2c8cb22c0.r2.cloudflarestorage.com',
  'builder.capgo.app',
] as const/** Largest `write_file` content accepted from the hosted Capgo MCP and the public API, in UTF-8 bytes. */
export const TERMINAL_WRITE_FILE_MAX_BYTES = 1024 * 1024
/**
 * Largest JSON body accepted on the TerminalInternal service binding. JSON escaping can grow
 * each content byte to six (`\u0000`), so the envelope allows the worst case for a file at the
 * 1 MiB decoded limit plus metadata; the decoded content check stays at 1 MiB.
 */
export const TERMINAL_INTERNAL_BODY_MAX_BYTES = 6 * TERMINAL_WRITE_FILE_MAX_BYTES + 64 * 1024
