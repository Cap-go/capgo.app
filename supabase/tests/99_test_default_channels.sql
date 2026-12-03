BEGIN;

SELECT set_config('request.jwt.claim.role', 'service_role', true);

SELECT plan(4);

SELECT tests.create_supabase_user('default_channels_user', 'default-channels@example.com');

INSERT INTO public.users (id, email, first_name)
VALUES (tests.get_supabase_uid('default_channels_user'), 'default-channels@example.com', 'Default');

-- POST /organization creates new orgs with the flag on.
INSERT INTO public.orgs (id, created_by, name, management_email, default_channels_enabled)
VALUES ('aaaaaaaa-0000-4000-8000-00000000d0c0', tests.get_supabase_uid('default_channels_user'), 'New org', 'default-channels@example.com', true);

-- An org that predates default channels keeps the column default (false).
INSERT INTO public.orgs (id, created_by, name, management_email)
VALUES ('aaaaaaaa-0000-4000-8000-00000000d0c1', tests.get_supabase_uid('default_channels_user'), 'Legacy org', 'default-channels@example.com');

INSERT INTO public.apps (app_id, icon_url, owner_org, name)
VALUES ('com.test.defaultchannels.new', '', 'aaaaaaaa-0000-4000-8000-00000000d0c0', 'new');

INSERT INTO public.apps (app_id, icon_url, owner_org, name)
VALUES ('com.test.defaultchannels.legacy', '', 'aaaaaaaa-0000-4000-8000-00000000d0c1', 'legacy');

SELECT results_eq(
    $$ SELECT name::text, public, allow_device_self_set, version IS NULL FROM public.channels
       WHERE app_id = 'com.test.defaultchannels.new' ORDER BY name $$,
    $$ VALUES ('beta', false, true, true), ('dev', false, true, true), ('production', true, true, true) $$,
    'a new org app starts with bundle-less beta, dev and default production channels'
);

SELECT is(
    (SELECT count(*) FROM public.channels WHERE app_id = 'com.test.defaultchannels.legacy'),
    0::bigint,
    'an existing org app gets no channel'
);

SELECT is(
    (SELECT default_upload_channel::text FROM public.apps WHERE app_id = 'com.test.defaultchannels.new'),
    'production',
    'uploads still default to the production channel'
);

SELECT is(
    (SELECT count(DISTINCT created_by) FROM public.channels WHERE app_id = 'com.test.defaultchannels.new'
       AND created_by = tests.get_supabase_uid('default_channels_user')),
    1::bigint,
    'default channels are attributed to the app owner'
);

SELECT * FROM finish();

ROLLBACK;
