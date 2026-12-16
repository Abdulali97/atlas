#!/usr/bin/env bash
# Smoke-test the production bundle: boot the server, check SPA serving + API.
set -u
cd "$(dirname "$0")/.."
PORT="${PORT:-34599}"
LOG="$TMPDIR/atlas-smoke.log"
PORT="$PORT" node src/index.ts > "$LOG" 2>&1 &
SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null' EXIT

for i in $(seq 1 40); do
  curl -sf "http://127.0.0.1:$PORT/api/health" > /dev/null 2>&1 && break
  sleep 0.25
done

echo "health:    $(curl -s http://127.0.0.1:$PORT/api/health)"
curl -s -o /dev/null -w "index:     %{http_code} %{content_type}\n" "http://127.0.0.1:$PORT/"
curl -s -o /dev/null -w "deeplink:  %{http_code} %{content_type}\n" "http://127.0.0.1:$PORT/incidents"
JS=$(curl -s "http://127.0.0.1:$PORT/" | grep -o 'assets/index-[^"]*\.js' | head -1)
curl -s -o /dev/null -w "bundle js: %{http_code}\n" "http://127.0.0.1:$PORT/$JS"
CSS=$(curl -s "http://127.0.0.1:$PORT/" | grep -o 'assets/index-[^"]*\.css' | head -1)
curl -s -o /dev/null -w "bundle css:%{http_code}\n" "http://127.0.0.1:$PORT/$CSS"
LOGIN=$(curl -s -X POST "http://127.0.0.1:$PORT/api/auth/login" -H 'Content-Type: application/json' \
  -d '{"email":"boss@acme.test","password":"DemoPass123"}')
echo "login:     $(echo "$LOGIN" | head -c 120)…"
echo "server log: $(tail -2 "$LOG" | tr '\n' ' ')"