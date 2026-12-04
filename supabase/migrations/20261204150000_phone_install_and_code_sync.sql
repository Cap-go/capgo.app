-- Zero-computer native installs and code sync for the hosted Capgo MCP.
--
-- build_ios_devices: iPhones registered from the phone itself (a registration profile posts
-- the UDID to /build/ios/register/:token/callback). The backend registers each one with Apple
-- through the app's stored App Store Connect API key and puts it in the app's Ad Hoc
-- provisioning profile. UDIDs are not secrets but are device identifiers: service role only,
-- read through /build/ios/devices (app.build_native).
--
-- app_code_sync: the GitHub repository a cloud terminal pushes the app's code to and restores
-- it from. The access token lives only in "ciphertext" (AES-256-GCM, same keyring as
-- app_build_credentials, AAD bound to app_id); it is never returned by the API.

CREATE TABLE "public"."build_ios_devices" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "app_id" character varying NOT NULL,
  "owner_org" uuid NOT NULL,
  "udid" text NOT NULL,
  "name" text NOT NULL DEFAULT '',
  "product" text NOT NULL DEFAULT '',
  "os_version" text NOT NULL DEFAULT '',
  "apple_device_id" text,
  "status" text NOT NULL DEFAULT 'pending',
  "last_error" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "build_ios_devices_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "build_ios_devices_app_udid_key" UNIQUE ("app_id", "udid"),
  CONSTRAINT "build_ios_devices_status_check" CHECK ("status" IN ('pending', 'registered', 'failed')),
  CONSTRAINT "build_ios_devices_udid_check" CHECK ("udid" ~ '^[A-Fa-f0-9-]{24,64}$'),
  -- App-bound lifecycle (same as app_build_credentials): no FK on orgs, so deleting a
  -- transferred app's former organization cannot erase the destination org's devices.
  CONSTRAINT "build_ios_devices_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("app_id") ON DELETE CASCADE
);
ALTER TABLE "public"."build_ios_devices" OWNER TO "postgres";
COMMENT ON TABLE "public"."build_ios_devices" IS 'iPhones registered for Ad Hoc installs of an app, from the phone (registration profile). Service role only.';
COMMENT ON COLUMN "public"."build_ios_devices"."apple_device_id" IS 'App Store Connect device resource id once registered with Apple.';
CREATE INDEX "build_ios_devices_owner_org_idx" ON "public"."build_ios_devices" ("owner_org");

ALTER TABLE "public"."build_ios_devices" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."build_ios_devices" FROM PUBLIC;
REVOKE ALL ON TABLE "public"."build_ios_devices" FROM "anon";
REVOKE ALL ON TABLE "public"."build_ios_devices" FROM "authenticated";
GRANT ALL ON TABLE "public"."build_ios_devices" TO "service_role";

CREATE POLICY "Deny all direct access"
ON "public"."build_ios_devices"
AS RESTRICTIVE
FOR ALL
TO PUBLIC
USING (false)
WITH CHECK (false);

CREATE TABLE "public"."app_code_sync" (
  "app_id" character varying NOT NULL,
  "owner_org" uuid NOT NULL,
  "provider" text NOT NULL DEFAULT 'github',
  "repository" text NOT NULL,
  "branch" text NOT NULL DEFAULT 'main',
  "ciphertext" text NOT NULL,
  "key_version" text NOT NULL,
  "account_login" text,
  "created_by" uuid,
  "updated_by" uuid,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "app_code_sync_pkey" PRIMARY KEY ("app_id"),
  CONSTRAINT "app_code_sync_provider_check" CHECK ("provider" IN ('github')),
  CONSTRAINT "app_code_sync_repository_check" CHECK ("repository" ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'),
  -- App-bound lifecycle (same as app_build_credentials): no FK on orgs, so deleting a
  -- transferred app's former organization cannot erase the destination org's code sync.
  CONSTRAINT "app_code_sync_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("app_id") ON DELETE CASCADE,
  CONSTRAINT "app_code_sync_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE SET NULL,
  CONSTRAINT "app_code_sync_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE SET NULL
);
ALTER TABLE "public"."app_code_sync" OWNER TO "postgres";
COMMENT ON TABLE "public"."app_code_sync" IS 'GitHub repository the cloud terminal syncs an app''s code with. ciphertext holds the access token (AES-256-GCM, sealed by the backend). Service role only.';
COMMENT ON COLUMN "public"."app_code_sync"."ciphertext" IS 'AES-256-GCM envelope of the repository access token, AAD bound to app_id. Never decrypted in SQL.';
CREATE INDEX "app_code_sync_owner_org_idx" ON "public"."app_code_sync" ("owner_org");
CREATE INDEX "app_code_sync_created_by_idx" ON "public"."app_code_sync" ("created_by") WHERE "created_by" IS NOT NULL;
CREATE INDEX "app_code_sync_updated_by_idx" ON "public"."app_code_sync" ("updated_by") WHERE "updated_by" IS NOT NULL;

ALTER TABLE "public"."app_code_sync" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "public"."app_code_sync" FROM PUBLIC;
REVOKE ALL ON TABLE "public"."app_code_sync" FROM "anon";
REVOKE ALL ON TABLE "public"."app_code_sync" FROM "authenticated";
GRANT ALL ON TABLE "public"."app_code_sync" TO "service_role";

CREATE POLICY "Deny all direct access"
ON "public"."app_code_sync"
AS RESTRICTIVE
FOR ALL
TO PUBLIC
USING (false)
WITH CHECK (false);
