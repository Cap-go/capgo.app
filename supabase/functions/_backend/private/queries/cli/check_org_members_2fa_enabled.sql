SELECT *
FROM public.check_org_members_2fa_enabled(org_id => :orgId::uuid)
LIMIT 1000
