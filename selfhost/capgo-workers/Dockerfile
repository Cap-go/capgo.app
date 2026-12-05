# capgo-workers: Capgo's api, plugin and files Workers on self-hosted workerd, in one process
# (ports 8787, 8788, 8789), for the self-host stack. Capgo Cloud does not use it.
#
#   docker run -d -v capgo-workers:/data -p 8787:8787 -p 8788:8788 -p 8789:8789 \
#     -e DATABASE_URL=postgresql://postgres:<password>@<host>:5432/postgres \
#     -e API_SECRET=... -e SUPABASE_URL=https://<domain> ... ghcr.io/cap-go/capgo-workers
#
# The build writes workerd's config template (render-config.ts); at start entrypoint.sh (plain
# sh) checks the environment and keeps the bindings of the settings that are set (variables:
# docs/selfhost-workers.md). /data holds the Durable Object, KV, queue and cron state.
# The final image is Debian slim, workerd and the bundles: no Node, no bun.
#
# Build from the repository root: docker build -f selfhost/capgo-workers/Dockerfile .
# Built, smoke-tested and published by .github/workflows/selfhost_images.yml.

# Same Bun version as scripts/setup-bun.sh.
FROM oven/bun:1.3.11-slim AS bun

# Bundles the Workers like the deploy does (wrangler needs Node), writes the plan and the
# config template. Source maps and wrangler's README stay behind.
FROM node:24-slim AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s /usr/local/bin/bun /usr/local/bin/bunx
WORKDIR /src
COPY package.json bun.lock bunfig.toml ./
COPY patches/ patches/
COPY cli/package.json cli/
COPY packages/ packages/
# Not --frozen-lockfile: the main CI and deploys install with plain `bun install`, so a pull
# request whose bun.lock is slightly stale passes everywhere else. Failing only here sent
# unrelated pull requests red on self-host checks; lockfile drift is not a self-host problem.
RUN bun install --ignore-scripts
COPY cloudflare_workers/ cloudflare_workers/
COPY supabase/functions/ supabase/functions/
COPY messages/ messages/
COPY cli/src/ cli/src/
COPY scripts/generate-plugin-route-hosts.ts scripts/
COPY scripts/selfhost/ scripts/selfhost/
COPY selfhost/r2-shim/src/ selfhost/r2-shim/src/
COPY selfhost/capgo-workers/render-config.ts selfhost/capgo-workers/
RUN bun scripts/selfhost/workers-plan.ts /out/workers \
    && bun selfhost/capgo-workers/render-config.ts /out/workers/plan.json /out/workers/config.template.capnp \
    && find /out/workers \( -name '*.map' -o -name README.md -o -name plan.json \) -delete

# workerd's native binary for this architecture. The version is the one the R2 shim's
# conformance suite pins (selfhost/r2-shim/README.md): upgrade both together.
FROM bun AS workerd
ARG TARGETARCH
ARG WORKERD_VERSION=1.20261129.1
WORKDIR /tmp/workerd
RUN case "$TARGETARCH" in \
      amd64) pkg=linux-64 ;; \
      arm64) pkg=linux-arm64 ;; \
      *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac \
    && bun add --exact "@cloudflare/workerd-$pkg@$WORKERD_VERSION" \
    && cp "node_modules/@cloudflare/workerd-$pkg/bin/workerd" /workerd

FROM debian:bookworm-slim
LABEL org.opencontainers.image.source="https://github.com/Cap-go/capgo.app" \
      org.opencontainers.image.description="Capgo self-host: the api, plugin and files Workers on workerd" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --home-dir /app --shell /usr/sbin/nologin capgo \
    && mkdir -p /data /app/run \
    && chown capgo:capgo /data /app/run
COPY --from=workerd /workerd /usr/local/bin/workerd
COPY --from=build /out/workers /app/workers
COPY selfhost/capgo-workers/entrypoint.sh /app/

USER capgo
VOLUME /data
EXPOSE 8787 8788 8789
ENTRYPOINT ["/app/entrypoint.sh"]
