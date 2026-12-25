SELECT EXISTS (
  SELECT 1
  FROM auth_cf.one_time_tokens ott
  INNER JOIN auth_cf.users au
    ON au.id = ott.user_id
  WHERE ott.token_hash = ANY(:tokenHashes::text[])
    AND ott.token_type::text = 'email_change_token_current'
    AND coalesce(au.email_change_confirm_status, 0) = 0
) AS awaits_new_address
