INSERT INTO public.users (
  id, email, first_name, last_name, country,
  enable_notifications, opt_for_newsletters
)
VALUES (
  :id, :email, :firstName, :lastName, :country::nullable(text),
  :enableNotifications, :optForNewsletters
)
RETURNING *
