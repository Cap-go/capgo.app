SELECT
  r.user_id,
  r.rejected_2fa,
  CASE WHEN r.user_id IS NOT NULL AND r.rejected_2fa IS NOT TRUE AND r.app_id IS NOT NULL THEN
    (SELECT pg_catalog.to_json(v) FROM (SELECT ap.app_id, ap.owner_org FROM public.apps ap WHERE ap.app_id = r.app_id) v)
  END AS app
FROM (
  SELECT
    a.user_id,
    a.app_id,
    CASE
      WHEN a.user_id IS NULL OR NOT a.check_2fa THEN false
      WHEN a.app_id IS NOT NULL THEN public.reject_access_due_to_2fa_for_app(app_id => a.app_id)
      WHEN a.org_id IS NOT NULL THEN public.reject_access_due_to_2fa_for_org(org_id => a.org_id)
      ELSE false
    END AS rejected_2fa
  FROM (
    SELECT
      public.request_actor_user_id() AS user_id,
      :appId::nullable(varchar) AS app_id,
      :orgId::nullable(uuid) AS org_id,
      :check2fa::boolean AS check_2fa
    OFFSET 0
  ) a
  OFFSET 0
) r
