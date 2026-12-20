SELECT public.is_allowed_action_org_action(orgid => :orgId, actions => :actions::public.action_type[], appid => :appId) AS allowed
