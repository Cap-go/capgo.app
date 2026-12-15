-- Nothing may write to Supabase Storage any more: app icons, avatars and org
-- logos live in R2 (Cap-go/capgo.app#3922), bundles have gone to R2 through
-- presigned URLs for years, and the backend stopped reading or cleaning the
-- legacy buckets (Cap-go/capgo.app#4585).
--
-- These policies were the last way in for clients (anon or authenticated, user
-- JWT or API key). Only CLIs older than 8.90.1 still used them, to upload app
-- icons into `images`; those icons are no longer shown, so the upload now fails
-- instead (`app add` continues without an icon). Read access goes too: `images`
-- is empty and nothing reads `apps`.
--
-- Service-role access (admin scripts, local `supabase start` bundle storage)
-- bypasses RLS and is unchanged. The buckets and their leftover objects stay
-- until Supabase Storage is removed.

DROP POLICY IF EXISTS "Allow user or apikey to delete they own folder in apps" ON storage.objects;
DROP POLICY IF EXISTS "Allow user or apikey to insert they own folder in apps" ON storage.objects;
DROP POLICY IF EXISTS "Allow user or apikey to read they own folder in apps" ON storage.objects;
DROP POLICY IF EXISTS "Allow user or apikey to update they own folder in apps" ON storage.objects;

DROP POLICY IF EXISTS "Allow user or apikey to delete they own folder in images" ON storage.objects;
DROP POLICY IF EXISTS "Allow user or apikey to insert they own folder in images" ON storage.objects;
DROP POLICY IF EXISTS "Allow user or apikey to read they own folder in images" ON storage.objects;
DROP POLICY IF EXISTS "Allow user or apikey to update they own folder in images" ON storage.objects;
