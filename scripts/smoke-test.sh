#!/usr/bin/env bash
# Smoke test against real Docker: runs a backend image, then creates, starts, commands, stops,
# restarts the panel around, and deletes one Vanilla server through the API.
#
#   scripts/smoke-test.sh <backend-image>
#
# Needs docker, curl and jq. Uses host port SMOKE_API_PORT (18091) for the API and
# SMOKE_GAME_PORT (25599) for the game. Cleans up everything it created, pass or fail.
set -euo pipefail

IMAGE=${1:?usage: scripts/smoke-test.sh <backend-image>}
API_PORT=${SMOKE_API_PORT:-18091}
GAME_PORT=${SMOKE_GAME_PORT:-25599}
# Pinned so a new Minecraft release cannot turn this red; bump it now and then.
MC_VERSION=${SMOKE_MC_VERSION:-1.21.4}
# Per run, so the cleanup below never removes another run's containers.
RUN=${SMOKE_RUN_ID:-$$}
SERVER=mp-smoke-$RUN
BACKEND=mp-smoke-backend-$RUN
RCON_PASSWORD=smoke-rcon-pass
API=http://127.0.0.1:$API_PORT
# The backend writes compose files with host paths, so its data lives at the same path on
# the host and in the container, as in docker-compose.yml.
BASE_DIR=$(mktemp -d "${TMPDIR:-/tmp}/minepanel-smoke.XXXXXX")
JAR=$BASE_DIR/cookies
STEP='setup'

log() { printf '\n==> %s\n' "$*"; }
fail() { printf '\nFAILED at step "%s": %s\n' "$STEP" "$*" >&2; exit 1; }

cleanup() {
  local code=$?
  [ -n "${STREAM_PID:-}" ] && kill "$STREAM_PID" 2>/dev/null || true
  if [ "$code" -ne 0 ]; then
    log "backend logs"
    docker logs --tail 200 "$BACKEND" 2>&1 || true
    log "minecraft logs"
    docker logs --tail 200 "$(docker ps -aq --filter "label=com.docker.compose.project=$SERVER" | head -n1)" 2>&1 || true
  fi
  # Best effort: the API first, then whatever is still around.
  API_TIMEOUT=10 api DELETE "/servers/$SERVER" >/dev/null 2>&1 || true
  docker ps -aq --filter "label=com.docker.compose.project=$SERVER" | while read -r id; do docker rm -f "$id" >/dev/null 2>&1 || true; done
  docker network ls -q --filter "label=com.docker.compose.project=$SERVER" | while read -r id; do docker network rm "$id" >/dev/null 2>&1 || true; done
  docker rm -f "$BACKEND" >/dev/null 2>&1 || true
  # Files written by containers belong to their users; remove them from a container too.
  docker run --rm -v "$BASE_DIR:/clean" --entrypoint sh "$IMAGE" -c 'rm -rf /clean/* /clean/.[!.]*' >/dev/null 2>&1 || true
  rm -rf "$BASE_DIR"
  exit "$code"
}
trap cleanup EXIT

api() {
  local method=$1 path=$2 body=${3:-}
  curl -sS --fail-with-body --connect-timeout 5 --max-time "${API_TIMEOUT:-300}" \
    -b "$JAR" -c "$JAR" -X "$method" -H 'Content-Type: application/json' \
    ${body:+--data "$body"} "$API$path"
}

# wait_for <seconds> <description> <command...>: retries the command every 3s until it succeeds.
wait_for() {
  local seconds=$1 what=$2
  shift 2
  local deadline=$((SECONDS + seconds))
  until "$@" >/dev/null 2>&1; do
    [ "$SECONDS" -lt "$deadline" ] || fail "timed out after ${seconds}s waiting for $what"
    [ "$(docker inspect -f '{{.State.Running}}' "$BACKEND" 2>/dev/null)" = true ] || fail "the backend container stopped while waiting for $what"
    sleep 3
  done
}

status_is() { [ "$(api GET "/servers/$SERVER/status" | jq -r .status)" = "$1" ]; }
game_ready() { api POST "/servers/$SERVER/command" "$(jq -nc --arg p "$RCON_PASSWORD" '{command: "list", rconPort: "25575", rconPassword: $p}')" | jq -e '.success and (.output | test("players online"))'; }
# 0 listed, 1 not listed, anything else: the list could not be read.
listed() {
  local body
  body=$(api GET /servers) || return 2
  jq -e --arg id "$SERVER" 'map(.id) | index($id) != null' <<<"$body" >/dev/null
}
streamed() { grep -qF "$1" "$BASE_DIR/events"; }
compose_gone() {
  local ids
  ids=$(docker ps -aq --filter "label=com.docker.compose.project=$SERVER") || return 1
  [ -z "$ids" ]
}
healthy() { curl -sf --connect-timeout 5 --max-time 10 "$API/health"; }

start_backend() {
  docker run -d --name "$BACKEND" -p "127.0.0.1:$API_PORT:8091" \
    -e NODE_ENV=production -e JWT_SECRET=smoke-test-secret-not-for-production \
    -e ALLOW_INSECURE_AUTH_COOKIES=true -e BASE_DIR="$BASE_DIR" \
    -v "$BASE_DIR/servers:/app/servers" -v "$BASE_DIR/data:/app/data" \
    -v /var/run/docker.sock:/var/run/docker.sock "$IMAGE" >/dev/null
}

STEP='backend'
log "starting $IMAGE"
mkdir -p "$BASE_DIR/servers" "$BASE_DIR/data"
start_backend
wait_for 90 "backend /health" healthy

STEP='admin'
log "creating the admin"
api POST /auth/setup-admin '{"username":"smoke","email":"smoke@example.com","password":"smoke-password-1"}' >/dev/null

STEP='create'
log "creating $SERVER (Vanilla $MC_VERSION)"
api POST /servers "$(jq -nc --arg id "$SERVER" --arg v "$MC_VERSION" --arg port "$GAME_PORT" --arg p "$RCON_PASSWORD" '{
  id: $id, edition: "JAVA", serverType: "VANILLA", minecraftVersion: $v, port: $port,
  enableRcon: true, rconPort: "25575", rconPassword: $p, initMemory: "512M", maxMemory: "1G"
}')" | jq -e '.success' >/dev/null || fail "create did not succeed"
[ -f "$BASE_DIR/servers/$SERVER/server.json" ] || fail "server.json was not written"
[ -f "$BASE_DIR/servers/$SERVER/docker-compose.yml" ] || fail "docker-compose.yml was not generated"

STEP='start'
log "starting $SERVER"
curl -sN -b "$JAR" "$API/servers/status-events" >"$BASE_DIR/events" &
STREAM_PID=$!
wait_for 15 "the status stream snapshot" streamed 'event: snapshot'
api POST "/servers/$SERVER/start" | jq -e '.success' >/dev/null || fail "start did not succeed"
wait_for 60 "status running" status_is running
wait_for 15 "a running event on the status stream" streamed "\"serverId\":\"$SERVER\",\"status\":\"running\""
kill "$STREAM_PID" 2>/dev/null || true
STREAM_PID=

STEP='rcon'
log "waiting for the game to answer over RCON"
wait_for 360 "RCON 'list' to answer" game_ready

STEP='stop'
log "stopping $SERVER"
api POST "/servers/$SERVER/stop" | jq -e '.success' >/dev/null || fail "stop did not succeed"
wait_for 120 "status stopped" status_is stopped
[ -f "$BASE_DIR/servers/$SERVER/mc-data/world/level.dat" ] || fail "world/level.dat missing after stop"

STEP='persistence'
log "restarting the backend"
docker restart "$BACKEND" >/dev/null
wait_for 90 "backend /health after restart" healthy
listed || fail "$SERVER is not listed after a backend restart"

STEP='delete'
log "deleting $SERVER"
api DELETE "/servers/$SERVER" >/dev/null || fail "delete failed"
wait_for 60 "compose project removed" compose_gone
if listed; then
  fail "$SERVER is still listed after delete"
elif [ $? -ne 1 ]; then
  fail "could not read the server list after delete"
fi

STEP='done'
log "smoke test passed"
