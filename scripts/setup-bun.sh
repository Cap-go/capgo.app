#!/usr/bin/env bash

set -euo pipefail

BUN_VERSION="1.5.0"

case "$(uname -s):$(uname -m)" in
  "Darwin:arm64")
    asset_name="bun-darwin-aarch64.zip"
    asset_sha256="f194c2c97c18cf3b1e55b5be86bcc6f31d8fb614e196da266986df44027e6e67"
    ;;
  "Darwin:x86_64")
    asset_name="bun-darwin-x64.zip"
    asset_sha256="02fc11bf84ae4fc0ff8b63e744f4e25599a277109e144f65b0e2f491bc9e29d5"
    ;;
  "Linux:aarch64" | "Linux:arm64")
    asset_name="bun-linux-aarch64.zip"
    asset_sha256="24f0230bcb70747cf48920197a22ba4e057d67636381a3a764b6a77f7062f159"
    ;;
  "Linux:x86_64")
    asset_name="bun-linux-x64.zip"
    asset_sha256="a88270d43012c3dd0bf41f1977af753851c383b179c889ae1dba822c43533b8e"
    ;;
  *)
    echo "Unsupported Bun platform: $(uname -s) $(uname -m)" >&2
    exit 1
    ;;
esac

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT

archive_path="$tmp_dir/$asset_name"
extract_path="$tmp_dir/extract"
asset_url="https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/${asset_name}"

download_attempts=5
download_ok=0
for attempt in $(seq 1 "$download_attempts"); do
  if curl --retry 3 --retry-delay 2 --retry-all-errors -fsSL "$asset_url" -o "$archive_path"; then
    download_ok=1
    break
  fi
  echo "Bun download failed (attempt ${attempt}/${download_attempts}), retrying..." >&2
  sleep $((attempt * 2))
done

if [ "$download_ok" -ne 1 ]; then
  echo "Failed to download Bun from $asset_url after ${download_attempts} attempts" >&2
  exit 1
fi

if command -v shasum >/dev/null 2>&1; then
  echo "$asset_sha256  $archive_path" | shasum -a 256 -c -
else
  echo "$asset_sha256  $archive_path" | sha256sum -c -
fi

unzip -q "$archive_path" -d "$extract_path"

mkdir -p "$HOME/.bun/bin"
bun_binary_path="$(find "$extract_path" -type f -name bun | head -n 1)"

if [ -z "$bun_binary_path" ]; then
  echo "Bun binary not found in $asset_name" >&2
  exit 1
fi

install -m 755 "$bun_binary_path" "$HOME/.bun/bin/bun"
ln -sf "$HOME/.bun/bin/bun" "$HOME/.bun/bin/bunx"
if [ -n "${GITHUB_PATH:-}" ]; then
  echo "$HOME/.bun/bin" >> "$GITHUB_PATH"
fi
export PATH="$HOME/.bun/bin:$PATH"

bun --version
