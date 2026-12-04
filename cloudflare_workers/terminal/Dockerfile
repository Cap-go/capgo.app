FROM docker.io/cloudflare/sandbox:1.0.3 AS sandbox-tools

FROM node:24-trixie-slim

COPY --from=sandbox-tools /usr/local/bin/sandbox-shim /usr/local/bin/sandbox-shim

USER root
# The egress interception CA is written by Cloudflare at runtime; the worker adds it to the
# trust store when the container starts (buildTrustEgressCaScript) and sets
# NODE_EXTRA_CA_CERTS on each command.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl git \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /workspace/project /usr/local/share/ca-certificates \
  # Code sync metadata (GIT_DIR): root only, outside anything the sandbox user can write.
  && mkdir -p -m 700 /var/lib/capgo-git \
  # Keep /workspace root-owned so uid 1000 cannot replace /workspace/project with a symlink.
  && chown 0:0 /workspace \
  && chmod 755 /workspace \
  && chown 1000:1000 /workspace/project

ENV NODE_EXTRA_CA_CERTS=/etc/cloudflare/certs/cloudflare-containers-ca.crt

USER 1000
WORKDIR /workspace/project
CMD ["sleep", "infinity"]
