-- Optional OTA private-key vault (beta), one row per app.
--
-- "envelope" is produced on the customer's machine (CLI, local MCP, console page)
-- by cli/src/key/vault-envelope.ts: the OTA private key encrypted with AES-256-GCM
-- under a key derived (PBKDF2-SHA256, >= 600k iterations) from a vault secret the
-- customer keeps. Capgo never receives the vault secret and cannot decrypt the row.
-- The backend only validates the envelope shape and that "public_key" hashes to
-- "public_key_sha256".
--
-- Access is service-role only through /app/:id/ota-key-vault, which authorizes with
-- RBAC: app.upload_bundle to read the envelope (it is useless without the vault
-- secret), app.update_settings to write or delete. "revision" is a compare-and-swap
-- counter so concurrent rotations cannot silently overwrite each other.
--
-- There is deliberately no owner_org column: the row follows its app (FK on app_id),
-- so an app transfer keeps it and deleting the former organization cannot remove it.

-- Revisions are drawn from one sequence, so they are never reused: a client holding the
-- revision of a key that was deleted and stored again cannot overwrite the new key.
CREATE SEQUENCE "public"."app_ota_key_vault_revision_seq" AS bigint;
ALTER SEQUENCE "public"."app_ota_key_vault_revision_seq" OWNER TO "postgres";
REVOKE ALL ON SEQUENCE "public"."app_ota_key_vault_revision_seq" FROM PUBLIC, "anon", "authenticated";
GRANT USAGE, SELECT ON SEQUENCE "public"."app_ota_key_vault_revision_seq" TO "service_role";

CREATE TABLE "public"."app_ota_key_vault" (
  "app_id" character varying NOT NULL,
  "envelope" jsonb NOT NULL,
  "public_key" text NOT NULL,
  "public_key_sha256" text NOT NULL,
  "revision" bigint NOT NULL DEFAULT nextval('"public"."app_ota_key_vault_revision_seq"'),
  "created_by" uuid,
  "updated_by" uuid,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "app_ota_key_vault_pkey" PRIMARY KEY ("app_id"),
  CONSTRAINT "app_ota_key_vault_fingerprint_check" CHECK ("public_key_sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "app_ota_key_vault_revision_check" CHECK ("revision" > 0),
  CONSTRAINT "app_ota_key_vault_envelope_size_check" CHECK (pg_column_size("envelope") < 65536),
  CONSTRAINT "app_ota_key_vault_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("app_id") ON DELETE CASCADE,
  CONSTRAINT "app_ota_key_vault_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL,
  CONSTRAINT "app_ota_key_vault_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL
);
ALTER TABLE "public"."app_ota_key_vault" OWNER TO "postgres";
COMMENT ON TABLE "public"."app_ota_key_vault" IS 'Optional customer-encrypted OTA private key per app. Capgo cannot decrypt envelope; the vault secret never reaches Capgo. Service role only.';
COMMENT ON COLUMN "public"."app_ota_key_vault"."envelope" IS 'Client-side AES-256-GCM envelope (PBKDF2-SHA256 key from the customer vault secret), AAD bound to app_id and public_key_sha256.';
COMMENT ON COLUMN "public"."app_ota_key_vault"."public_key_sha256" IS 'SHA-256 of the PKCS#1 DER public key paired with the encrypted private key.';

ALTER SEQUENCE "public"."app_ota_key_vault_revision_seq" OWNED BY "public"."app_ota_key_vault"."revision";

CREATE INDEX "app_ota_key_vault_created_by_idx" ON "public"."app_ota_key_vault" ("created_by") WHERE "created_by" IS NOT NULL;
CREATE INDEX "app_ota_key_vault_updated_by_idx" ON "public"."app_ota_key_vault" ("updated_by") WHERE "updated_by" IS NOT NULL;

ALTER TABLE "public"."app_ota_key_vault" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."app_ota_key_vault" FROM PUBLIC;
REVOKE ALL ON TABLE "public"."app_ota_key_vault" FROM "anon";
REVOKE ALL ON TABLE "public"."app_ota_key_vault" FROM "authenticated";
GRANT ALL ON TABLE "public"."app_ota_key_vault" TO "service_role";

CREATE POLICY "Deny all direct access"
ON "public"."app_ota_key_vault"
AS RESTRICTIVE
FOR ALL
TO PUBLIC
USING (false)
WITH CHECK (false);

-- Same lifecycle for stored build credentials: owner_org is informational there, and
-- transfer_app() does not rewrite it. With ON DELETE CASCADE on orgs, deleting the
-- former organization of a transferred app would delete the credentials the
-- destination organization still uses. The row is already removed with its app.
ALTER TABLE "public"."app_build_credentials"
DROP CONSTRAINT IF EXISTS "app_build_credentials_owner_org_fkey";
