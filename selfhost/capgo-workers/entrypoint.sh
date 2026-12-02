#!/bin/sh
# capgo-workers entrypoint: writes workerd's config from the environment, then runs workerd in
# the foreground (it drains on SIGTERM). Extra arguments go to `workerd serve`.
set -eu

data_dir="${CAPGO_DATA_DIR:-/data}"
config=/tmp/capgo-workers/config.capnp

bun /app/render-config.ts /app/workers/plan.json "$config" "$data_dir"
# --experimental: workerd's bundled KV, queues, cron and R2 Workers and the cache are experimental.
exec workerd serve --experimental --verbose "$config" config "$@"
