INSERT INTO public.users (
  id, email, first_name, last_name, country,
  enable_notifications, opt_for_newsletters, created_via_invite
)
VALUES (
  :id, :email, :firstName, :lastName, :country::nullable(text),
  :enableNotifications, :optForNewsletters, :createdViaInvite
)
RETURNING *
