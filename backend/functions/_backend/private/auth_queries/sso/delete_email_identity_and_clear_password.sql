WITH deleted_identity AS (
  DELETE FROM auth_cf.identities
  WHERE id = :identityId
    AND user_id = :userId
    AND provider = 'email'
  RETURNING user_id, id AS deleted_identity_id
),
updated_user AS (
  UPDATE auth_cf.users
  SET encrypted_password = NULL,
      updated_at = now()
  WHERE id IN (SELECT user_id FROM deleted_identity)
  RETURNING id
)
SELECT deleted_identity_id
FROM deleted_identity
WHERE EXISTS (SELECT 1 FROM updated_user)
