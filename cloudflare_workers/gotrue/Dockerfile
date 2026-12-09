# Our GoTrue fork, Cap-go/auth: upstream v2.199.0 (the release hosted Supabase
# Auth runs for our project) plus Capgo's patch, where a passkey sign-in counts
# as password and 2FA (aal2, user verification required). Built from source at
# a pinned commit; `wrangler deploy` pushes the image to Cloudflare's registry.
# To bump: merge into the fork's capgo/<version> branch, then update
# GOTRUE_COMMIT and GOTRUE_VERSION (docs/gotrue-cloudflare.md).
FROM golang:1.27.4-alpine3.23 AS build
ARG GOTRUE_COMMIT=2002ca4e976a0345a51d2886975648c7b6f16803
ARG GOTRUE_VERSION=2.199.0-capgo.1
RUN apk add --no-cache git make
WORKDIR /go/src/github.com/supabase/auth
RUN git init -q . \
  && git fetch -q --depth 1 https://github.com/Cap-go/auth.git "$GOTRUE_COMMIT" \
  && git checkout -q FETCH_HEAD
RUN RELEASE_VERSION="$GOTRUE_VERSION" GOOS=linux make auth

# Same runtime as the upstream image: alpine, user supabase (uid 1000), and the
# default command runs the migrations, then serves.
FROM alpine:3.24
RUN adduser -D -u 1000 supabase && apk add --no-cache ca-certificates
COPY --from=build /go/src/github.com/supabase/auth/auth /usr/local/bin/auth
COPY --from=build /go/src/github.com/supabase/auth/migrations /usr/local/etc/auth/migrations/
RUN ln -s /usr/local/bin/auth /usr/local/bin/gotrue
ENV GOTRUE_DB_MIGRATIONS_PATH=/usr/local/etc/auth/migrations
# Supabase root CAs (2021 and 2025, from the Supabase CLI) for sslmode=verify-full.
COPY supabase-ca.crt /etc/ssl/certs/supabase-ca.crt
USER supabase
CMD ["auth"]
LABEL capgo.config-rev="2026-12-09 GOTRUE_JWT_KEYS without the hosted Auth key: a new image restarts the container, which reads vars only at start"
