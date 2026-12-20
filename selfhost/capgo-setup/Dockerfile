# capgo-setup: one-shot job of the self-host stack. Applies supabase/bootstrap.sql and
# Capgo's migrations to the database with psql (scripts/selfhost-setup.ts), then exits.
# Running it again applies only new migrations.
#
# It runs twice, around GoTrue, which creates its own tables in the schema auth_cf:
#
#   1. docker run --rm \
#        -e DATABASE_URL=postgresql://postgres:<password>@<host>:5432/postgres \
#        -e SUPABASE_ADMIN_URL=postgresql://supabase_admin:<password>@<host>:5432/postgres \
#        -e GOTRUE_DB_PASSWORD=<password of the role gotrue_cf> \
#        capgo-setup setup-db
#   2. start GoTrue as gotrue_cf with DB_NAMESPACE=auth_cf and wait until it is healthy
#   3. the same command without `setup-db`, with two other variables in place of
#      GOTRUE_DB_PASSWORD:
#        -e CAPGO_INTERNAL_URL=http://proxy   origin the database calls Capgo on
#        -e API_SECRET=<the Workers' API_SECRET>
#      After the migrations it writes what a new install needs and no migration creates:
#      those two settings, one plan without limits, and the RBAC catalog
#      (supabase/reference/rbac.sql).
#
# Step 3 alone (no GoTrue) also works: auth_cf then holds views of the auth tables, which is
# what local development and the capgo-workers smoke test use.
#
# The database must be the supabase/postgres image (17.6.1.143): the migrations create
# Supabase-only extensions. Tested by selfhost/capgo-setup/test/two-phase.sh.
#
# Build from the repository root: docker build -t capgo-setup -f selfhost/capgo-setup/Dockerfile .
# Built and tested by .github/workflows/selfhost_images.yml (nothing is published).

# Same Bun version as scripts/setup-bun.sh.
FROM oven/bun:1.3.11-alpine

LABEL org.opencontainers.image.source="https://github.com/Cap-go/capgo.app" \
      org.opencontainers.image.description="Capgo self-host setup: applies database migrations" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

RUN apk add --no-cache postgresql17-client

WORKDIR /app
COPY scripts/selfhost-setup.ts scripts/local-db.ts scripts/supabase-worktree-config.ts scripts/
COPY supabase/bootstrap.sql supabase/
COPY supabase/reference/ supabase/reference/
COPY supabase/migrations/ supabase/migrations/

# The base image's non-root user.
USER bun
ENTRYPOINT ["bun", "scripts/selfhost-setup.ts"]
