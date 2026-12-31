WITH auth_user AS (
  SELECT au.id
  FROM auth_cf.users au
  WHERE au.id = :userId
  FOR UPDATE
), public_user AS (
  SELECT pu.id
  FROM public.users pu
  WHERE pu.id = :userId
  FOR UPDATE
)
SELECT
  (SELECT count(*)::int FROM auth_user) AS auth_rows,
  (SELECT count(*)::int FROM public_user) AS public_rows
