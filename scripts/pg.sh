#!/usr/bin/env bash
# Project-local PostgreSQL 16 for development and tests: data in .pgdata, socket in .pgsock.
set -euo pipefail
export LC_ALL=C
cd "$(dirname "$0")/.."
PGBIN="${PGBIN:-$(dirname "$(command -v postgres)")}"
PORT="${COMPAIR_PG_PORT:-55432}"
if [ "${1:-}" = "stop" ]; then
  "$PGBIN/pg_ctl" -D .pgdata stop -m fast >/dev/null 2>&1 || true
  exit 0
fi
mkdir -p .pgsock
if [ ! -f .pgdata/PG_VERSION ]; then
  "$PGBIN/initdb" -D .pgdata -U compair --auth=trust --encoding=UTF8 >/dev/null
  echo "shared_preload_libraries = 'pg_stat_statements'" >> .pgdata/postgresql.conf
fi
if ! "$PGBIN/pg_ctl" -D .pgdata status >/dev/null 2>&1; then
  "$PGBIN/pg_ctl" -D .pgdata -l .pgdata/server.log -o "-p $PORT -k $PWD/.pgsock -c listen_addresses=localhost" -w start >/dev/null
fi
"$PGBIN/psql" -h localhost -p "$PORT" -U compair -d postgres -tAc "select 1 from pg_database where datname='compair'" | grep -q 1 \
  || "$PGBIN/createdb" -h localhost -p "$PORT" -U compair compair
echo "postgres://compair@localhost:$PORT/compair"
