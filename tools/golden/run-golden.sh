#!/usr/bin/env bash
# E2E-1: run the golden flows per vertical in one command.
#
#   DATABASE_URL=<…/pos_test url> tools/golden/run-golden.sh [api|web|all]
#
#   api  the API golden e2e (jest, apps/api/test/golden-*.e2e-spec.ts and
#        pricing-v3-gates): real services over the real database.
#   web  the Playwright `golden` project (apps/web/tests/golden): builds the
#        API and the web app, starts both on their own ports against the same
#        database, drives the browser through one happy path per vertical,
#        then stops both servers.
#   all  both (the default).
#
# The database must be called `pos_test` (the specs refuse anything else, and
# so does this script). Locally: `. /d/ocopus/tmp-inv/testdb/use-test-db.sh`
# first. CI (.github/workflows/golden.yml) creates a throwaway `pos_test`.
#
# Environment (all optional):
#   GOLDEN_API_PORT   API port (default 3134)
#   GOLDEN_WEB_PORT   web port (default 5184)
#   REDIS_URL         Redis for the API (default redis://localhost:6379); the
#                     API's queues use their own BullMQ prefix, so a shared
#                     Redis is safe
#   GOLDEN_SKIP_BUILD 1 = reuse apps/api/dist and apps/web/build as they are
#   GOLDEN_KEEP_UP    1 = leave the servers running after the web run (for
#                     poking at a failure); stop them yourself
#   E2E_CHROMIUM      a Chromium binary for Playwright (else its own)
#
# Every secret the API needs is generated here for this run only: nothing is
# read from apps/api/.env, and no outbound mail, AI or billing call is made
# (MAIL_DELIVERY=off, BILLING_GATEWAY=fake, no AI keys).
set -euo pipefail

MODE="${1:-all}"
case "$MODE" in api | web | all) ;; *)
  echo "usage: $0 [api|web|all]" >&2
  exit 2
  ;;
esac

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
API_DIR="$ROOT/apps/api"
WEB_DIR="$ROOT/apps/web"
API_PORT="${GOLDEN_API_PORT:-3134}"
WEB_PORT="${GOLDEN_WEB_PORT:-5184}"
LOG_DIR="${GOLDEN_LOG_DIR:-$ROOT/.golden}"

if [[ ! "${DATABASE_URL:-}" =~ /pos_test(\?|$) ]]; then
  echo "run-golden: DATABASE_URL must point at a database named pos_test." >&2
  echo "  locally: . /d/ocopus/tmp-inv/testdb/use-test-db.sh" >&2
  exit 2
fi
for p in "$API_PORT" "$WEB_PORT"; do
  case "$p" in 3000 | 5173 | 5174 | 6000)
    echo "run-golden: port $p is reserved (live preview / browsers block 6000); pick another." >&2
    exit 2
    ;;
  esac
done

API_PASSED=skipped
WEB_PASSED=skipped

run_api() {
  echo "== golden API e2e (pos_test) =="
  (cd "$API_DIR" && npx jest --config ./test/jest-e2e.json --runInBand \
    golden-restaurant golden-salon golden-tables golden-counter golden-retail golden-erp golden-hq pricing-v3-gates)
}

# ── web: servers ────────────────────────────────────────────────────────────
API_PID=""
WEB_PID=""

stop_servers() {
  if [[ "${GOLDEN_KEEP_UP:-}" == "1" ]]; then
    echo "run-golden: leaving the servers up (API :$API_PORT pid $API_PID, web :$WEB_PORT pid $WEB_PID)"
    return
  fi
  for pid in $WEB_PID $API_PID; do
    kill "$pid" 2>/dev/null || true
  done
  for pid in $WEB_PID $API_PID; do
    wait "$pid" 2>/dev/null || true
  done
  API_PID=""
  WEB_PID=""
}
trap stop_servers EXIT

port_busy() {
  node -e "const s=require('net').connect(+process.argv[1],'127.0.0.1');s.on('connect',()=>{s.end();process.exit(0)});s.on('error',()=>process.exit(1))" "$1"
}

wait_for() { # url, label, pid, log
  for _ in $(seq 1 120); do
    if curl -fsS -o /dev/null "$1" 2>/dev/null; then return 0; fi
    if ! kill -0 "$3" 2>/dev/null; then
      echo "run-golden: $2 exited during start-up; last lines of $4:" >&2
      tail -40 "$4" >&2
      return 1
    fi
    sleep 1
  done
  echo "run-golden: $2 did not answer $1 within 120 s; last lines of $4:" >&2
  tail -40 "$4" >&2
  return 1
}

secret() { node -e "process.stdout.write(require('crypto').randomBytes(+process.argv[1]).toString('hex'))" "$1"; }

run_web() {
  echo "== golden Playwright (API :$API_PORT, web :$WEB_PORT) =="
  for p in "$API_PORT" "$WEB_PORT"; do
    if port_busy "$p"; then
      echo "run-golden: port $p is already in use; set GOLDEN_API_PORT / GOLDEN_WEB_PORT." >&2
      return 1
    fi
  done
  mkdir -p "$LOG_DIR"

  if [[ "${GOLDEN_SKIP_BUILD:-}" != "1" ]]; then
    echo "-- building the API and the web app"
    (cd "$ROOT" && NODE_OPTIONS=--max-old-space-size=6144 pnpm turbo run build --filter=api --filter=web --concurrency=2)
  fi

  local api_origin="http://localhost:$API_PORT"
  local web_origin="http://localhost:$WEB_PORT"

  # The API: everything it needs, generated for this run. NODE_ENV=test keeps
  # locks and QR counters in-process and refuses any real AI/analytics key.
  (
    cd "$API_DIR"
    env -i PATH="$PATH" HOME="${HOME:-}" SYSTEMROOT="${SYSTEMROOT:-}" TEMP="${TEMP:-/tmp}" TMP="${TMP:-/tmp}" \
      NODE_ENV=test \
      PORT="$API_PORT" \
      DATABASE_URL="$DATABASE_URL" \
      REDIS_URL="${REDIS_URL:-redis://localhost:6379}" \
      BULLMQ_PREFIX="golden-$API_PORT" \
      BETTER_AUTH_SECRET="$(secret 32)" \
      AUTH_BASE_URL="$api_origin" \
      CUSTOMER_AUTH_SECRET="$(secret 32)" \
      CUSTOMER_AUTH_BASE_URL="$api_origin" \
      FIELD_ENCRYPTION_KEY="$(secret 32)" \
      BLIND_INDEX_KEY="$(secret 32)" \
      FRONTEND_URL="$web_origin" \
      API_PUBLIC_URL="$api_origin" \
      MAIL_DELIVERY=off \
      BILLING_GATEWAY=fake \
      SMS_SENDER=console \
      RETENTION_ENABLE=0 \
      LOG_LEVELS=fatal,error,warn,log \
      node dist/main
  ) >"$LOG_DIR/api.log" 2>&1 &
  API_PID=$!
  wait_for "$api_origin/health" "API" "$API_PID" "$LOG_DIR/api.log"

  # The production web build behind `vite preview`, which forwards /api,
  # /socket.io and /webhook to the API (vite.config.ts server.proxy), so the
  # browser stays same-origin as it does in production.
  (
    cd "$WEB_DIR"
    API_PROXY_TARGET="$api_origin" API_ORIGIN="$api_origin" PUBLIC_API_BASE="" \
      PUBLIC_APP_ORIGIN="$web_origin" GUEST_REDIRECT=off \
      node node_modules/vite/bin/vite.js preview --port "$WEB_PORT" --strictPort
  ) >"$LOG_DIR/web.log" 2>&1 &
  WEB_PID=$!
  wait_for "$web_origin/login" "web" "$WEB_PID" "$LOG_DIR/web.log"

  echo "-- servers up; running Playwright --project golden"
  (cd "$WEB_DIR" && E2E_BASE_URL="$web_origin" E2E_API_URL="$api_origin" \
    E2E_DATABASE_URL="$DATABASE_URL" \
    node node_modules/@playwright/test/cli.js test --project golden)
}

status=0
if [[ "$MODE" == api || "$MODE" == all ]]; then
  if run_api; then API_PASSED=passed; else API_PASSED=FAILED; status=1; fi
fi
if [[ "$MODE" == web || "$MODE" == all ]]; then
  if run_web; then WEB_PASSED=passed; else WEB_PASSED=FAILED; status=1; fi
  stop_servers
fi

echo
echo "golden: API e2e $API_PASSED, Playwright $WEB_PASSED (logs: $LOG_DIR)"
exit $status
