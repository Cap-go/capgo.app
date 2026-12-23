SELECT r.*
FROM public.regenerate_hashed_apikey_for_user(p_apikey_id => :apikeyId::bigint, p_user_id => :userId::uuid) AS r
