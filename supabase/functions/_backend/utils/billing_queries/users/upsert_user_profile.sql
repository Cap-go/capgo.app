INSERT INTO public.users (id, email, first_name, last_name, enable_notifications, opt_for_newsletters, country, onboarding)
VALUES (:id::uuid, :email, :firstName, :lastName, true, :optForNewsletters, :country::nullable(text), :onboarding::jsonb)
ON CONFLICT (id) DO UPDATE SET
  email = EXCLUDED.email,
  first_name = EXCLUDED.first_name,
  last_name = EXCLUDED.last_name,
  enable_notifications = EXCLUDED.enable_notifications,
  opt_for_newsletters = EXCLUDED.opt_for_newsletters
