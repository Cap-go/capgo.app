UPDATE public.groups
SET name = :name,
    description = :description::nullable(text)
WHERE groups.id = :groupId
RETURNING id, org_id, name, description, is_system, created_by, created_at
