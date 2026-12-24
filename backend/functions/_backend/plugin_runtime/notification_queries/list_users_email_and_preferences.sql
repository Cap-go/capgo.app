SELECT
  users.id,
  users.email,
  users.email_preferences
FROM public.users
WHERE users.id = ANY(:userIds::uuid[])
