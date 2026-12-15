INSERT INTO public.org_custom_domains (org_id, hostname)
VALUES (:orgId::uuid, :hostname)
ON CONFLICT DO NOTHING
RETURNING org_id
