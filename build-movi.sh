#!/usr/bin/env bash
# Build the patched movi-player bundle this asset pack serves.
#
#   ./build-movi.sh              # build the pinned fork commit
#   ./build-movi.sh 0.4.2        # override the upstream package the wasm comes from
#   MOVI_SRC=../movi-player ./build-movi.sh   # build from a local clone
#
# Only assets/movi.js is rebuilt. The fork patches TypeScript only; movi.wasm
# and the Emscripten glue still come from the pinned npm release, byte for byte,
# so the LGPL situation is unchanged and no Emscripten/Docker toolchain is
# needed. Node 18+ is enough.
set -euo pipefail

# The fork commit this pack is built from. Bump it after changing the fork.
MOVI_REPO="${MOVI_REPO:-https://github.com/EUye9IM/movi-player.git}"
MOVI_REF="${MOVI_REF:-01b7964eaeb2593e351071591fceed572a64d5bf}"

# The npm release the wasm + glue are taken from. Must match UPSTREAM.md.
UPSTREAM_VERSION="${1:-${MOVI_VERSION:-0.4.1}}"
WASM_SHA256="a90da45449126b10b68ac2b816aa28b9ce43cd7d3e307e7201e0ebd73f92f530"

REGISTRY="${NPM_REGISTRY:-https://registry.npmjs.org}"
TARBALL="$REGISTRY/movi-player/-/movi-player-$UPSTREAM_VERSION.tgz"

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ASSETS_DIR="$REPO_DIR/assets"
SRC="${MOVI_SRC:-}"

if [ ! -d "$ASSETS_DIR" ]; then
  echo "error: $ASSETS_DIR is missing — that is the only directory dufs serves" >&2
  exit 1
fi
if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "error: node and npm are required" >&2
  exit 1
fi

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

if [ -z "$SRC" ]; then
  echo "==> fork $MOVI_REPO @ ${MOVI_REF:0:12}"
  git clone --quiet "$MOVI_REPO" "$WORK_DIR/movi"
  git -C "$WORK_DIR/movi" checkout --quiet "$MOVI_REF"
  SRC="$WORK_DIR/movi"
else
  echo "==> local source $SRC"
fi

HEAD="$(git -C "$SRC" rev-parse HEAD)"
if [ "$HEAD" != "$MOVI_REF" ]; then
  echo "warning: $SRC is at ${HEAD:0:12}, not the pinned ${MOVI_REF:0:12}" >&2
  if [ -z "${MOVI_SRC:-}" ]; then
    echo "error: a fresh clone must be at the pinned commit" >&2
    exit 1
  fi
fi
if [ -n "$(git -C "$SRC" status --porcelain)" ] && [ -z "${MOVI_SRC:-}" ]; then
  echo "error: fresh clone is dirty" >&2
  exit 1
fi

echo "==> movi-player@$UPSTREAM_VERSION (wasm + glue)"
echo "    $TARBALL"
curl -fsSL --retry 3 --max-time 300 -o "$WORK_DIR/upstream.tgz" "$TARBALL"
mkdir -p "$WORK_DIR/upstream"
tar xzf "$WORK_DIR/upstream.tgz" -C "$WORK_DIR/upstream" \
  package/dist/wasm package/dist/movi.wasm

# The build imports ../../dist/wasm/{movi.js,external/movi.js}; seed them from
# the published package instead of rebuilding FFmpeg.
rm -rf "$SRC/dist/wasm"
mkdir -p "$SRC/dist"
cp -R "$WORK_DIR/upstream/package/dist/wasm" "$SRC/dist/wasm"
cp "$WORK_DIR/upstream/package/dist/movi.wasm" "$SRC/dist/movi.wasm"

echo "==> npm ci"
(cd "$SRC" && npm ci --no-audit --no-fund >/dev/null)

echo "==> building element.slim.global.js"
(cd "$SRC" && MOVI_ENTRY=element.slim MOVI_FORMAT=iife MOVI_JOBS=1 \
  node scripts/build-standalone.js >/dev/null)

BUILT="$SRC/dist/element.slim.global.js"
[ -s "$BUILT" ] || { echo "error: $BUILT was not produced" >&2; exit 1; }
if [ "$(wc -c < "$BUILT")" -lt 1000000 ]; then
  echo "error: $BUILT is implausibly small — refusing to install" >&2
  exit 1
fi

# Check the wasm before touching assets/.
cp "$SRC/dist/movi.wasm" "$WORK_DIR/movi.wasm"
ACTUAL_WASM="$(sha256 "$WORK_DIR/movi.wasm")"
if [ "$ACTUAL_WASM" != "$WASM_SHA256" ]; then
  echo "error: movi.wasm is $ACTUAL_WASM" >&2
  echo "       expected $WASM_SHA256" >&2
  echo "       The fork now rebuilds WASM. Update this script and UPSTREAM.md," >&2
  echo "       and satisfy the LGPL source-offer obligation before shipping it." >&2
  exit 1
fi

cp "$BUILT" "$ASSETS_DIR/movi.js"
cp "$WORK_DIR/movi.wasm" "$ASSETS_DIR/movi.wasm"

printf '\n==> Done\n'
printf '    %-12s %10s bytes  %s\n' "movi.js" "$(wc -c < "$ASSETS_DIR/movi.js")" "$(sha256 "$ASSETS_DIR/movi.js")"
printf '    %-12s %10s bytes  %s\n' "movi.wasm" "$(wc -c < "$ASSETS_DIR/movi.wasm")" "$ACTUAL_WASM"
printf '\n    Next:\n'
printf '      ./bump-assets.sh            # update the movi-version meta\n'
printf '      node --check assets/index.js\n'
printf '      git diff --stat             # expect assets/movi.js + assets/index.html\n'
printf '      # index.html changed, so deploy it and restart dufs\n'
