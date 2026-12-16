#!/usr/bin/env bash
# Boot the server against the seeded DB, exercise the API as a demo user, print results.
set -u
cd "$(dirname "$0")/.."
PORT=34590
ATLAS_DB=data/atlas.db PORT=$PORT node src/index.ts > data/verify-server.log 2>&1 &
SRV=$!
for i in $(seq 1 40); do
  curl -sf "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && break
  sleep 0.25
done
J=$(mktemp)
curl -sf -c "$J" -X POST "http://127.0.0.1:$PORT/api/auth/login" -H 'content-type: application/json' \
  -d '{"email":"boss@acme.test","password":"DemoPass123"}' > data/login.json
CSRF=$(node -e "console.log(JSON.parse(require('fs').readFileSync('data/login.json','utf8')).csrfToken)")
q() { curl -sf -b "$J" "http://127.0.0.1:$PORT$1"; }
echo "health:      $(q /api/health)"
echo "assets:      $(q '/api/assets?limit=1' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).total))")"
echo "incidents:   $(q '/api/incidents?limit=1' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).total))")"
echo "workorders:  $(q '/api/work-orders?limit=1' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).total))")"
echo "stock rows:  $(q '/api/stock?limit=200' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).total))")"
echo "low stock:   $(q '/api/inventory/alerts' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log(j.low_stock.length+' low, '+j.alerts.length+' alerts')})")"
echo "sla board:   $(q '/api/sla/board' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log(JSON.stringify(j.stats))})")"
echo "analytics:   $(q '/api/analytics/overview' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log('mta='+j.mta.count+' mttr='+j.mttr.count+' sla='+JSON.stringify(j.sla).slice(0,80))})")"
echo "audit:       $(q '/api/audit?limit=1' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).total))")"
echo "users:       $(q /api/admin/users | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).length))")"
echo "jobs:        $(q /api/admin/jobs | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log(JSON.stringify(j.stats))})")"
FIRST_AST=$(q '/api/assets?limit=1' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).rows[0].id))")
echo "deps graph:  $(q "/api/assets/$FIRST_AST/graph" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log((j.nodes??[]).length+' nodes, '+(j.edges??[]).length+' edges')})" 2>/dev/null || echo n/a)"
# cross-tenant check: globex admin sees none of acme's data
GJ=$(mktemp)
curl -sf -c "$GJ" -X POST "http://127.0.0.1:$PORT/api/auth/login" -H 'content-type: application/json' \
  -d '{"email":"boss@globex.test","password":"DemoPass123"}' > data/login2.json
echo "globex assets: $(curl -sf -b "$GJ" "http://127.0.0.1:$PORT/api/assets?limit=1" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).total))")"
kill $SRV 2>/dev/null
wait $SRV 2>/dev/null
echo "server log tail:"; tail -3 data/verify-server.log