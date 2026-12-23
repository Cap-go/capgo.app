SELECT id, email, first_name, last_name, country, discord_username, format_locale, enable_notifications, opt_for_newsletters, email_preferences, image_url, created_at
FROM public.users
WHERE id = :userId
