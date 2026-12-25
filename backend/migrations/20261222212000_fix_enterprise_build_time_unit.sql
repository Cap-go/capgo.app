-- Fix accidental extra zero on Enterprise build_time_unit (1,200,000s -> 120,000s = 2,000 min / 33 build hours),
-- and mark Enterprise orgs for plan-status refresh so cached stripe_info flags recompute promptly.
WITH updated_plans AS (
  UPDATE "public"."plans"
  SET "build_time_unit" = 120000,
      "updated_at" = pg_catalog.now()
  WHERE "name" = 'Enterprise'
    AND "build_time_unit" = 1200000
  RETURNING "stripe_id", "stripe_id_us"
)
INSERT INTO "public"."org_stats_refresh_state" ("org_id", "stats_refresh_requested_at")
SELECT DISTINCT o."id", pg_catalog.timezone('UTC', pg_catalog.clock_timestamp())
FROM updated_plans p
JOIN "public"."stripe_info" si
  ON si."product_id" IN (p."stripe_id", p."stripe_id_us")
JOIN "public"."orgs" o
  ON o."customer_id" = si."customer_id"
ON CONFLICT ("org_id") DO UPDATE
SET "stats_refresh_requested_at" = GREATEST(
  COALESCE("public"."org_stats_refresh_state"."stats_refresh_requested_at", EXCLUDED."stats_refresh_requested_at"),
  COALESCE("public"."org_stats_refresh_state"."stats_updated_at" + interval '1 microsecond', EXCLUDED."stats_refresh_requested_at"),
  EXCLUDED."stats_refresh_requested_at"
);
