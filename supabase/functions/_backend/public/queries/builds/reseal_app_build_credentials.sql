UPDATE public.app_build_credentials
SET ciphertext = :ciphertext, key_version = :keyVersion
WHERE id = :id AND key_version = :expectedKeyVersion AND ciphertext = :expectedCiphertext
RETURNING ciphertext
