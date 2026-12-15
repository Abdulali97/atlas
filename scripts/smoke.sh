#!/usr/bin/env bash
# Smoke test: boot the server on a throwaway DB, exercise health/auth/register,
# then shut it down. Everything happens in this one process tree because the
# sandbox gives each Bash call a private network.
set -u
cd "$(dirname "$0")/.."
DB="data/smoke.db"
LOG="data/smoke.log"
PORT="${PORT:-3999}"
rm -f "$DB" "$DB-shm" "$DB-wal" "$LOG"

ATLAS_DB="$DB" PORT="$PORT" node src/index.ts > "$LOG" 2>&1 &
SERVER_PID=$!

# wait for listen
for i in $(seq 1 40); do
  if curl -sf "http://127.0.0.1:$PORT/api/health" > /dev/null 2>&1; then break; fi
  sleep 0.25
done

echo "== health =="
curl -s "http://127.0.0.1:$PORT/api/health"; echo

echo "== register =="
curl -s -c data/smoke-cookies.txt -X POST "http://127.0.0.1:$PORT/api/auth/register" \
  -H 'Content-Type: application/json' \
  -d '{"orgName":"Smoke Org","orgSlug":"smoke","name":"Smoke Admin","email":"admin@smoke.test","password":"SmokePass123"}' | head -c 500; echo

echo "== me =="
curl -s -b data/smoke-cookies.txt "http://127.0.0.1:$PORT/api/auth/me" | head -c 300; echo

echo "== unauthenticated assets =="
curl -s "http://127.0.0.1:$PORT/api/assets" | head -c 200; echo

echo "== bad login =="
curl -s -X POST "http://127.0.0.1:$PORT/api/auth/login" -H 'Content-Type: application/json' \
  -d '{"email":"admin@smoke.test","password":"wrongpass123"}' | head -c 200; echo

kill "$SERVER_PID" 2>/dev/null
wait "$SERVER_PID" 2>/dev/null
echo "== server log tail =="
tail -5 "$LOG"
rm -f data/smoke-cookies.txt