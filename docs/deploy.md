# Deployment

## Requirements

- dufs **0.47.0** (the version whose HTML placeholders this frontend targets).
- A static copy of `dist/` — either from a GitHub Release archive or built with
  `bun install && bun run build`.
- Clients running `?view` need access to `cdn.jsdelivr.net` because Video.js is loaded from
  the CDN. The directory list page works without it. See [player.md](player.md) for the
  Matroska remux pipeline and its codec/subtitle limits.

## Using a release artifact

Download `dufs-enhanced-assets-<version>.zip` or `.tar.gz` from the GitHub Releases page and
extract it to a directory of your choice, for example `/opt/dufs-assets`. The extracted
directory must contain `index.html` at its root:

```text
/opt/dufs-assets/
  index.html
  favicon.ico
  assets/
  libav/<libav-version>/
```

Run dufs with that directory passed to `--assets`:

```bash
dufs /srv/files --assets /opt/dufs-assets --port <port>
```

Only the extracted directory needs to be deployed; Node, Bun, and the source tree are not
required on the server.

## Building from source

```bash
bun install --frozen-lockfile
bun run typecheck
bun run build
```

Copy the generated `dist/` directory to the server and point `--assets` at it.

## How dufs serves the build

- Every file under `--assets` is served under the versioned prefix
  `/__dufs_v<dufs-version>__/`.
- dufs replaces `__ASSETS_PREFIX__` in the rendered HTML only, so the built `index.html`
  contains that placeholder in its favicon, stylesheet, and script URLs. Do not edit the built
  HTML to use fixed absolute or relative paths.
- dufs injects each page's data into `<template id="index-data">__INDEX_DATA__</template>`;
  the frontend reads it to render either the directory listing (`DATA.kind === "Index"`) or
  the player page (`DATA.kind === "View"`).
- dufs reads `index.html` **once at startup**. After deploying a new build (which changes
  `index.html` and its hashed asset names), restart dufs. The hashed files under `assets/`
  can stay in place; browsers fetch the new hashes from the new HTML.

## Printing the actual asset prefix

```bash
UA="Mozilla/5.0"
curl -s -A "$UA" "http://<host>:<port>/" | grep -o '/__dufs_v[^/]*__/'
```

The asset prefix in the rendered HTML should be the dufs version's prefix, not a hard-coded
path.

## HTTPS

This build uses browser-native media playback through Video.js and MSE, so HTTPS is not
required for playback and there is no certificate-trust page. Serve over HTTPS if you need
transport privacy or expose dufs outside a trusted network; WebCodecs is not used here.

## CDN and offline use

`?view` pages load Video.js 10.10.0 from `cdn.jsdelivr.net` with dynamic module scripts. To run
on an offline LAN:

1. Host the `@videojs/cdn@10.10.0` package directory on the same origin (keep its whole
   directory layout because entry files import shared chunks).
2. Change `VIDEOJS_CDN` in `src/main.ts` to the hosted base URL.
3. Rebuild and redeploy.

## Release pipeline

`.github/workflows/release.yml` triggers on any tag push and manual `workflow_dispatch`.
It installs dependencies with Bun frozen-lockfile, runs typecheck and build, creates zip and
tar.gz archives of `dist/`, uploads them as workflow artifacts, and for tag pushes creates a
GitHub Release with both archives attached.

Any tag name is accepted, for example `v0.1.0`, `videojs`, or `movi`:

```bash
git tag videojs
git push origin videojs
```
