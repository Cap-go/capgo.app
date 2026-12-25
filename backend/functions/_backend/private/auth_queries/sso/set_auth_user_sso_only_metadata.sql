UPDATE auth_cf.users
SET is_sso_user = true,
    encrypted_password = NULL,
    raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
      || jsonb_build_object(
        'provider', :primarySsoProvider::text,
        'providers', to_jsonb(:authorizedSsoProviders::text[])
      ),
    confirmation_token = '',
    recovery_token = '',
    reauthentication_token = '',
    email_change = '',
    email_change_token_new = '',
    email_change_token_current = '',
    email_change_confirm_status = 0,
    updated_at = now()
WHERE id = :userId
