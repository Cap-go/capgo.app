#!/usr/bin/env bash
# Starts (or stops) one S3 server candidate for the conformance suite, with throwaway credentials.
#
#   s3-server.sh start <minio|rustfs|seaweedfs|garage>   prints S3_* lines for the suite's env
#   s3-server.sh stop
#
# Locally: eval "$(./s3-server.sh start rustfs | sed 's/^/export /')". In CI the lines go to
# $GITHUB_ENV. The container r2-shim-s3 runs with --rm and no restart policy: stopping it drops its data.
set -euo pipefail

NAME=r2-shim-s3
PORT="${S3_PORT:-19000}"
BUCKET=capgo-r2

# Pinned images. The official minio/minio images no longer pull; pgsty/minio is a community build.
MINIO_IMAGE=pgsty/minio:RELEASE.2026-08-04T00-00-00Z
RUSTFS_IMAGE=rustfs/rustfs:1.0.7
SEAWEEDFS_IMAGE=chrislusf/seaweedfs:4.56
GARAGE_IMAGE=dxflrs/garage:v2.6.0

# Garage wants a GK + 24 hex key id and a 64 hex secret; the others take anything.
ACCESS_KEY="GK$(openssl rand -hex 12)"
SECRET_KEY="$(openssl rand -hex 32)"
REGION=us-east-1

wait_http() {
  for _ in $(seq 1 60); do
    if curl -s -o /dev/null "http://127.0.0.1:$PORT/"; then return 0; fi
    sleep 1
  done
  docker logs "$NAME" >&2 || true
  echo "S3 server did not answer on port $PORT" >&2
  return 1
}

start_minio() {
  docker run -d --rm --name "$NAME" -p "127.0.0.1:$PORT:9000" \
    -e MINIO_ROOT_USER="$ACCESS_KEY" -e MINIO_ROOT_PASSWORD="$SECRET_KEY" \
    "$MINIO_IMAGE" server /data >/dev/null
}

start_rustfs() {
  docker run -d --rm --name "$NAME" -p "127.0.0.1:$PORT:9000" \
    -e RUSTFS_ACCESS_KEY="$ACCESS_KEY" -e RUSTFS_SECRET_KEY="$SECRET_KEY" \
    "$RUSTFS_IMAGE" >/dev/null
}

start_seaweedfs() {
  local config
  config="$(mktemp -d)"
  chmod 755 "$config"
  cat >"$config/s3.json" <<EOF
{"identities":[{"name":"conformance","credentials":[{"accessKey":"$ACCESS_KEY","secretKey":"$SECRET_KEY"}],"actions":["Admin","Read","Write","List","Tagging"]}]}
EOF
  chmod 644 "$config/s3.json"
  docker run -d --rm --name "$NAME" -p "127.0.0.1:$PORT:8333" -v "$config:/config:ro" \
    "$SEAWEEDFS_IMAGE" server -s3 -s3.port=8333 -s3.config=/config/s3.json -dir=/data >/dev/null
}

start_garage() {
  local config
  config="$(mktemp -d)"
  chmod 755 "$config"
  cat >"$config/garage.toml" <<EOF
metadata_dir = "/var/lib/garage/meta"
data_dir = "/var/lib/garage/data"
db_engine = "sqlite"
replication_factor = 1
rpc_bind_addr = "[::]:3901"
rpc_public_addr = "127.0.0.1:3901"
rpc_secret = "$(openssl rand -hex 32)"

[s3_api]
s3_region = "garage"
api_bind_addr = "[::]:3900"
root_domain = ".s3.garage.localhost"
EOF
  chmod 644 "$config/garage.toml"
  docker run -d --rm --name "$NAME" -p "127.0.0.1:$PORT:3900" -v "$config/garage.toml:/etc/garage.toml:ro" \
    "$GARAGE_IMAGE" >/dev/null
  local node=""
  for _ in $(seq 1 30); do
    node="$(docker exec "$NAME" /garage node id -q 2>/dev/null | cut -d@ -f1)" && [ -n "$node" ] && break
    sleep 1
  done
  docker exec "$NAME" /garage layout assign -z dc1 -c 1G "$node" >/dev/null
  docker exec "$NAME" /garage layout apply --version 1 >/dev/null
  docker exec "$NAME" /garage key import --yes -n conformance "$ACCESS_KEY" "$SECRET_KEY" >/dev/null
  docker exec "$NAME" /garage bucket create "$BUCKET" >/dev/null
  docker exec "$NAME" /garage bucket allow --read --write --owner "$BUCKET" --key conformance >/dev/null
  REGION=garage
}

case "${1:-}" in
  start)
    candidate="${2:?usage: s3-server.sh start <minio|rustfs|seaweedfs|garage>}"
    docker stop "$NAME" >/dev/null 2>&1 || true
    "start_$candidate"
    wait_http
    echo "S3_CANDIDATE=$candidate"
    echo "S3_ENDPOINT=http://127.0.0.1:$PORT"
    echo "S3_REGION=$REGION"
    echo "S3_ACCESS_KEY_ID=$ACCESS_KEY"
    echo "S3_SECRET_ACCESS_KEY=$SECRET_KEY"
    echo "S3_BUCKET=$BUCKET"
    ;;
  stop)
    docker stop "$NAME" >/dev/null 2>&1 || true
    ;;
  *)
    echo "usage: s3-server.sh start <minio|rustfs|seaweedfs|garage> | stop" >&2
    exit 2
    ;;
esac
