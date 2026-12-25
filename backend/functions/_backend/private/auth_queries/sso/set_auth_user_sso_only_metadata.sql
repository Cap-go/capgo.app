UPDATE auth_cf.users
SET is_sso_user = true,
    encrypted_password = NULL,
    raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
      || jsonb_build_object(
        'provider', :primarySsoProvider::text,
        'providers', to_jsonb(:authorizedSsoProviders::text[])
      ),
    updated_at = now()
WHERE id = :userId
