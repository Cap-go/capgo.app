#!/usr/bin/env bash
# Repair Capgo-EU migration history after a *_baseline.sql squash.
# Updates supabase_migrations history only — never runs baseline DDL.
#
# Usage:
#   bash scripts/repair-prod-migration-squash.sh --db-url 'postgresql://...'            # dry-run
#   bash scripts/repair-prod-migration-squash.sh --db-url 'postgresql://...' --execute  # apply repair
#
# Or with --linked (default), copy config.toml/migrations/templates into a temp workdir first:
#   (set -e; workdir="$(mktemp -d)"; trap 'rm -rf "$workdir"' EXIT; mkdir -p "$workdir/supabase"; cp "$PWD/backend/config.toml" "$workdir/supabase/"; cp -R "$PWD/backend/migrations" "$PWD/backend/templates" "$workdir/supabase/"; bunx supabase link --workdir "$workdir" --project-ref <PROJECT_REF>; test -f "$workdir/supabase/.temp/project-ref"; rm -rf "$PWD/backend/.temp"; mkdir -p "$PWD/backend/.temp"; cp -R "$workdir/supabase/.temp/." "$PWD/backend/.temp/")
#   bash scripts/repair-prod-migration-squash.sh --linked
#
# Optional:
#   --db-url 'postgresql://...'   # instead of --linked
#   --baseline 20261215120000     # default: the version of the only *_baseline.sql
#   --batch-size 80

set -euo pipefail

EXECUTE=0
DB_TARGET=(--linked)
BASELINE_VERSION=''
BATCH_SIZE=80
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BACKEND_DIR="${REPO_ROOT}/backend"
MIGRATIONS_DIR="${BACKEND_DIR}/migrations"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --execute) EXECUTE=1; shift ;;
    --dry-run) EXECUTE=0; shift ;;
    --linked) DB_TARGET=(--linked); shift ;;
    --local) DB_TARGET=(--local); shift ;;
    --db-url)
      [[ $# -ge 2 ]] || { echo "missing value for --db-url" >&2; exit 1; }
      DB_TARGET=(--db-url "$2"); shift 2
      ;;
    --baseline)
      [[ $# -ge 2 ]] || { echo "missing value for --baseline" >&2; exit 1; }
      BASELINE_VERSION="$2"; shift 2
      ;;
    --batch-size)
      [[ $# -ge 2 ]] || { echo "missing value for --batch-size" >&2; exit 1; }
      BATCH_SIZE="$2"; shift 2
      ;;
    -h|--help)
      sed -n '2,16p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown arg: $1" >&2
      exit 1
      ;;
  esac
done

for tool in bunx jq; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "$tool is required" >&2
    exit 1
  fi
done

mapfile -t LOCAL_FILES < <(find "$MIGRATIONS_DIR" -maxdepth 1 -type f -name '*.sql' | sort)
if [[ ${#LOCAL_FILES[@]} -eq 0 ]]; then
  echo "No local migrations under $MIGRATIONS_DIR" >&2
  exit 1
fi

declare -A LOCAL_VERSIONS=()
for file in "${LOCAL_FILES[@]}"; do
  base="$(basename "$file")"
  if [[ "$base" =~ ^([0-9]{14})_ ]]; then
    LOCAL_VERSIONS["${BASH_REMATCH[1]}"]=1
  fi
done

# Migrations added after the squash stay as normal files next to the baseline.
if [[ -z "$BASELINE_VERSION" ]]; then
  mapfile -t BASELINE_FILES < <(find "$MIGRATIONS_DIR" -maxdepth 1 -type f -name '[0-9]*_baseline.sql' | sort)
  if [[ ${#BASELINE_FILES[@]} -ne 1 ]]; then
    echo "Expected exactly one local *_baseline.sql for a squash repair, found ${#BASELINE_FILES[@]}." >&2
    echo "Pass --baseline <version> explicitly." >&2
    exit 1
  fi
  BASELINE_VERSION="$(basename "${BASELINE_FILES[0]}" | cut -c1-14)"
fi

if [[ -z "${LOCAL_VERSIONS[$BASELINE_VERSION]+x}" ]]; then
  echo "Baseline version $BASELINE_VERSION is not present locally." >&2
  exit 1
fi

if [[ "${DB_TARGET[0]}" == "--linked" && ! -f "${BACKEND_DIR}/.temp/project-ref" ]]; then
  printf -v QUOTED_BACKEND_DIR '%q' "$BACKEND_DIR"
  echo "No linked project found at ${BACKEND_DIR}/.temp/project-ref." >&2
  echo "Pass --db-url 'postgresql://...' or link through a copied --workdir first:" >&2
  echo "  (set -e; workdir=\"\$(mktemp -d)\"; trap 'rm -rf \"\$workdir\"' EXIT; mkdir -p \"\$workdir/supabase\"; cp ${QUOTED_BACKEND_DIR}/config.toml \"\$workdir/supabase/\"; cp -R ${QUOTED_BACKEND_DIR}/migrations ${QUOTED_BACKEND_DIR}/templates \"\$workdir/supabase/\"; bunx supabase link --workdir \"\$workdir\" --project-ref <PROJECT_REF>; test -f \"\$workdir/supabase/.temp/project-ref\"; rm -rf ${QUOTED_BACKEND_DIR}/.temp; mkdir -p ${QUOTED_BACKEND_DIR}/.temp; cp -R \"\$workdir/supabase/.temp/.\" ${QUOTED_BACKEND_DIR}/.temp/)" >&2
  exit 1
fi
if [[ "${DB_TARGET[0]}" == "--linked" ]]; then
  echo "Using linked project: $(cat "${BACKEND_DIR}/.temp/project-ref")"
fi

echo "Fetching remote migration list..."
# Supabase CLI v3 expects <workdir>/supabase/migrations and rejects config.toml
# content_path entries that resolve via symlink outside --workdir.
SUPABASE_WORKDIR="$(mktemp -d)"
LIST_OUT="$(mktemp)"
trap 'rm -rf "$SUPABASE_WORKDIR" "$LIST_OUT"' EXIT
mkdir -p "${SUPABASE_WORKDIR}/supabase"
cp "${BACKEND_DIR}/config.toml" "${SUPABASE_WORKDIR}/supabase/config.toml"
cp -R "${BACKEND_DIR}/migrations" "${SUPABASE_WORKDIR}/supabase/migrations"
if [[ -d "${BACKEND_DIR}/templates" ]]; then
  cp -R "${BACKEND_DIR}/templates" "${SUPABASE_WORKDIR}/supabase/templates"
fi
if [[ -d "${BACKEND_DIR}/.temp" ]]; then
  cp -R "${BACKEND_DIR}/.temp" "${SUPABASE_WORKDIR}/supabase/.temp"
fi
bunx supabase migration list --workdir "$SUPABASE_WORKDIR" "${DB_TARGET[@]}" >"$LIST_OUT"

# Only the Remote column: the output also lists local versions (the baseline), and counting
# them as remote would skip marking the baseline applied, so the next db push would run it.
# The CLI prints JSON when stdout is not a terminal, a table otherwise.
remote_versions() {
  if jq -e '.migrations' "$1" >/dev/null 2>&1; then
    jq -r '.migrations[].remote | select(test("^[0-9]{14}$"))' "$1" | sort -u
  else
    sed -E 's/\x1B\[[0-9;]*[A-Za-z]//g' "$1" \
      | awk -F'|' 'NF >= 3 { gsub(/[[:space:]]/, "", $2); if ($2 ~ /^[0-9]{14}$/) print $2 }' \
      | sort -u
  fi
}
mapfile -t REMOTE_VERSIONS < <(remote_versions "$LIST_OUT")

if [[ ${#REMOTE_VERSIONS[@]} -eq 0 ]]; then
  echo "Could not parse any remote migration versions from:" >&2
  cat "$LIST_OUT" >&2
  exit 1
fi

TO_REVERT=()
for version in "${REMOTE_VERSIONS[@]}"; do
  if [[ -z "${LOCAL_VERSIONS[$version]+x}" ]]; then
    TO_REVERT+=("$version")
  fi
done

TO_MARK_APPLIED=()
if ! printf '%s\n' "${REMOTE_VERSIONS[@]}" | grep -qxF "$BASELINE_VERSION"; then
  TO_MARK_APPLIED+=("$BASELINE_VERSION")
  # Marking the baseline applied skips everything in it: the database must already have the
  # last migration it squashes (named in its header), or the missing ones would never run.
  baseline_file="$(find "$MIGRATIONS_DIR" -maxdepth 1 -name "${BASELINE_VERSION}_*.sql" | head -1)"
  squashed_through="$(head -40 "$baseline_file" | grep -oE 'every migration up to [0-9]{14}' | grep -oE '[0-9]{14}' || true)"
  if [[ -n "$squashed_through" ]] && ! printf '%s\n' "${REMOTE_VERSIONS[@]}" | grep -qxF "$squashed_through"; then
    echo "The baseline squashes every migration up to $squashed_through, which this database has not applied." >&2
    echo "Deploy the last release before the squash here first, then run this again." >&2
    exit 1
  fi
fi

echo
echo "Local migrations: ${#LOCAL_VERSIONS[@]} (baseline $BASELINE_VERSION)"
echo "Remote versions parsed: ${#REMOTE_VERSIONS[@]}"
echo "Will mark reverted: ${#TO_REVERT[@]}"
echo "Will mark applied: ${#TO_MARK_APPLIED[@]}"
echo

if [[ ${#TO_REVERT[@]} -eq 0 && ${#TO_MARK_APPLIED[@]} -eq 0 ]]; then
  echo "Nothing to repair. History already matches the squash."
  exit 0
fi

run_repair() {
  local status="$1"
  shift
  local versions=("$@")
  local i=0
  local batch=()
  for version in "${versions[@]}"; do
    batch+=("$version")
    i=$((i + 1))
    if (( i % BATCH_SIZE == 0 )); then
      echo "-> migration repair --status $status (${#batch[@]} versions)"
      if (( EXECUTE == 1 )); then
        bunx supabase migration repair --workdir "$SUPABASE_WORKDIR" "${DB_TARGET[@]}" --status "$status" --yes "${batch[@]}"
      fi
      batch=()
    fi
  done
  if (( ${#batch[@]} > 0 )); then
    echo "-> migration repair --status $status (${#batch[@]} versions)"
    if (( EXECUTE == 1 )); then
      bunx supabase migration repair --workdir "$SUPABASE_WORKDIR" "${DB_TARGET[@]}" --status "$status" --yes "${batch[@]}"
    fi
  fi
}

# Baseline first: if a later step fails, the history still says the baseline is applied (db
# push won't run it) and a rerun only has the remaining old versions left to revert.
if (( ${#TO_MARK_APPLIED[@]} > 0 )); then
  echo "Marking baseline applied (no DDL)..."
  run_repair applied "${TO_MARK_APPLIED[@]}"
fi

if (( ${#TO_REVERT[@]} > 0 )); then
  echo "Reverting remote-only versions..."
  run_repair reverted "${TO_REVERT[@]}"
fi

if (( EXECUTE == 0 )); then
  echo
  echo "Dry-run only. Re-run with --execute to apply."
  exit 0
fi

echo
echo "Repair finished. Verifying..."
bunx supabase migration list --workdir "$SUPABASE_WORKDIR" "${DB_TARGET[@]}" >"$LIST_OUT"
mapfile -t REMOTE_AFTER < <(remote_versions "$LIST_OUT")
for version in "${REMOTE_AFTER[@]}"; do
  if [[ -z "${LOCAL_VERSIONS[$version]+x}" ]]; then
    echo "Remote version $version still has no local file." >&2
    exit 1
  fi
done
if ! printf '%s\n' "${REMOTE_AFTER[@]}" | grep -qxF "$BASELINE_VERSION"; then
  echo "Baseline $BASELINE_VERSION is not recorded as applied: db push would run it. Do not deploy." >&2
  exit 1
fi
echo "Remote history: ${#REMOTE_AFTER[@]} version(s), baseline $BASELINE_VERSION applied."
echo
echo "Check what db push would apply: never the baseline, only migrations newer than it"
echo "that this database has not run yet (none if it is up to date):"
printf -v QUOTED_BACKEND_DIR '%q' "$BACKEND_DIR"
printf -v QUOTED_DB_TARGET '%q ' "${DB_TARGET[@]}"
echo "  (set -e; workdir=\$(mktemp -d); trap 'rm -rf \"\$workdir\"' EXIT; mkdir -p \"\$workdir/supabase\"; cp ${QUOTED_BACKEND_DIR}/config.toml \"\$workdir/supabase/\"; cp -R ${QUOTED_BACKEND_DIR}/migrations ${QUOTED_BACKEND_DIR}/templates \"\$workdir/supabase/\"; if [ -d ${QUOTED_BACKEND_DIR}/.temp ]; then cp -R ${QUOTED_BACKEND_DIR}/.temp \"\$workdir/supabase/.temp\"; fi; bunx supabase db push --workdir \"\$workdir\" ${QUOTED_DB_TARGET}--dry-run)"
