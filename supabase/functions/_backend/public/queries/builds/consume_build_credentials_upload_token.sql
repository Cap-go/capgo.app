WITH pruned AS (
  DELETE FROM public.build_credentials_upload_token_uses
  WHERE nonce IN (
    SELECT nonce FROM public.build_credentials_upload_token_uses
    WHERE expires_at < now()
    ORDER BY expires_at
    LIMIT 100
  )
)
INSERT INTO public.build_credentials_upload_token_uses (nonce, app_id, expires_at)
VALUES (:nonce, :appId, to_timestamp(:expSeconds))
ON CONFLICT (nonce) DO NOTHING
RETURNING nonce
