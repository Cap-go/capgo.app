### Adding Supabase Migration

To make changes to the database schema in your Supabase project, follow these steps to create and apply migrations:

1. **Create a New Migration:**

   Supabase CLI expects `<workdir>/supabase/migrations`. Use a temporary `--workdir` symlink pointing `supabase` to `backend` so the new file is created in `backend/migrations/`. Replace `migration_name` with a descriptive name for your migration.

```bash
(
  workdir="$(mktemp -d)"
  trap 'rm -rf "$workdir"' EXIT
  ln -s "$PWD/backend" "$workdir/supabase"
  bunx supabase migration new --workdir "$workdir" migration_name
)
```
This will create a new migration file in the `backend/migrations` directory.

2. **Edit The Migrations File**

Open the newly created migration file in the `backend/migrations` directory. Inside this file, define the changes you want to make to the database schema. You can create tables, add columns, modify constraints, and perform other schema-related tasks.

Be careful when editing migration files and ensure that your changes are correct. Migrations are versioned, and incorrect changes can lead to database inconsistencies.


3. **Run Local DB and Apply Migrations:**

Before pushing your migration to the main branch, start the local database and apply pending migrations in `backend/migrations`:

```bash
bun run db:up -- --auth
bun run db:provision
```

`db:provision` applies every pending migration in `backend/migrations` and prints the connection URL.
Start GoTrue (`--auth`) before the first `db:provision`: GoTrue creates its `auth` tables when it starts,
and a database provisioned without it gets stand-in tables that GoTrue's migrations cannot build on.
If that happened, start again from a fresh database with `bun run reset`.

`supabase migration new` works with the symlink in step 1. For direct `bunx supabase` CLI commands that read `config.toml` (such as `migration list`, `migration repair`, or `db push`), copy `config.toml`, `migrations`, and `templates` (plus `.temp` if linked) into a real `$workdir/supabase` directory instead of symlinking it: Supabase CLI v3 rejects `content_path` entries that resolve outside `--workdir`.


4. **Commit and Push:**

Once you're confident that the migration works correctly, commit the migration file and push it to your GitHub repository's `main` branch.

**Important:** Once a migration has been pushed to the main branch, it should be treated as immutable. Do not modify existing migrations from the main branch to make corrections or updates. Instead, create new migrations to address any issues or changes to the database schema.

5. **Automated Deployment:**

Our CI/CD workflow will automatically deploy the migration to the production database when changes are pushed to the `main` branch. You don't need to manually apply migrations on the production database


6. **Reset Local Supabase DB (Optional):**

If needed, you can reset the local database to its initial state:

```bash
bun run reset
```

This command will clear all data and revert schema changes made to the local database, restoring it to its initial state.


By following these steps, you can safely add and deploy Supabase migration changes to your project's database schema.
