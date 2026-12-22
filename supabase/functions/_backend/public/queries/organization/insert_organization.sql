INSERT INTO public.orgs (
  id,
  name,
  created_by,
  management_email,
  website,
  onboarding,
  default_channels_enabled,
  created_via_apikey_rbac_id
)
VALUES (
  :id::uuid,
  :name::varchar,
  :createdBy::uuid,
  :managementEmail::varchar,
  :website::nullable(varchar),
  :onboarding::jsonb,
  true,
  :createdViaApikeyRbacId::nullable(uuid)
)
