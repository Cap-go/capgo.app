-- Hosted MCP OAuth refresh-token revocation hardening.
-- previous_refresh_token_hash lets revocation end the grant even when a concurrent refresh just rotated the token.
-- granted_key_hash records which key value the grant issued, so revocation never deletes a key the user regenerated.

ALTER TABLE "public"."mcp_oauth_requests"
  ADD COLUMN "previous_refresh_token_hash" text,
  ADD COLUMN "granted_key_hash" text;

CREATE INDEX "mcp_oauth_requests_previous_refresh_token_hash_idx" ON "public"."mcp_oauth_requests" ("previous_refresh_token_hash") WHERE "previous_refresh_token_hash" IS NOT NULL;

COMMENT ON COLUMN "public"."mcp_oauth_requests"."previous_refresh_token_hash" IS 'SHA-256 of the refresh token replaced by the last rotation. Only accepted by revocation, so revoking a token that a concurrent refresh just rotated still ends the grant.';
COMMENT ON COLUMN "public"."mcp_oauth_requests"."granted_key_hash" IS 'SHA-256 of the API key value this grant re-issues. Revocation by refresh token deletes the key only while it still has this value (not after a regeneration).';
