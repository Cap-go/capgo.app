INSERT INTO public.orgs (
  id,
  name,
  created_by,
  management_email,
  website,
  onboarding,
  default_channels_enabled
)
VALUES (
  :id::uuid,
  :name::varchar,
  :createdBy::uuid,
  :managementEmail::varchar,
  :website::nullable(varchar),
  :onboarding::jsonb,
  true
)
