INSERT INTO public.sso_provider_org_links (sso_provider_id, org_id, linked_by)
VALUES (:providerId, :orgId, :linkedBy::nullable(uuid))
RETURNING sso_provider_id AS provider_id, org_id, role_mapping, created_at
