UPDATE public.users
SET email_preferences = :emailPreferences::jsonb,
    enable_notifications = :enableNotifications::boolean,
    opt_for_newsletters = :optForNewsletters::boolean
WHERE id = :userId::uuid
RETURNING id, email, enable_notifications, opt_for_newsletters, email_preferences
