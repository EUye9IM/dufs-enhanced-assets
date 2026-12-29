# dufs-videojs-assets

A read-only frontend asset pack for [dufs](https://github.com/sigoden/dufs), built with
TypeScript and Bun, using Video.js 10's default UI loaded from the CDN.

It replaces dufs's embedded frontend with:

- a simple read-only file list (folders, files, size, modified time),
- a **▶ Play** button on media rows that opens `<file>?view`,
- a `?view` player page using the default Video.js video or audio UI.
  Matroska files (`.mkv`/`.mka`) are demuxed and remuxed in the browser with
  libav.js into fragmented MP4 and played through MSE; subtitle text is
  extracted into native `VTTCue`/`TextTrack` cues.

This branch deliberately drops movi-player, jassub, TLS trust pages, and all write actions
(upload / delete / move / edit). Browser-native media plays directly; `.mkv`/`.mka` goes through
the libav.js → fragmented MP4 → MSE path described in [docs/player.md](docs/player.md). Codec
support is still bounded by what the browser's media pipeline/MSE supports (H.264 + AAC is the
tested path). Subtitle text tracks are extracted separately; ASS positioning and bitmap
subtitles are not rendered. HTTPS is not required for playback.

## Build

```bash
bun install
bun run typecheck
bun run build
```

`bun run build` bundles `src/main.ts` and `src/style.css` with Bun and writes the deployable
directory to `dist/`:

```text
dist/
  index.html
  favicon.ico
  assets/main-<hash>.js
  assets/style-<hash>.css
  libav/<libav-version>/
```

Bun is configured to use `https://registry.npmmirror.com` in `~/.bunfig.toml`; `bun.lock`
records the resolved mirror URLs.

## Deploy

See [docs/deploy.md](docs/deploy.md) for the full deployment guide. Short version:

```bash
dufs /srv/files --assets /path/to/dist --port <port>
```

The built `index.html` intentionally keeps dufs's `__ASSETS_PREFIX__` and `__INDEX_DATA__`
placeholders. dufs substitutes them when serving pages; do not replace them with fixed paths.
Because dufs reads `index.html` once at startup, restart dufs after deploying a new build.

## Video.js CDN

On `?view` pages the frontend injects one module script from:

```text
https://cdn.jsdelivr.net/npm/@videojs/cdn@10.10.0/video.js
https://cdn.jsdelivr.net/npm/@videojs/cdn@10.10.0/audio.js
```

The version is pinned in `src/main.ts`. Clients need access to `cdn.jsdelivr.net`; the file
list itself has no external dependency. To self-host later, mirror the CDN package and change
`VIDEOJS_CDN`.

## Release

`.github/workflows/release.yml` runs on any tag push and on manual dispatch:

1. install with `bun install --frozen-lockfile`,
2. run typecheck and build,
3. package `dist/` as both `.zip` and `.tar.gz`,
4. upload the archives as workflow artifacts,
5. for tag builds, create a GitHub Release with both archives attached.

Any tag name works, including branch-style tags such as `videojs` or `movi`:

```bash
git tag videojs
git push origin videojs
```
