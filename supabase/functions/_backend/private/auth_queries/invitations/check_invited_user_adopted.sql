SELECT EXISTS (
  SELECT 1
  FROM public.users
  WHERE users.id = :userId
    AND (
      EXISTS (
        SELECT 1
        FROM public.org_users
        WHERE org_users.user_id = users.id
      )
      OR EXISTS (
        SELECT 1
        FROM public.role_bindings
        WHERE role_bindings.principal_type = 'user'
          AND role_bindings.principal_id = users.id
      )
    )
) AS adopted
