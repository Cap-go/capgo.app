-- Default channels for every org: apps created from now on in an existing org
-- also get the default production channel, not only apps in orgs created after
-- the feature shipped. Existing apps are untouched (the trigger only runs on
-- app insert).
--
-- The column default stays false on purpose: the only org creation path
-- (POST /organization) already sets the flag, and the false default keeps
-- seed and test orgs free of extra channels.

UPDATE public.orgs
SET default_channels_enabled = true
WHERE default_channels_enabled IS NOT TRUE;

COMMENT ON COLUMN public.orgs.default_channels_enabled IS
  'When true, apps created in this org get a default production channel. On for every org created through POST /organization and every org that existed when default channels were extended to all orgs.';
