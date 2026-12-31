-- confirmable_tokens: tokens known to be the link of the new address, or the link
-- of the current address once the new one is confirmed.
SELECT
  coalesce(bool_or(
    ott.token_type::text = 'email_change_token_current'
    AND coalesce(au.email_change_confirm_status, 0) = 0
  ), false) AS awaits_new_address,
  (count(DISTINCT ott.token_hash) FILTER (
    WHERE ott.token_type::text = 'email_change_token_new'
      OR (ott.token_type::text = 'email_change_token_current' AND au.email_change_confirm_status = 1)
  ))::int AS confirmable_tokens
FROM auth_cf.one_time_tokens ott
INNER JOIN auth_cf.users au
  ON au.id = ott.user_id
WHERE ott.token_hash = ANY(:tokenHashes::text[])
