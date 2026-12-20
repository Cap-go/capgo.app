SELECT EXISTS (
  SELECT 1
  FROM public.to_delete_accounts
  WHERE account_id = :userId::uuid
) AS deletion_scheduled
