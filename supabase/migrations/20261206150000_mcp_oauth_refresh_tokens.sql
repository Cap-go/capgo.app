-- OAuth refresh tokens for the hosted Capgo MCP server (grant_type=refresh_token).
-- The access token stays the user's Capgo API key. A refresh token re-issues that same key and
-- extends its expiry by the lifetime the user chose at consent (at most 90 days), so connected
-- clients keep working without a new sign-in. Deleting the key in the console ends the grant.
-- As with authorization codes, only the SHA-256 hash of the refresh token is stored and the key
-- is AES-GCM encrypted with a key derived from the refresh token. Each refresh rotates the token.

ALTER TABLE "public"."mcp_oauth_requests"
  ADD COLUMN "refresh_token_hash" text,
  ADD COLUMN "previous_refresh_token_hash" text,
  ADD COLUMN "granted_key_hash" text,
  ADD COLUMN "encrypted_refresh_token" text,
  ADD COLUMN "apikey_lifetime_seconds" integer,
  ADD COLUMN "refresh_expires_at" timestamp with time zone,
  ADD COLUMN "refreshed_at" timestamp with time zone;

CREATE UNIQUE INDEX "mcp_oauth_requests_refresh_token_hash_idx" ON "public"."mcp_oauth_requests" ("refresh_token_hash") WHERE "refresh_token_hash" IS NOT NULL;
CREATE INDEX "mcp_oauth_requests_previous_refresh_token_hash_idx" ON "public"."mcp_oauth_requests" ("previous_refresh_token_hash") WHERE "previous_refresh_token_hash" IS NOT NULL;

COMMENT ON COLUMN "public"."mcp_oauth_requests"."refresh_token_hash" IS 'SHA-256 of the current refresh token. Rotated on every refresh.';
COMMENT ON COLUMN "public"."mcp_oauth_requests"."encrypted_refresh_token" IS 'The API key, AES-GCM encrypted with a key derived from the current refresh token.';
COMMENT ON COLUMN "public"."mcp_oauth_requests"."apikey_lifetime_seconds" IS 'Key lifetime chosen at consent; each refresh sets the key expiry to now() plus this.';
COMMENT ON COLUMN "public"."mcp_oauth_requests"."refresh_expires_at" IS 'The refresh token stops working after this time.';
COMMENT ON COLUMN "public"."mcp_oauth_requests"."previous_refresh_token_hash" IS 'SHA-256 of the refresh token replaced by the last rotation. Only accepted by revocation, so revoking a token that a concurrent refresh just rotated still ends the grant.';
COMMENT ON COLUMN "public"."mcp_oauth_requests"."granted_key_hash" IS 'SHA-256 of the API key value this grant re-issues. Revocation by refresh token deletes the key only while it still has this value (not after a regeneration).';
