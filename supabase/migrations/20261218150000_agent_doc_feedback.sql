-- Agent-submitted documentation feedback (questions, frustrations, bugs, suggestions).
-- Inserts go through the API worker only; RLS denies direct table access.

CREATE TABLE "public"."agent_doc_feedback" (
  "id" uuid NOT NULL DEFAULT gen_random_uuid(),
  "page_path" text NOT NULL,
  "page_url" text NOT NULL,
  "kind" text NOT NULL,
  "message" text NOT NULL,
  "message_hash" text NOT NULL,
  "context" jsonb,
  "user_id" uuid,
  "org_id" uuid,
  "apikey_id" bigint,
  "ip_hash" text,
  "source" text NOT NULL,
  "repeat_count" integer NOT NULL DEFAULT 1,
  "first_seen_at" timestamp with time zone NOT NULL DEFAULT now(),
  "last_seen_at" timestamp with time zone NOT NULL DEFAULT now(),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "agent_doc_feedback_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "agent_doc_feedback_kind_check" CHECK ("kind" IN ('question', 'frustration', 'bug', 'suggestion')),
  CONSTRAINT "agent_doc_feedback_source_check" CHECK ("source" IN ('mcp', 'cli')),
  CONSTRAINT "agent_doc_feedback_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE SET NULL,
  CONSTRAINT "agent_doc_feedback_apikey_id_fkey" FOREIGN KEY ("apikey_id") REFERENCES "public"."apikeys"("id") ON DELETE SET NULL
);

ALTER TABLE "public"."agent_doc_feedback" OWNER TO "postgres";

COMMENT ON TABLE "public"."agent_doc_feedback" IS 'Doc feedback from AI agents (CLI or hosted MCP). Service role only; deduplicated in the API worker.';

CREATE INDEX "agent_doc_feedback_dedupe_idx" ON "public"."agent_doc_feedback" ("page_path", "message_hash", "org_id", "last_seen_at" DESC);
CREATE INDEX "agent_doc_feedback_ip_hash_created_at_idx" ON "public"."agent_doc_feedback" ("ip_hash", "created_at") WHERE "ip_hash" IS NOT NULL;
CREATE INDEX "agent_doc_feedback_created_at_idx" ON "public"."agent_doc_feedback" ("created_at" DESC);

ALTER TABLE "public"."agent_doc_feedback" ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE "public"."agent_doc_feedback" FROM PUBLIC;
REVOKE ALL ON TABLE "public"."agent_doc_feedback" FROM "anon";
REVOKE ALL ON TABLE "public"."agent_doc_feedback" FROM "authenticated";
GRANT ALL ON TABLE "public"."agent_doc_feedback" TO "service_role";

CREATE POLICY "Deny all direct access"
ON "public"."agent_doc_feedback"
AS RESTRICTIVE
FOR ALL
TO PUBLIC
USING (false)
WITH CHECK (false);

-- Fixed-window submission quota per caller (API key id or hashed client IP), written by the
-- API worker in the same transaction as the feedback row. Service role only.
CREATE TABLE "public"."agent_doc_feedback_quota" (
  "identity_key" text NOT NULL,
  "window_started_at" timestamp with time zone NOT NULL DEFAULT now(),
  "request_count" integer NOT NULL DEFAULT 0,
  CONSTRAINT "agent_doc_feedback_quota_pkey" PRIMARY KEY ("identity_key"),
  CONSTRAINT "agent_doc_feedback_quota_request_count_check" CHECK ("request_count" >= 0)
);

ALTER TABLE "public"."agent_doc_feedback_quota" OWNER TO "postgres";

COMMENT ON TABLE "public"."agent_doc_feedback_quota" IS 'Fixed-window doc feedback quota per API key or hashed IP. Service role only.';

CREATE INDEX "agent_doc_feedback_quota_window_started_at_idx" ON "public"."agent_doc_feedback_quota" ("window_started_at");

ALTER TABLE "public"."agent_doc_feedback_quota" ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE "public"."agent_doc_feedback_quota" FROM PUBLIC;
REVOKE ALL ON TABLE "public"."agent_doc_feedback_quota" FROM "anon";
REVOKE ALL ON TABLE "public"."agent_doc_feedback_quota" FROM "authenticated";
GRANT ALL ON TABLE "public"."agent_doc_feedback_quota" TO "service_role";

CREATE POLICY "Deny all direct access"
ON "public"."agent_doc_feedback_quota"
AS RESTRICTIVE
FOR ALL
TO PUBLIC
USING (false)
WITH CHECK (false);
