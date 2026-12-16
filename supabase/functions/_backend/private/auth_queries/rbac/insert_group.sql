INSERT INTO public.groups (org_id, name, description, created_by, is_system)
VALUES (:orgId, :name, :description::nullable(text), :createdBy, false)
RETURNING id, org_id, name, description, is_system, created_by, created_at
