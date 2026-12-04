#!/usr/bin/env bash
# Rebuild the browser bundles for jassub under assets/jassub/<version>/.
#
#   ./build-jassub.sh 2.5.38
#
# jassub publishes an ESM package with bare imports (abslink, rvfc-polyfill,
# …) and a module worker, so the no-build page cannot import its dist
# directly. esbuild bundles the library and the worker; the wasm glue, wasm
# binaries and default font are copied unmodified from the package.
#
# The hand-written bridge (assets/jassub/<version>/bridge.js) is not generated
# here. When bumping the version, copy it into the new directory and update
# JASSUB_DIR in assets/index.js.
set -euo pipefail

VERSION="${1:-2.5.38}"
ESBUILD_VERSION="${ESBUILD_VERSION:-0.21.5}"

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="$REPO_DIR/assets/jassub/$VERSION"

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "error: node and npm are required" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT
cd "$WORK_DIR"

echo "==> jassub@$VERSION (esbuild $ESBUILD_VERSION)"
npm init -y >/dev/null 2>&1
npm i --no-audit --no-fund "jassub@$VERSION" "esbuild@$ESBUILD_VERSION" >/dev/null

mkdir -p "$DEST/worker" "$DEST/wasm"

npx esbuild node_modules/jassub/dist/jassub.js \
  --bundle --format=esm --outfile="$DEST/jassub.bundle.js"
npx esbuild node_modules/jassub/dist/worker/worker.js \
  --bundle --format=esm --outfile="$DEST/worker/worker.bundle.js"

cp node_modules/jassub/dist/wasm/*.js node_modules/jassub/dist/wasm/*.wasm \
  "$DEST/wasm/"
cp node_modules/jassub/dist/default.woff2 "$DEST/"
cp node_modules/jassub/LICENSE "$DEST/LICENSE"

printf '\n==> Done\n'
du -sh "$DEST"
printf '\n    Next:\n'
printf '      # copy the hand-written bridge into a new version directory, then\n'
printf '      # update JASSUB_DIR in assets/index.js\n'
printf '      ./bump-assets.sh\n'
