#!/usr/bin/env bash
# Logical backup of the XTAL database (the Supabase Free plan has no automatic backups).
#   XTAL_DATABASE_URL='postgresql://postgres:...@db.<ref>.supabase.co:5432/postgres' ./scripts/backup.sh [outdir]
# Needs pg_dump 17 (brew install libpq) -- or Docker, which this script uses as a fallback.
# The file holds everything needed to rebuild the game: players' password HASHES (not passwords), the money
# ledger and the invite table. Treat it like a secret: it is written mode 0600 and must never go in git.
# The restore procedure (and its rehearsal) is in docs/PRIVACY_AND_RECOVERY.md; the rehearsal is
# `npx tsx scripts/restore-rehearsal.ts` and passes against the local stack.
set -euo pipefail
: "${XTAL_DATABASE_URL:?set XTAL_DATABASE_URL to the XTAL database connection string}"
# Check the parsed host, not substrings in credentials, paths or query strings.
if ! node -e '
  try {
    const u = new URL(process.env.XTAL_DATABASE_URL);
    const postgres = u.protocol === "postgres:" || u.protocol === "postgresql:";
    const remote = u.hostname === "db.nabjcpynsvmafijknawd.supabase.co" && (!u.port || u.port === "5432");
    const local = (u.hostname === "127.0.0.1" || u.hostname === "localhost") && u.port === "55422";
    if (!postgres || (!remote && !local) || u.pathname !== "/postgres") process.exit(1);
  } catch { process.exit(1); }
'; then
  echo "refusing: target is not the XTAL database or its local stack" >&2
  exit 1
fi
out="${1:-$HOME/XTAL-private/backups}"
mkdir -p "$out"; chmod 700 "$out"
stamp="$(date -u +%Y%m%d-%H%M%SZ)"
file="$out/xtal-$stamp.sql"
dump() {
  if command -v pg_dump >/dev/null 2>&1; then pg_dump "$@"
  else docker run --rm -i postgres:17 pg_dump "$@"; fi
}
umask 077
# A single pg_dump uses one transaction snapshot across auth and game tables.
# Table patterns select both schemas because pg_dump ignores -n when -t is used.
trap 'rm -f "$file"' EXIT
dump --data-only --no-owner --no-privileges \
  -t 'auth.users' -t 'auth.identities' -t 'public.*' -t 'xtal_private.*' \
  "$XTAL_DATABASE_URL" > "$file"
# Sanity: the dump must contain the ledger and players, or it is not a usable backup.
grep -q '^COPY public.ledger ' "$file" && grep -q '^COPY auth.users ' "$file" || { echo "backup looks incomplete; deleting" >&2; rm -f "$file"; exit 1; }
gzip -9 "$file"
trap - EXIT
echo "wrote ${file}.gz ($(du -h "${file}.gz" | cut -f1)); keep a copy off this machine"
