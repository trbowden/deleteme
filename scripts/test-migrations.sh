#!/usr/bin/env bash
# Applies every migration to a throwaway local Postgres (with a stub of Supabase's
# auth schema and roles), then runs the SQL tests in supabase/tests.
# Usage: bash scripts/test-migrations.sh   (needs postgres 15+ binaries on PATH or PG_BIN)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PG_BIN="${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
DATA="$(mktemp -d)"
PORT="${PORT:-54329}"
trap '"$PG_BIN/pg_ctl" -D "$DATA" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$DATA"' EXIT
"$PG_BIN/initdb" -D "$DATA" -U postgres -A trust >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA" -o "-p $PORT -k /tmp" -l "$DATA/log" start >/dev/null
PSQL=(psql -h /tmp -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q)
"${PSQL[@]}" -d postgres -f "$ROOT/supabase/tests/00_supabase_stub.sql"
for f in "$ROOT"/supabase/migrations/*.sql; do
  echo "migrate: $(basename "$f")"
  "${PSQL[@]}" -d postgres -f "$f"
done
for f in "$ROOT"/supabase/tests/[1-9]*.sql; do
  echo "test:    $(basename "$f")"
  "${PSQL[@]}" -d postgres -f "$f"
done
if [ -n "${SEED_DIR:-}" ]; then
  # fresh database so test fixtures don't mix with the seed
  "${PSQL[@]}" -d postgres -c "create database seedtest"
  "${PSQL[@]}" -d seedtest -f "$ROOT/supabase/tests/00_supabase_stub.sql" 2>/dev/null || \
    sed '/^create role/d' "$ROOT/supabase/tests/00_supabase_stub.sql" | "${PSQL[@]}" -d seedtest
  for f in "$ROOT"/supabase/migrations/*.sql; do "${PSQL[@]}" -d seedtest -f "$f"; done
  for f in reference.sql history.sql; do
    [ -f "$SEED_DIR/$f" ] || { echo "seed:    $f (not present, skipped)"; continue; }
    echo "seed:    $f"; "${PSQL[@]}" -d seedtest -f "$SEED_DIR/$f"
  done
  "${PSQL[@]}" -d seedtest -f "$ROOT/supabase/tests/seed_checks.sql"
fi
echo "ALL SQL TESTS PASSED"
