#!/usr/bin/env bash
# Logical backup of the XTAL database (the Supabase Free plan has no automatic backups).
#   XTAL_DATABASE_URL='postgresql://postgres@db.<ref>.supabase.co:5432/postgres' ./scripts/backup.sh [outdir]
#   XTAL_DATABASE_URL='postgresql://postgres.<ref>@aws-N-us-east-2.pooler.supabase.com:5432/postgres' ./scripts/backup.sh
# Leave the password out of the URL: the script asks for it without echoing, so it never lands in shell history.
# The direct host (db.<ref>) is IPv6-only on the Free plan; the session pooler (port 5432, user postgres.<ref>,
# exact host shown under Connect in the dashboard) works over IPv4.
# Needs pg_dump 17 (brew install libpq) -- or Docker, which this script uses as a fallback. Docker Desktop has
# no IPv6, so with Docker use the session pooler.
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
    const direct = u.hostname === "db.nabjcpynsvmafijknawd.supabase.co" && (!u.port || u.port === "5432");
    // Session pooler only (5432; the 6543 transaction pooler cannot run pg_dump). The username names the project.
    const pooler = /^aws-[0-9]+-us-east-2\.pooler\.supabase\.com$/.test(u.hostname) && u.port === "5432"
      && decodeURIComponent(u.username) === "postgres.nabjcpynsvmafijknawd";
    const remote = direct || pooler;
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
# No password in the URL: ask once, without echo, and pass it to pg_dump through its environment only.
if [ -z "${PGPASSWORD:-}" ] && ! node -e 'process.exit(new URL(process.env.XTAL_DATABASE_URL).password ? 0 : 1)'; then
  case "$XTAL_DATABASE_URL" in *127.0.0.1*|*localhost*) ;; *)
    read -rs -p "XTAL database password: " PGPASSWORD < /dev/tty; echo >&2; export PGPASSWORD ;;
  esac
fi
dump() {
  if command -v pg_dump >/dev/null 2>&1; then pg_dump "$@"
  else
    case "$XTAL_DATABASE_URL" in *db.nabjcpynsvmafijknawd.supabase.co*)
      echo "Docker cannot reach the IPv6-only direct host; install pg_dump (brew install libpq) or use the session pooler URL" >&2
      exit 1 ;;
    esac
    # Inside the container 127.0.0.1 is the container itself; the local stack is on the host.
    local url="${*: -1}"
    url="${url/@127.0.0.1:/@host.docker.internal:}"; url="${url/@localhost:/@host.docker.internal:}"
    docker run --rm -i -e PGPASSWORD postgres:17 pg_dump "${@:1:$#-1}" "$url"
  fi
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
