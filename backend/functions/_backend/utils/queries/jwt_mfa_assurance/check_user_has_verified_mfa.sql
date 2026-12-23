SELECT EXISTS (
  SELECT 1
  FROM auth_cf.mfa_factors
  WHERE user_id = :userId::uuid
    AND status = 'verified'
) AS has_verified_mfa
