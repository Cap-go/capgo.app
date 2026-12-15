SELECT id, email, enable_notifications, opt_for_newsletters, email_preferences
FROM public.users
WHERE email ILIKE :emailPattern
LIMIT 2
