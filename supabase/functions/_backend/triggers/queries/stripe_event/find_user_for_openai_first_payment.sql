SELECT u.id, u.email, u.first_name, u.last_name, u.country, a.raw_user_meta_data->'oppref' AS oppref
FROM public.users u
LEFT JOIN auth_cf.users a ON a.id = u.id
WHERE u.id = :userId
LIMIT 2
