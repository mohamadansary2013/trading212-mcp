#!/bin/bash
set -eu

echo "Starting MCP security tests..."

PORT=43917
BASE="http://127.0.0.1:$PORT"
LOG=$(mktemp)

if curl -s --max-time 1 "$BASE/health" >/dev/null; then
  echo "STOP: Test port already occupied."
  rm -f "$LOG"
  exit 1
fi

env -i \
  PATH="$PATH" \
  NODE_ENV=production \
  TRADING212_API_KEY="dummykey:dummysecret" \
  TRADING212_ENVIRONMENT=demo \
  TRADING212_TRANSPORT=http \
  TRADING212_MCP_HOST=127.0.0.1 \
  TRADING212_MCP_PORT="$PORT" \
  AUTH0_ISSUER="https://test.invalid/" \
  AUTH0_AUDIENCE="https://example.invalid/mcp" \
  AUTH0_USER_ID="auth0|test-user" \
  AUTH0_CLIENT_ID="test-client" \
  node dist/index.js >"$LOG" 2>&1 &

PID=$!

cleanup() {
  kill "$PID" 2>/dev/null || true
  wait "$PID" 2>/dev/null || true
  rm -f "$LOG"
}

trap cleanup EXIT

for i in {1..20}; do
  if curl -fsS --max-time 1 \
    "$BASE/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

if ! kill -0 "$PID" 2>/dev/null; then
  echo "FAIL: Server did not start"
  cat "$LOG"
  exit 1
fi

echo "PASS: Server started"

PASSED=0
FAILED=0

check() {
  NAME="$1"
  EXPECTED="$2"
  shift 2

  ACTUAL=$(curl -s --max-time 5 \
    -o /dev/null -w "%{http_code}" "$@") || ACTUAL=000

  if [ "$ACTUAL" = "$EXPECTED" ]; then
    echo "PASS: $NAME ($ACTUAL)"
    PASSED=$((PASSED+1))
  else
    echo "FAIL: $NAME expected $EXPECTED got $ACTUAL"
    FAILED=$((FAILED+1))
  fi
}

check "Health" 200 "$BASE/health"

check "OAuth discovery" 200 \
  "$BASE/.well-known/oauth-protected-resource"

check "MCP discovery" 200 \
  "$BASE/.well-known/oauth-protected-resource/mcp"

check "Missing token" 401 \
  -X POST "$BASE/mcp"

check "Invalid token" 401 \
  -H "Authorization: Bearer invalid-token" \
  -X POST "$BASE/mcp"

check "Unauthorised origin" 403 \
  -H "Origin: https://example.invalid" \
  -X POST "$BASE/mcp"

check "Approved origin without token" 401 \
  -H "Origin: https://chatgpt.com" \
  -X POST "$BASE/mcp"

check "Unauthenticated GET" 401 \
  "$BASE/mcp"

check "Unauthenticated DELETE" 401 \
  -X DELETE "$BASE/mcp"

check "Approved preflight" 204 \
  -H "Origin: https://chatgpt.com" \
  -X OPTIONS "$BASE/mcp"

check "Blocked preflight" 403 \
  -H "Origin: https://example.invalid" \
  -X OPTIONS "$BASE/mcp"

check "Unknown endpoint" 404 \
  "$BASE/unknown"

echo "=========================="
echo "PASSED: $PASSED"
echo "FAILED: $FAILED"
echo "=========================="

if [ "$FAILED" -eq 0 ]; then
  echo "ALL INITIAL TESTS PASSED"
else
  echo "SECURITY TESTS FAILED"
  exit 1
fi