DELETE FROM auth_cf.identities
WHERE user_id = :userId
  AND provider <> ALL(:authorizedSsoProviders::text[])
