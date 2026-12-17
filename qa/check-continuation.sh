#!/usr/bin/env bash
# Run in addition to check-gameplay.sh. Arena needs a sibling checkout and local Docker.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=mauri-env.sh
source qa/mauri-env.sh
mkdir -p captures
run=$(mktemp -d "$PWD/captures/qa-XXXXXX")
rel=${run#"$PWD/"}
echo "$run"
node --test web/gameplay/*.test.mjs examples/{starters,gameplay,harbor}/*.test.mjs
cargo test --offline --locked -p mauri-gameplay
cargo clippy --offline --locked -p mauri-gameplay --all-targets -- -D warnings
cargo build --offline --locked -p mauri-gameplay --target wasm32-unknown-unknown
node qa/convoy-profile.mjs
node qa/district-store.mjs
node qa/gameplay-sdk.mjs "$run/sdk"
"$MAURI_BIN" call game_2d . "{\"op\":\"build\",\"entry\":\"examples/harbor/main.mjs\",\"template\":\"examples/harbor/index.html\",\"out\":\"$rel/harbor\"}"
"$MAURI_BIN" call game_2d . "{\"op\":\"build\",\"entry\":\"examples/gameplay/quarry-main.mjs\",\"template\":\"examples/gameplay/quarry.html\",\"out\":\"$rel/quarry\"}"
node qa/continuation-browser.mjs "$run"
if [[ ${CONVOY_ARENA:-0} == 1 ]]; then bash qa/convoy.sh; fi
echo "Continuation checks passed in $run"
