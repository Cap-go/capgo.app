DELETE FROM auth_cf.mfa_factors mf
WHERE mf.user_id = :userId
  AND NOT EXISTS (
    SELECT 1
    FROM public.user_security us
    WHERE us.user_id = mf.user_id
      AND us.email_otp_verified_at IS NOT NULL
  )
