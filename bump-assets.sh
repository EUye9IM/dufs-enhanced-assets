#!/bin/sh
# Bake each mutable asset's mtime into index.html as its cache-busting version.
#
# Why: dufs serves everything under --assets with
#   Cache-Control: public, max-age=31536000, immutable
# and ignores query strings, so a deployed index.js would keep running from cache for up to a
# year. index.html itself is `no-cache`, so it is always fresh and can point at a new URL.
#
# Run this after editing assets/index.css, assets/index.js or assets/movi.js,
# before committing. index.html, movi.wasm, favicon.ico and trust/ are
# deliberately left unversioned; movi.js is versioned through the
# movi-version meta because it is rebuilt from our fork.
set -eu
cd "$(dirname "$0")"

STAMP=assets/index.html

for name in index.css index.js; do
  file="assets/$name"
  [ -f "$file" ] || { echo "bump-assets: missing $file" >&2; exit 1; }
  version=$(date -r "$file" +%s)
  # temp file + mv: `sed -i` is not portable across GNU and BSD userlands
  sed "s|\\(__ASSETS_PREFIX__$name\\)?v=[0-9]*|\\1?v=$version|" "$STAMP" > "$STAMP.tmp"
  mv "$STAMP.tmp" "$STAMP"
  printf '%-10s %s\n' "$name" "$version"
done

movi_file=assets/movi.js
[ -f "$movi_file" ] || { echo "bump-assets: missing $movi_file" >&2; exit 1; }
grep -q 'name="movi-version"' "$STAMP" || { echo "bump-assets: missing movi-version meta" >&2; exit 1; }
movi_version=$(date -r "$movi_file" +%s)
sed "s|\\(name=\"movi-version\" content=\"\\)[0-9]*\\(\"\\)|\\1$movi_version\\2|" "$STAMP" > "$STAMP.tmp"
mv "$STAMP.tmp" "$STAMP"
printf '%-10s %s\n' "movi.js" "$movi_version"

echo
echo "Now commit assets/index.html with the change, and deploy it too."
echo "index.html is read by dufs at startup, so a changed movi/index version needs a restart."
