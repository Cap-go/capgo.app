-- Track email addresses enrolled in Bento dunning for a customer's unpaid subscription.
-- If an organization's management_email, Stripe customer email, user account email,
-- or org membership changes between payment failure and recovery, org:charge_succeeded
-- would otherwise miss the originally enrolled address and leave Bento's Dunning
-- workflow running after payment succeeds.

ALTER TABLE "public"."stripe_info"
  ADD COLUMN IF NOT EXISTS "dunning_emails" text[] NOT NULL DEFAULT '{}'::text[];

COMMENT ON COLUMN "public"."stripe_info"."dunning_emails" IS 'Normalized lowercase email addresses sent org:failed_payment for this customer; cleared after org:charge_succeeded is accepted for them.';
