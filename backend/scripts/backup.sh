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
case "$XTAL_DATABASE_URL" in *nabjcpynsvmafijknawd*|*127.0.0.1*|*localhost*) ;; *) echo "refusing: this URL is not the XTAL project or the local stack" >&2; exit 1;; esac
out="${1:-$HOME/XTAL-private/backups}"
mkdir -p "$out"; chmod 700 "$out"
stamp="$(date -u +%Y%m%d-%H%M%SZ)"
file="$out/xtal-$stamp.sql"
dump() {
  if command -v pg_dump >/dev/null 2>&1; then pg_dump "$@"
  else docker run --rm -i postgres:17 pg_dump "$@"; fi
}
umask 077
{
  # pg_dump ignores -n when -t is present, so the Auth tables and the XTAL schemas are two dumps.
  dump --data-only --no-owner --no-privileges -t auth.users -t auth.identities "$XTAL_DATABASE_URL"
  dump --data-only --no-owner --no-privileges -n public -n xtal_private "$XTAL_DATABASE_URL"
} > "$file"
# Sanity: the dump must contain the ledger and players, or it is not a usable backup.
grep -q '^COPY public.ledger ' "$file" && grep -q '^COPY auth.users ' "$file" || { echo "backup looks incomplete; deleting" >&2; rm -f "$file"; exit 1; }
gzip -9 "$file"
echo "wrote ${file}.gz ($(du -h "${file}.gz" | cut -f1)); keep a copy off this machine"
