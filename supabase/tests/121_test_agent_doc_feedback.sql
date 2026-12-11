BEGIN;

SELECT plan(10);

SELECT has_table(
    'public', 'agent_doc_feedback', 'agent_doc_feedback table exists'
);

SELECT ok(
    (
        SELECT c.relrowsecurity
        FROM pg_catalog.pg_class AS c
        WHERE c.oid = 'public.agent_doc_feedback'::regclass
    ),
    'RLS is enabled on agent_doc_feedback'
);

SELECT policies_are(
    'public',
    'agent_doc_feedback',
    ARRAY['Deny all direct access'],
    'only the deny all policy exists on agent_doc_feedback'
);

SELECT ok(
    NOT pg_catalog.has_table_privilege(
        'anon', 'public.agent_doc_feedback', 'SELECT,INSERT,UPDATE,DELETE'
    )
    AND NOT pg_catalog.has_table_privilege(
        'authenticated',
        'public.agent_doc_feedback',
        'SELECT,INSERT,UPDATE,DELETE'
    ),
    'anon and authenticated have no table privileges'
);

SELECT ok(
    pg_catalog.has_table_privilege(
        'service_role', 'public.agent_doc_feedback', 'SELECT,INSERT,UPDATE'
    ),
    'service_role can read and write agent_doc_feedback'
);

SELECT lives_ok(
    $$INSERT INTO public.agent_doc_feedback
        (page_path, page_url, kind, message, message_hash, source)
      VALUES
        ('/docs/test', 'https://capgo.app/docs/test', 'question', 'pgtap row', 'pgtap-hash', 'cli')$$,
    'a valid feedback row can be inserted'
);

SELECT throws_ok(
    $$INSERT INTO public.agent_doc_feedback
        (page_path, page_url, kind, message, message_hash, source)
      VALUES
        ('/docs/test', 'https://capgo.app/docs/test', 'rant', 'bad kind', 'pgtap-hash-2', 'cli')$$,
    '23514',
    NULL,
    'kind outside the allowed list is rejected'
);

SELECT throws_ok(
    $$INSERT INTO public.agent_doc_feedback
        (page_path, page_url, kind, message, message_hash, source)
      VALUES
        ('/docs/test', 'https://capgo.app/docs/test', 'bug', 'bad source', 'pgtap-hash-3', 'web')$$,
    '23514',
    NULL,
    'source outside mcp or cli is rejected'
);

SET LOCAL ROLE authenticated;

SELECT throws_ok(
    $$SELECT count(*) FROM public.agent_doc_feedback$$,
    '42501',
    NULL,
    'authenticated cannot read agent_doc_feedback'
);

RESET ROLE;

SET LOCAL ROLE anon;

SELECT throws_ok(
    $$INSERT INTO public.agent_doc_feedback
        (page_path, page_url, kind, message, message_hash, source)
      VALUES
        ('/docs/test', 'https://capgo.app/docs/test', 'question', 'anon row', 'pgtap-hash-4', 'cli')$$,
    '42501',
    NULL,
    'anon cannot insert into agent_doc_feedback'
);

RESET ROLE;

SELECT * FROM finish();

ROLLBACK;
