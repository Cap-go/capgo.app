UPDATE public.app_code_sync
SET ciphertext = :ciphertext, key_version = :keyVersion
WHERE app_id = :appId AND key_version = :expectedKeyVersion
