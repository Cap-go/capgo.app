import type { AndroidOnboardingErrorCategory } from './android/types.js'
import type { OnboardingErrorCategory, OnboardingStep } from './types.js'
import { categorizeCliError, categorizeHttpStatus } from '../../analytics/error-category.js'
import { MissingScopesError } from './android/oauth-google.js'
import { CertificateLimitError } from './apple-api.js'

interface MaybeStatus {
  status?: unknown
}

interface MaybePhase {
  phase?: string
}

function getStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object')
    return undefined
  const candidate = (error as MaybeStatus).status
  return typeof candidate === 'number' ? candidate : undefined
}

function getCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object')
    return undefined
  const candidate = (error as { code?: unknown }).code
  return typeof candidate === 'string' ? candidate : undefined
}

function getPhase(error: unknown): string | undefined {
  if (!error || typeof error !== 'object')
    return undefined
  const candidate = (error as MaybePhase).phase
  return typeof candidate === 'string' ? candidate : undefined
}

export function mapIosOnboardingError(
  error: unknown,
  failedStep?: OnboardingStep,
): OnboardingErrorCategory {
  // Structural discriminators take precedence so an ASC API error thrown
  // during an import step (e.g. fetching a profile via the API) still maps
  // to the correct category instead of being shadowed by the step-derived
  // fallback below.
  if (error instanceof CertificateLimitError)
    return 'cert_limit_reached'

  const status = getStatus(error)
  const code = getCode(error)
  const message = error instanceof Error ? error.message : ''
  // A required-agreement block is a VALID key gated by an unsigned/expired Apple
  // agreement — keep it distinct from a genuine auth failure so the UI tells the
  // user to sign the agreement, not re-check the key. Detect by Apple's error code
  // when present, OR by a SPECIFIC message phrase. The phrase match is load-bearing
  // (not just a fallback): the iOS TUI engine collapses the error to its message
  // string before this maps it, so the reconstructed Error carries no status/code —
  // the message is the only signal that survives. The phrase requires "agreement"
  // adjacent to a signing/expiry word, so it can't match an unrelated 403.
  const isAgreement = code === 'FORBIDDEN.REQUIRED_AGREEMENTS_MISSING_OR_EXPIRED'
    || code === 'FORBIDDEN_ERROR.PLA_NOT_ACCEPTED'
    || /required agreement[^.]{0,60}\b(unsigned|expired|missing|not been signed)\b/i.test(message)
    || /\b(unsigned|expired)\b[^.]{0,40}\bagreement\b/i.test(message)
    || /program license agreement/i.test(message)
  if (isAgreement)
    return 'apple_agreements_missing'
  if (status === 401)
    return 'apple_api_unauthorized'
  if (status === 403)
    return 'apple_api_forbidden'
  if (status === 429)
    return 'apple_api_rate_limited'

  const phase = getPhase(error)
  if (phase === 'profile')
    return 'profile_creation_failed'
  if (phase === 'p8')
    return 'p8_invalid'

  // Import-flow step-derived categories. The import path throws
  // MacOSSigningError / generic Error without a `phase` or `status`
  // discriminator, so we derive the category from the step at which the
  // failure occurred.
  if (failedStep === 'import-scanning')
    return 'keychain_no_identities'
  if (failedStep === 'import-exporting')
    return 'keychain_export_failed'
  if (failedStep === 'import-provide-profile-path')
    return 'profile_read_failed'
  if (failedStep === 'import-pick-profile' || failedStep === 'import-no-match-recovery')
    return 'profile_no_match'

  return 'unknown'
}

export function mapAndroidOnboardingError(error: unknown): AndroidOnboardingErrorCategory {
  // MissingScopesError has no `phase` property, so the instanceof check must
  // precede the phase-based dispatching below.
  if (error instanceof MissingScopesError)
    return 'google_oauth_failed'

  const phase = getPhase(error)
  if (phase === 'keystore')
    return 'keystore_invalid'
  if (phase === 'oauth')
    return 'google_oauth_failed'
  if (phase === 'play_account_id')
    return 'play_account_id_invalid'

  return 'unknown'
}

// Closed lists: only these exact tokens can leave the machine, never the
// surrounding error text (which holds paths, project ids and account emails).
// A code only counts where an error puts one: alone, at the start of the
// message (`EPERM: operation not permitted`), or as its own `: CODE:` segment
// (`…: UNAUTHENTICATED: Request had invalid credentials`). A token that merely
// appears inside a user-supplied path does not match.
const ERROR_CODE_PATTERN = /(?:^|: )(EPERM|EACCES|EBUSY|ENOENT|EEXIST|ENOSPC|EMFILE|ENOTEMPTY|EROFS|EXDEV|UNAUTHENTICATED|PERMISSION_DENIED|NOT_FOUND|ALREADY_EXISTS|RESOURCE_EXHAUSTED|FAILED_PRECONDITION|INVALID_ARGUMENT|ABORTED|DEADLINE_EXCEEDED|UNAVAILABLE|INTERNAL)(?=:|$)/
// Only the formats our own API clients produce, anchored at the start of the
// message (`Google API 401 at …`, `Google token exchange failed (400): …`,
// `Apple API error (403): …`, `Apple API error: HTTP 403 …`), so a number
// inside a user-supplied path is never read as a status.
const HTTP_STATUS_PATTERN = /^(?:Google|Play) API ([45]\d{2}) at |^[\w ]+ (?:failed|error) \(([45]\d{2})[ )]|^Apple API error: HTTP ([45]\d{2}) /

/**
 * Telemetry-safe description of an onboarding failure, as event tags. Every
 * value comes from a closed set (a step name, an enum, a known error code or
 * an HTTP status), so no error text is sent.
 *
 * `retryStep` is where the wizard sends the user to try again, which is not
 * always the step that was running; that one is the event's `duration_step`.
 */
export function describeOnboardingError(error: unknown, retryStep?: string | null): Record<string, string> {
  const message = error instanceof Error ? error.message : String(error ?? '')
  const tags: Record<string, string> = {}
  if (retryStep)
    tags.retry_step = retryStep
  const code = (getCode(error)?.match(ERROR_CODE_PATTERN) ?? message.match(ERROR_CODE_PATTERN))?.[1]
  if (code)
    tags.error_code = code
  const status = getStatus(error)
  const statusFromMessage = message.match(HTTP_STATUS_PATTERN)
  const httpStatus = status !== undefined && status >= 400 && status <= 599
    ? String(status)
    : statusFromMessage?.slice(1).find(Boolean)
  if (httpStatus)
    tags.error_status = httpStatus
  // A known status is more reliable than the message keywords categorizeCliError falls back to.
  tags.error_kind = httpStatus ? categorizeHttpStatus(Number(httpStatus)) : categorizeCliError(error)
  return tags
}

/**
 * Map a `ValidationResult.kind` from the SA-import validation module onto an
 * AndroidOnboardingErrorCategory so PostHog `Builder Onboarding Step` events
 * for `sa-json-validation-failed` carry an actionable failure dimension.
 *
 * Kept here (alongside `mapAndroidOnboardingError`) so the full SA-error
 * taxonomy lives in one place.
 */
export function mapSaValidationKindToCategory(
  kind: 'shape-error' | 'token-error' | 'no-app-access' | 'network-error',
): AndroidOnboardingErrorCategory {
  switch (kind) {
    case 'shape-error':
      return 'sa_json_shape_invalid'
    case 'token-error':
      return 'sa_json_token_rejected'
    case 'no-app-access':
      return 'sa_json_no_app_access'
    case 'network-error':
      return 'sa_json_network_error'
  }
}
