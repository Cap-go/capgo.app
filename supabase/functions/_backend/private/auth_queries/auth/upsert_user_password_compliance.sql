INSERT INTO public.user_password_compliance (user_id, org_id, policy_hash, validated_at, updated_at)
VALUES (:userId, :orgId, :policyHash, :validatedAt::timestamptz, :updatedAt::timestamptz)
ON CONFLICT (user_id, org_id) DO UPDATE SET
  policy_hash = EXCLUDED.policy_hash,
  validated_at = EXCLUDED.validated_at,
  updated_at = EXCLUDED.updated_at
