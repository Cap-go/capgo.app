import type { PostgresClient } from 'reylo'
import type { AuthInfo, JWTClaims } from './hono.ts'
import { quickError } from './hono.ts'
import { getUserSessionsValidAfter, lockUserSessionsValidAfter } from './queries.generated.ts'

type SessionAuth = Pick<AuthInfo, 'authType' | 'userId' | 'claims'>

/** Whether a token was issued before the user's last session reset (epoch seconds). */
export function isIssuedBeforeReset(claims: Pick<JWTClaims, 'iat'> | undefined, validAfter: number | null | undefined): boolean {
  if (validAfter === null || validAfter === undefined)
    return false
  // iat has second precision: a token of the same second may predate the reset.
  return typeof claims?.iat !== 'number' || claims.iat <= validAfter
}

/**
 * Same check as the auth middleware, without its caches. Run it inside the write
 * transaction of anything that outlives the session, such as a role grant: the
 * middleware may still accept a token for a short time after a reset.
 */
export async function isSessionReset(tx: PostgresClient, auth: SessionAuth): Promise<boolean> {
  if (auth.authType !== 'jwt')
    return false
  const row = await getUserSessionsValidAfter.run(tx, { userId: auth.userId })
  return isIssuedBeforeReset(auth.claims, row?.valid_after)
}

function throwInvalidJwt(): never {
  throw quickError(401, 'invalid_jwt', 'Invalid JWT')
}

/** Throws the middleware's 401 when `isSessionReset`. */
export async function assertSessionNotReset(tx: PostgresClient, auth: SessionAuth): Promise<void> {
  if (await isSessionReset(tx, auth))
    throwInvalidJwt()
}

/**
 * `assertSessionNotReset` for credentials that a reset deletes. Also locks the
 * reset state until commit: either the reset sees and deletes the new credential,
 * or this call sees the reset. Take organization locks first, as the reset does.
 */
export async function lockAndAssertSessionNotReset(tx: PostgresClient, auth: SessionAuth): Promise<void> {
  if (auth.authType !== 'jwt')
    return
  const row = await lockUserSessionsValidAfter.run(tx, { userId: auth.userId })
  if (isIssuedBeforeReset(auth.claims, row?.valid_after))
    throwInvalidJwt()
}
