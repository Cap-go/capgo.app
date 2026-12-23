SELECT
  k.user_id::text AS user_id,
  k.name AS name,
  public.is_apikey_expired(k.expires_at) AS expired,
  public.rbac_has_permission(
    public.rbac_principal_apikey(),
    k.rbac_id,
    :permission,
    a.owner_org,
    a.app_id,
    NULL::bigint
  ) AS allowed
FROM public.apikeys AS k
JOIN public.apps AS a ON a.app_id = :appId
WHERE k.id = :apikeyId
LIMIT 1
