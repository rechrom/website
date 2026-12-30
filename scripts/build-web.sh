#!/usr/bin/env bash
set -euo pipefail

# Build in a sibling checkout, using the Rust toolchain of that checkout.
cd "$(dirname "$0")/.."
engine=$(cd "${1:-../rechrom}" && pwd)
revision=$(git -C "$engine" rev-parse HEAD)
tools=$(mktemp -d)
trap 'rm -rf "$tools"' EXIT
npm install --prefix "$tools" --no-save --no-audit --no-fund --ignore-scripts binaryen@130.0.0
(
  cd "$engine"
  rustup target add wasm32-wasip1-threads wasm32-wasip1
  export WASM_OPT="$tools/node_modules/.bin/wasm-opt"
  export CARGO_TARGET_DIR="$engine/target"
  # The Network and Performance panels draw their tracks with Canvas 2D.
  bash apps/rechrom_web/build.sh --dedup --minimal-web-api --svg-dom --html-media --images --no-intl \
    --devtools-ui --memory-ui --canvas-2d --performance-timeline
)
npm run pack:web -- "$engine/target/web"
printf '%s\n' "$revision" > public/runtime/engine.txt
