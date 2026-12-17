# Local Postgres for `bun run db:up` and the CI jobs that use it: Postgres 18 like production
# (PlanetScale runs 18), not the Supabase image.
#
# - pg_cron: the only non-contrib extension the migrations need.
# - pgextwlist: lets the non-superuser `postgres` role create the listed extensions, the way
#   PlanetScale does (initdb/00-platform.sql makes `postgres` a non-superuser, as there).
# - pgtap, plpgsql_check: test and lint only (`db:test`, `db:lint`); not on PlanetScale.
FROM postgres:18-bookworm

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    postgresql-18-cron \
    postgresql-18-pgextwlist \
    postgresql-18-pgtap \
    postgresql-18-plpgsql-check \
  && rm -rf /var/lib/apt/lists/*

COPY initdb/ /docker-entrypoint-initdb.d/

# The entrypoint supports running as postgres: the image's data directory already belongs to it.
USER postgres

CMD ["postgres", \
  "-c", "shared_preload_libraries=pg_cron,pg_stat_statements", \
  "-c", "cron.database_name=postgres", \
  "-c", "session_preload_libraries=pgextwlist", \
  "-c", "extwlist.extensions=btree_gin,btree_gist,citext,moddatetime,pg_cron,pg_stat_statements,pg_trgm,pgcrypto,pgtap,plpgsql_check,unaccent,uuid-ossp"]
