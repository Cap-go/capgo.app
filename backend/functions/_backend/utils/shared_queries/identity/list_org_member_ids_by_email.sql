SELECT u.id
FROM public.users u
WHERE u.email = :email
  AND EXISTS (
    SELECT 1
    FROM public.org_users ou
    WHERE ou.user_id = u.id
      AND ou.org_id = :orgId
  )
