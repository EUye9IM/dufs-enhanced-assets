# dufs-videojs-assets

A read-only frontend asset pack for [dufs](https://github.com/sigoden/dufs), built with
TypeScript and Bun, using Video.js 10's default UI loaded from the CDN.

It replaces dufs's embedded frontend with:

- a simple read-only file list (folders, files, size, modified time),
- a **▶ Play** button on media rows that opens `<file>?view`,
- a `?view` player page using the default Video.js video or audio UI.

This branch deliberately drops movi-player, jassub, TLS trust pages, and all write actions
(upload / delete / move / edit). Playback is whatever the browser's native media engine and
Video.js can handle; unsupported containers/codecs show Video.js's error dialog.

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
