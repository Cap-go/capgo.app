INSERT INTO public.users (id, email, first_name, last_name, enable_notifications, opt_for_newsletters, country)
VALUES (:id, :email, :firstName::nullable(text), :lastName::nullable(text), true, true, :country::nullable(text))
ON CONFLICT (id) DO UPDATE
SET email = EXCLUDED.email
WHERE public.users.email IS DISTINCT FROM EXCLUDED.email
