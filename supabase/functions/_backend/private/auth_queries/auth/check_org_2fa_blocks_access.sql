SELECT EXISTS (
  SELECT 1
  FROM public.get_orgs_v7() AS o
  WHERE o.gid = :orgId
    AND o.is_invite IS NOT TRUE
    AND o.enforcing_2fa IS TRUE
    AND o."2fa_has_access" IS FALSE
) AS blocked
