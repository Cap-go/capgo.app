SELECT
  s.app_allowed,
  s.org_allowed,
  CASE WHEN s.allowed THEN public.is_paying_org(orgid => s.org_id) END AS is_paying,
  CASE WHEN s.allowed THEN public.is_trial_org(orgid => s.org_id) END AS trial_days,
  CASE WHEN s.allowed THEN public.has_usage_credits_org(orgid => s.org_id, appid => s.app_id) END AS has_credits
FROM (
  SELECT
    o.org_id,
    o.app_id,
    o.app_allowed,
    o.org_allowed,
    (o.app_allowed IS TRUE OR (o.app_id IS NULL AND o.org_allowed IS TRUE)) AS allowed
  FROM (
    SELECT
      a.org_id,
      a.app_id,
      a.app_allowed,
      CASE WHEN a.app_allowed IS TRUE THEN NULL ELSE public.is_allowed_action_org_action(orgid => a.org_id, actions => a.actions) END AS org_allowed
    FROM (
      SELECT
        p.org_id,
        p.actions,
        p.app_id,
        public.is_allowed_action_org_action(orgid => p.org_id, actions => p.actions, appid => p.app_id) AS app_allowed
      FROM (
        SELECT
          :orgId::uuid AS org_id,
          :actions::public.action_type[] AS actions,
          :appId::character varying AS app_id
      ) p
      OFFSET 0
    ) a
    OFFSET 0
  ) o
  OFFSET 0
) s
