# UPSTREAM

Exact upstream versions this asset pack is based on, plus the procedure for moving each
of them forward. Update this file in the same commit that changes the assets.

---

## Baseline

| Component | Version | Origin |
|---|---|---|
| dufs (frontend assets) | **0.47.0** | https://github.com/sigoden/dufs (`assets/`) |
| movi-player | **0.4.1 + fork `EUye9IM/movi-player` @ `d0eba7b`** | https://registry.npmjs.org/movi-player (`movi.wasm` + glue) and https://github.com/EUye9IM/movi-player (`movi.js`) |

## Local modifications to the dufs assets

Re-apply these when syncing to a newer dufs. Everything else must stay byte-identical.

| File | Change |
|---|---|
| `assets/index.html` | `+ <meta name="dufs-assets-prefix" content="__ASSETS_PREFIX__">` in `<head>` |
| `assets/index.html` | `?v=<mtime>` query on the `index.css` / `index.js` tags — rewritten by `bump-assets.sh`, never hand-edited |
| `assets/index.html` | `.trust-link` anchor appended to `.toolbox`: the always-visible 🔒 Trust entry to `trust/index.html` |
| `assets/index.html` | `.play-all` anchor in `.toolbox`; `.playlist-page` block (stage + status + list panel with prev/next/shuffle) in `.main` |
| `assets/index.js` | `MEDIA_VIDEO_FORMATS`, `MEDIA_AUDIO_FORMATS`, `MEDIA_FORMATS`, `MOVI_SCRIPT`, `MOVI_ELEMENT` constants |
| `assets/index.js` | `IFRAME_FORMATS`: audio entries (`.mp3 .ogg .wav .m4a`) removed — the player handles them first |
| `assets/index.js` | `ICONS.play` entry |
| `assets/index.js` | `addPath()`: `isVideo` / `isAudio` / `isPlayable` / `actionPlay` (title switches to "Play audio"), folder rows get `actionPlay` (`<folder>/?play`, title "Play folder"), `actionView` gains `&& !isPlayable`, `actionPlay` rendered before `actionDownload` |
| `assets/index.js` | `setupIndexPage()` + `setupPlayAllButton()`; `fetchDirectoryData()`, `collectPlaylistItems()`, `setupPlaylistPage()` (recursive `?play` playlist page); `addTrustHint()`, `isAudioUrl()` |
| `assets/index.js` | `loadMovi()` + `mountVideoPlayer()` (new functions, before `setupEditorPage`); `assetsPrefix()`; `detectCertificateTrust()` + `TRUST_PROBE`, which mounts a hint linking to the trust page when the certificate is untrusted |
| `assets/index.js` | `mountVideoPlayer()` sets `fastseek="keys gestures"` (arrow keys + swipe seek; no ±10s buttons) |
| `assets/index.js` | `mountVideoPlayer()` sets `audioonly` for `MEDIA_AUDIO_FORMATS`; error copy generalised to "This file could not be decoded." |
| `assets/index.js` | `setupEditorPage()`: video branch inside `if (!DATA.editable)` |
| `assets/index.css` | `body.has-movi-player`, `body.has-movi-player .editor-page`, `.movi-player`, `.movi-player:not(:defined)`, `.movi-player.movi-audio-strip`, `.movi-hint`, `.movi-hint a`, `.trust-link`, `.play-all`, `.playlist-page` and its stage/panel/list rules |

Search for any of those symbols to find the current extent of the diff:

```bash
grep -n "MEDIA_VIDEO_FORMATS\|MOVI_SCRIPT\|MOVI_ELEMENT\|TRUST_PROBE\|ICONS.play\|loadMovi\|assetsPrefix\|detectCertificateTrust\|mountVideoPlayer\|has-movi-player\|movi-hint\|dufs-assets-prefix" assets/index.*
```

### Local modifications to movi-player

`assets/movi.js` is built from https://github.com/EUye9IM/movi-player at the commit pinned in
`build-movi.sh` (`d0eba7bff5d6cce6ce119a8bddc036a9d256c5ba`), based on v0.4.1. The patches are on
branch `dufs/multi-cue`:

| Change | Why |
|---|---|
| `CanvasRenderer`: keep `activeSubtitleCues[]`, render every covering cue | A bilingual track is two `Dialogue:` events at the same timestamp; only the most-centred one used to survive |
| `setSubtitleCues()`: dedupe by `(start, text)` instead of start alone | Two languages sharing a start time replaced each other |
| `MoviPlayer.startExternalSubtitles()`: render all covering external cues | It took only the first `findIndex` match |
| `SubtitleDecoder`: serialize decode + read, drop packets from a closed track generation | The WASM context holds one `AVSubtitle`; back-to-back packets overwrote each other before the first was read |
| `subtitleCues`/`CanvasRenderer`: drop ASS vector-drawing cues | `\p1`/`\p4` typesetting paths were printed as text once every cue was rendered |
| 0.4.2 `dcc07a3` cherry-pick: host `SubtitleRenderer` overlay ownership | The element handed the renderer over before the overlay existed, so `mount()` never ran and the text path hid/cleared it |

Only the TypeScript is patched. `assets/movi.js` is a fresh IIFE build; `assets/movi.wasm` and the
Emscripten glue still come from the 0.4.1 npm tarball, byte for byte. The fork's TS stays under
Apache-2.0; the FFmpeg inside the wasm stays LGPL-2.1-or-later (`LICENSE-LGPL-2.1.txt`).

### Files that exist only here (no upstream counterpart)

| Path | Purpose | Served to clients |
|---|---|---|
| `scripts/gen-tls.sh` | mints the private CA, server certificate and iOS profile | no |
| `assets/trust/index.html` | "trust this server" instructions, links to the published CA | yes |
| `assets/trust/probe-sw.js` | no-op service worker whose registration tells the player whether the certificate is trusted (must be served as `text/javascript`) | yes |
| `assets/trust/ca.crt`, `assets/trust/*.mobileconfig` | generated by the script, gitignored | yes (public keys only) |
| `tls/` | generated key material, gitignored | **never** |

When re-applying the dufs diff, keep the `assets/` split: dufs substitutes
`__ASSETS_PREFIX__` **only** in the rendered HTML string, so every served file must live
under the one `--assets` directory, and nothing private may live there.

## Syncing dufs assets to a newer dufs

```bash
# 1. Take the pristine upstream files (adjust the path/version)
git show <dufs-tag>:assets/index.html > /tmp/up/index.html   # etc.

# 2. Diff against ours, keeping our modifications
diff -u /tmp/up/index.js assets/index.js

# 3. Re-apply the table above, then verify:
node --check assets/index.js
dufs /tmp/dufs-fixtures --assets "$PWD/assets" --bind 127.0.0.1 --port <port>
#    - <meta name="dufs-assets-prefix"> renders as /__dufs_v<version>__/
#    - video rows show ▶, text rows do not, no duplicate "View file" icon
#    - /__dufs_v<version>__/movi.wasm returns 200 application/wasm
#    - /__dufs_v<version>__/trust/ serves the trust page
```

Watch out for these dufs internals when re-applying — the design depends on them:

| Expectation | dufs location (0.47.0) |
|---|---|
| `?view` / `?edit` have no permission gate, only read access | `src/server.rs:371-378` |
| `handle_edit_file` reads only 1 KiB + `metadata.len()` | `src/server.rs:1141-1180` |
| `render_html()` substitutes placeholders **only in the HTML string** | `src/server.rs:868-874` |
| Any file under `--assets` is served under `<uri_prefix><assets_prefix>` | `src/server.rs:876-899` |
| `assets_prefix` = `__dufs_v{CARGO_PKG_VERSION}__/` | `src/server.rs:76` |
| `EditData.href` does **not** include `uri_prefix` | `src/server.rs:1149-1153` |
| `baseUrl()` in the frontend strips the query string | `assets/index.js` |

## movi-player files

| File here | Source | Size | SHA-256 |
|---|---|---|---|
| `assets/movi.js` | fork `d0eba7b`, built `element.slim.global.js` | 5 086 020 | `2337ce4eecda50f3a567a93af936d0f2142d6f75901f33c1f961e7f9e9436ae6` |
| `assets/movi.wasm` | `package/dist/movi.wasm` (0.4.1) | 5 647 290 | `a90da45449126b10b68ac2b816aa28b9ce43cd7d3e307e7201e0ebd73f92f530` |

npm tarball: `https://registry.npmjs.org/movi-player/-/movi-player-0.4.1.tgz`
(`dist.shasum` of the 0.4.1 tarball: `b148a24a9072ff37e56537bd6db88d51c712f148`)

Constraints that come from movi-player's own implementation:

- `movi.wasm` must sit **next to** `movi.js`; the wasm URL is derived from the script's own
  `src`, so the injected script must be a real `<script src>`. The JS name does not matter,
  the `.wasm` name does.
- `movi.js` is versioned through `<meta name="movi-version">` because it changes between
  deployments; `movi.wasm` is unchanged and stays unversioned.
- Only the `*.global.js` (IIFE) build is usable — this project has no bundler, so
  `import` / `require` builds are out.
- Non-DRM playback renders through a `<canvas>` in the element's shadow root; there is no
  "use the browser decoder instead" switch.
- The element loads Inter from Google Fonts via `@import` inside its shadow root.

## jassub (ASS/SSA rendering)

`assets/jassub/2.5.38/` redistributes **jassub 2.5.38** (libass + FreeType + HarfBuzz etc.
compiled to WASM), bundled for the no-build page:

| File | Source | Notes |
|---|---|---|
| `jassub.bundle.js` | esbuild bundle of `jassub/dist/jassub.js` | main thread entry |
| `worker/worker.bundle.js` | esbuild bundle of `jassub/dist/worker/worker.js` | module worker |
| `wasm/*` | `jassub/dist/wasm/*` | unmodified Emscripten glue + `.wasm` |
| `default.woff2` | `jassub/dist/default.woff2` | jassub's default font |
| `LICENSE` | `jassub/LICENSE` | LGPL-2.1-or-later and others |

`bridge.js` (hand-written) implements movi's `SubtitleRenderer` hook: it extracts the media's
embedded fonts from Matroska attachments over HTTP Range, feeds ASS packets to libass, and drives
`manualRender()`. It is only loaded when an ASS/SSA track is selected; SRT/VTT stay on the
built-in text renderer. Rebuild with `./build-jassub.sh 2.5.38`; bump `JASSUB_DIR` in
`assets/index.js` when the version changes (the directory is the cache key).

## Updating movi-player

The fork is the source of truth. Make the change there, push it, then pin the new commit here:

```bash
# 1. in ../movi-player: commit, push, note the full SHA
# 2. update MOVI_REF in build-movi.sh (and this file)
./build-movi.sh
./bump-assets.sh                 # movi.js mtime -> meta tag in index.html
node --check assets/index.js
# 3. serve and verify: an HEVC-in-MKV, an MPEG-4-in-AVI, and a bilingual ASS file
#    with two Dialogue events at the same timestamp
```

To move the upstream base (wasm/glue), change `UPSTREAM_VERSION` and `WASM_SHA256` in
`build-movi.sh`, then run the same steps.

For jassub, run `./build-jassub.sh <version>`, copy `bridge.js` into the new version
directory, and update `JASSUB_DIR` in `assets/index.js`. The assets are lazily imported, so
only ASS/SSA viewer pages pay for them.
