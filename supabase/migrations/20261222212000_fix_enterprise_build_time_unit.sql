-- Fix accidental extra zero on Enterprise build_time_unit (1,200,000s -> 120,000s = 2,000 min / 33 build hours).
UPDATE "public"."plans"
SET "build_time_unit" = 120000,
    "updated_at" = now()
WHERE "name" = 'Enterprise'
  AND "build_time_unit" = 1200000;
