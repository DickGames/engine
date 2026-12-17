#!/usr/bin/env bash
# Only local, disposable DB & loopback fixtures. Never use a caller's DSN.
set -euo pipefail
engine=$(cd "$(dirname "$0")/.." && pwd)
cd "$engine/../arena"
command -v psql >/dev/null
unset DG_LOBBY_JSON_GAMES
for game in tele-pong tutorial-map; do
  cargo build --locked --release --target wasm32-wasip2 --manifest-path "examples/$game/Cargo.toml"
done
cargo test --locked --test lifecycle --no-run
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
db=$(docker run --pull=never --rm -d -e POSTGRES_PASSWORD -e POSTGRES_DB=matchqa -p 127.0.0.1::5432 postgres:17-alpine)
trap 'docker rm -f "$db" >/dev/null' EXIT
port=$(docker port "$db" 5432/tcp | sed 's/^127.0.0.1://')
export DG_MATCH_TEST_DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@127.0.0.1:$port/matchqa"
for _ in {1..40}; do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres -d matchqa >/dev/null; then break; fi
  sleep 1
done
cargo test --locked --test lifecycle websocket_lifecycle_and_crash_recovery -- --exact
sh scripts/check-engine.sh "$engine"
if [[ "${ARENA_TABLETOP:-0}" == 1 ]]; then
  BUILD_ONLY=1 sh examples/tabletop/build.sh
  docker exec "$db" createdb -U postgres tabletop
  export DG_MATCH_TEST_DATABASE_URL="${DG_MATCH_TEST_DATABASE_URL%/*}/tabletop"
  export PLAYWRIGHT_ROOT="$engine/tools"
  export DG_FIXTURE_PORT=$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
  bash scripts/check-tabletop.sh "$engine"
fi
