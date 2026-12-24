SELECT input.ord, public.is_paying_and_good_plan_org(orgid => input.org_id) AS is_paying_and_good_plan_org
FROM unnest(:orgIds::uuid[]) WITH ORDINALITY AS input(org_id, ord)
ORDER BY input.ord
