# dufs Asset Pack Conventions

> Scope: everything in this repository. This project is **not** a web app — it is a
> replaceable static asset pack for [dufs](https://github.com/sigoden/dufs), mounted at
> runtime with `dufs --assets <this-repo>/assets`. These rules are the ones that will
> actually break the deployment if ignored.

---

## 1. Hard constraints

| Rule | Why |
|---|---|
| Never modify dufs Rust source | The whole value of this repo is that upgrading dufs means swapping a binary, not rebasing a fork. |
| No build step at serve time: no `package.json`, no `node_modules`, no bundler, no TypeScript on the deploy target | dufs loads `index.html` / `index.js` / `index.css` verbatim. `assets/movi.js` and `assets/jassub/` are prebuilt by `build-movi.sh` / `build-jassub.sh` and committed; the deploy target never runs Node. |
| Third-party browser libraries must load without a bundler | Either a `*.global.js` IIFE (movi) or an ESM module loaded with dynamic `import()` (jassub). `require` builds cannot be used. |
| Never hand-edit `assets/movi.js` / `assets/movi.wasm` | `movi.js` is built by `build-movi.sh` from the pinned fork; `movi.wasm` and the glue stay byte-identical to the upstream npm dist. |
| Never hard-code the asset URL prefix | See §2. |
| **Nothing private under `assets/`** | That directory is an HTTP namespace: every file in it is served under `/__dufs_v<ver>__/`. Certificates and the trust page are fine there (public keys); private keys, dumps, notes never are. `tls/` sits *next to* `assets/`, not inside it, and `scripts/gen-tls.sh` fails if a PEM private key appears under `assets/`. |
| Only `assets/` is ever passed to `--assets` | Everything else (`scripts/`, `tls/`, docs, licences) must stay unservable by construction, not by discipline. |

## 2. Asset URL prefix (the #1 source of 404s)

dufs serves the `--assets` directory under a **versioned** prefix:

```
<uri_prefix>  +  "__dufs_v{dufs-version}__/"  +  <file>
/             +  "__dufs_v0.47.0__/"          +  movi.js     → /__dufs_v0.47.0__/movi.js
```

`GET /movi.js` is **404**. `GET /__dufs_v0.47.0__/movi.js` is 200.

`__ASSETS_PREFIX__` is substituted by `render_html()`, and **only in the HTML string** —
`index.js` and `index.css` are served as-is, so JavaScript cannot see the placeholder.
The prefix is therefore handed to JS through a meta tag:

```html
<meta name="dufs-assets-prefix" content="__ASSETS_PREFIX__">
```

```js
const $meta = document.querySelector('meta[name="dufs-assets-prefix"]');
const prefix = $meta ? $meta.content : "";
script.src = prefix + "movi.js" + (version ? `?v=${version}` : "");
```

The prefix carries `Cache-Control: immutable` with a one-year max-age, and a dufs upgrade changes
the prefix, which invalidates it for free. **A change of ours does not** — see §2.1.

### 2.1 Cache busting for our own files

dufs sends `public, max-age=31536000, immutable` for every file under `--assets`, ignores query
strings, and exposes no header/cache switch. So a deployed `index.js` change is invisible to any
browser that has already loaded it, for up to a year, with no error message.

The lever is `index.html`: dufs serves it `no-cache`, so it is always fresh and can point at a new
URL. Two tags in it carry a per-file version:

```html
<link rel="stylesheet" href="__ASSETS_PREFIX__index.css?v=<mtime>">
<script src="__ASSETS_PREFIX__index.js?v=<mtime>"></script>
```

`./bump-assets.sh` rewrites both from `date -r <file> +%s` (portable GNU/BSD, no `sed -i`) and is
idempotent.

**`index.html` is read once, at startup.** dufs keeps the rendered template in memory; `index.css`
and `index.js` are read per request. Measured with a running instance:

| File edited while dufs runs | Served after the edit, no restart |
|---|---|
| `assets/index.html` | **no** (still the copy loaded at startup) |
| `assets/index.css` | yes |
| `assets/index.js` | yes |

So a change to `index.html` — including a `bump-assets.sh` run — needs `systemctl restart dufs`
on the deploy target, while a CSS/JS-only change does not. Symptom of forgetting: the served HTML
still shows `index.css` with no `?v=`, so browsers keep their long-cached URL and the deploy looks
like it did nothing.

Rules:

- **Run `./bump-assets.sh` after editing `assets/index.css` / `assets/index.js` or rebuilding
  `assets/movi.js`, before committing.** This is also written into `AGENTS.md` because forgetting
  it silently reproduces the stale-cache bug — the change simply never arrives.
- **One version per file.** Editing `index.js` must not invalidate a cached `index.css`.
- **Never version `index.html` itself** (it is `no-cache`; a query there would only defeat the
  mechanism). **`movi.js` is versioned through the `movi-version` meta** because it is rebuilt from
  our fork; **`movi.wasm` / `favicon.ico` / `trust/*` stay unversioned** — they change only on an
  upstream sync, and their long cache saves ~10 MB per visitor.
- **jassub is versioned by directory** (`assets/jassub/2.5.38/`), not by query. Bumping the
  version changes the path, which is the cache key; update `JASSUB_DIR` in `assets/index.js` in
  the same commit. It is lazily imported only when an ASS/SSA track is selected.
- **Keep using `__ASSETS_PREFIX__`** in those tags; a hard-coded prefix is still the #1 source of
  404s.
- mtime is not a content hash: `touch` or re-extracting an archive bumps the version with no
  content change, costing one unnecessary download. `sha256sum | cut -c1-8` is a drop-in
  replacement if that ever matters.

## 3. Page states and the data contract

The shell is one HTML file rendered in three modes, chosen server-side:

| `DATA.kind` | Meaning | Where the frontend handles it |
|---|---|---|
| `Index` | Directory listing | `setupIndexPage()` |
| `Edit` | `?edit` | `setupEditorPage()` (write toolbar if `allow_upload` / `allow_delete`) |
| `View` | `?view` | `setupEditorPage()` (read-only) |

Facts worth remembering (verified against dufs 0.47.0):

- `?view` and `?edit` have **no permission gate** — only read access is enforced.
  `--allow-upload` / `--allow-delete` merely drive which buttons the frontend shows.
- `?view` costs nothing for large files: the server reads 1 KiB and `metadata.len()`.
- `DATA.editable` is false for anything over 4 MiB or not detected as text.
- **`DATA.href` does not contain `uri_prefix`.** Always build file URLs with
  `baseUrl()` (`location.href` minus query/hash), never from `DATA.href`.
- `?edit` and `?view` share the same `if (!DATA.editable)` branch, so anything added
  there applies to both.

## 4. Adding an action button

All row actions are built as HTML strings inside `addPath()` and injected into
`.cell-actions`. To add one:

1. Build the action next to the other `action*` variables, reusing existing helpers
   (`newUrl()`, `extName()`, `baseName()`, `ICONS.*`) instead of new ones.
2. Push it into `actionCell` in the intended order.
3. Check it does not duplicate an existing icon that points at the same URL — dufs
   suppresses its own "View file" icon when `?edit` is available purely to avoid two
   icons with the same destination. Mirror that discipline.

Decision rule for anything that needs to know "which files are videos": an **extension
whitelist is fine for choosing UI**, and is **not** acceptable as a decoder decision.
Extensions do not describe codecs (`.mp4` can be HEVC, `.mkv` can be H.264), and a wrong
guess reproduces the black-frame bug this project exists to fix.

### 4.2 Audio files

`MEDIA_AUDIO_FORMATS` (`assets/index.js`) decides which rows get the ▶ action titled "Play audio"
and which `?view` pages mount the player with `audioonly`. That attribute matters: without it movi
reserves a video surface and the page shows an empty frame instead of its audio strip.

**The list is measured, not assumed.** Each entry was loaded through the bundled
`movi.js` + `movi.wasm` against a real file:

| Extension | Result | Codec reported |
|---|---|---|
| `.mp3` | ok, 8 s | `mp3` |
| `.flac`, `.fla` | ok, 8 s | `flac` |
| `.m4a`, `.m4b` | ok, 8 s | `aac` |
| `.aac` (ADTS) | ok, 8.69 s (ADTS duration is estimated) | `aac` |
| `.ogg`, `.oga` (opus) | ok, 8.01 s | `opus` |
| `.ogg` (vorbis) | ok, 8 s | `vorbis` |
| `.opus` | ok, 8.01 s | `opus` |
| `.wav` | ok, 8 s | `pcm_s16le` |
| `.wma` | ok, 8.03 s | `wmav2` |
| `.mka` | ok, 8 s | `flac` |
| `.aiff` | **`Failed to open media: File is corrupted or in an unsupported format`** | — |

So the container's reputation is not the criterion — movi's wasm ffmpeg demuxers are. `.wma`
works, `.aiff` does not. Re-measure before adding an extension; a wrong entry means a ▶ button
that leads to an error page.

Audio extensions must **not** also sit in `IFRAME_FORMATS`: the media branch runs first, so the
iframe entry becomes dead code (that is why `.mp3 .ogg .wav .m4a` were removed from it).

Layout: movi sets its own height (≈56 px) and adds `movi-audio-strip` in audio mode, so the §6
flex chain cannot stretch it — the strip would sit at the top of a full-height empty page. The one
audio-specific rule centres it and caps the width:

```css
body.has-movi-player .editor-page>.movi-player.movi-audio-strip {
  align-self: center;
  width: min(100%, 48em);
  margin-top: auto;
  margin-bottom: auto;
}
```

Note that at narrow widths the strip inherits the same pre-existing horizontal overflow as video
(dufs' 246 px search field makes the header ~538 px wide at a 390 px viewport), so `min(100%, …)`
resolves against a 506 px content box. That is upstream behaviour, visible on video pages too —
not something this rule introduces.

### 4.1 Visited-link styling (`:visited`)

The play / view actions are `<a href="...?view">` links, so the browser's own history marks them
once opened. `index.css` dims them with `color: var(--text-tertiary)` — no storage, no JS, and it
survives a reload. Chrome's privacy rules make this narrower than it looks:

| Constraint | Consequence |
|---|---|
| Only colour-type properties may change on `:visited` (`color`, `background-color`, `border-*-color`, `outline-color`, `fill`, `stroke`) | no `opacity`, no `content`, no `background-image` — you cannot add a ✓ badge |
| Descendants and pseudo-elements do not get visited styles | `a:visited svg { fill: … }` does nothing |
| `getComputedStyle()` reports the unvisited value | **the state cannot be read from JS at all** |

Because of the second row the icon's colour must reach the SVG through inheritance instead:

```css
.cell-actions a[href$="?view"] { color: var(--svg-primary) }        /* base: the old icon colour */
.cell-actions a[href$="?view"] svg { fill: currentColor }           /* inherit the anchor's colour */
.cell-actions a[href$="?view"]:visited { color: var(--text-tertiary) }
```

Without the first rule the icon falls back to the UA link colour (blue), because
`svg { fill: var(--svg-primary) }` is overridden once the fill becomes `currentColor`. This was
the first version of this change and it was measurably wrong.

Final values: icon `#a0a4a8` / dark `#6b6b6b`, plus a soft chip behind the watched icon
(`background-color: #e3e8ee` / `#333`, with the padding and radius in the base rule so the row
never moves). Theme tokens cannot express this: `--text-secondary` is `#ddd` in the dark scheme,
which nearly vanishes on black, and `--text-tertiary` (`#586069`) is too close to `#24292e` in the
light scheme to read on a 16px icon. A first attempt with `--text-tertiary` was rejected by the
user as "too weak", which is the measurement that matters here.

**The filename cannot dim when a video is watched**, and that is a browser rule, not a choice:
the name link points at `/x.mp4` while the player lives at `/x.mp4?view`, and `:visited` matches
the exact URL. Only the play/view action — the one whose href has `?view` — can carry the mark.
Making the name reflect it would require changing the name link's destination (a behaviour change)
or JS + localStorage (a storage decision), not more CSS.

Verifying this needs a real navigation *and* a pixel comparison, because JS cannot read the state:

- `Page.navigate` to the target URL and back does **not** mark the link visited; a dispatched
  mouse click (`Input.dispatchMouseEvent` pressed/released on the link) does.
- Compare `Page.captureScreenshot` **clips** of the two rows before/after and hash the PNG bytes:
  the visited row must change, every other row must stay byte-identical. Reading a colour with
  `getComputedStyle` will always show the unvisited value and proves nothing.

## 5. Secure context vs. certificate trust

Two different questions, and only one of them can be answered by the platform:

| Question | API | Answer |
|---|---|---|
| Is this origin allowed to use WebCodecs? | `window.isSecureContext` | scheme only — `https` is always `true`, even with a certificate nobody trusts |
| Does the browser trust this certificate? | **no API** | must be probed indirectly |

WebCodecs (`VideoDecoder` / `AudioDecoder`) is `[SecureContext]`. On `http://<lan-ip>` it does
not exist at all, so the wasm player silently degrades to software decoding on the main thread:
~6 fps instead of realtime for 1080p H.264, and the saturated main thread also slows the
player's own `fetch` calls — which makes it *look* like a network problem. Before blaming the
network, check `window.isSecureContext` and `typeof VideoDecoder`, and measure both directions
(paused fetch throughput vs. frames decoded per second).

### Reaching the trust page

`assets/trust/index.html` is linked from the header of **every** page: an `<a class="trust-link">`
appended to `.toolbox` in `index.html` (icon + "Trust" label, label hidden under 600 px). It is
unconditional — the hint on the player page only appears when the certificate is *untrusted*, so
without this link a visitor who dismissed the hint once has no way back to the instructions.

Two rules:

- Link `trust/index.html`, never `trust/`. dufs' assets handler resolves files only; a
  trailing-slash directory URL returns `500 Is a directory (os error 21)` (§9).
- It lives in `.toolbox`, not `.toolbox-right`. Measured at 390 px wide: `.toolbox-right` lands at
  x≈474 — past the right edge, unreachable on a phone — while `.toolbox` keeps the link at
  x≈44–318 inside the viewport. The header's own overflow at that width is pre-existing (the
  246 px search field), so do not "fix" it here.

### The certificate probe (load-bearing)

A visitor who clicked through the certificate interstitial is on an **unauthenticated**
connection: anyone on the LAN can impersonate the server. Nothing in JavaScript exposes that,
but the service worker script fetch does not inherit the click-through exception, so
registration is a same-origin, causally-correct probe:

```js
detectCertificateTrust()   // "trusted" | "untrusted" | "insecure" | "unknown"
```

| Result | Meaning | UI |
|---|---|---|
| `untrusted` | registration threw with a certificate/SSL message | show `.movi-hint` → trust page |
| `trusted` | registration resolved | nothing |
| `insecure` | `!isSecureContext` (no service worker possible) | nothing |
| `unknown` | no service worker API, or an unrelated failure (404, CSP, MIME) | nothing |

Rules:

- **Fail safe to `unknown`, never to `untrusted`.** Match the failure message, do not just check
  that registration failed — a missing or broken `assets/trust/probe-sw.js` must not accuse a
  correctly configured visitor.
- `assets/trust/probe-sw.js` is load-bearing: it must keep being served (dufs serves `.js` as
  `text/javascript`) and must stay a no-op (no `fetch` handler, no cache) because the code
  unregisters it right after the answer arrives.
- Probe on the **player page only**, after the player is mounted; do not block mounting on it.
- Do not "fix" this by serving plain HTTP as well, by a second port, or by a cross-origin
  `no-cors` request: `no-cors` resolves opaque whatever happens, and a second listener only adds
  infrastructure for the same answer.
- `http://localhost` **is** secure; `http://192.168.x.x` is not. Over plain HTTP the probe cannot
  run at all (`navigator.serviceWorker` is `undefined`) and no warning is shown — the deployment
  is TLS-only by design.
- Do not try to solve this from the page: a page cannot install a CA, and dufs cannot take a key
  generated in a browser. The supported path is `scripts/gen-tls.sh` (private CA + server cert)
  plus the trust page at `assets/trust/index.html`, served by the same dufs instance so no file
  has to be copied between devices. The hint links to it; keep that link working (prefix from
  the meta tag, never hard-coded).
- Serving `ca.crt` is safe — it is a public key. Only `tls/ca.key` / `tls/dufs.key` are secrets.

## 6. Player page layout

`body.has-movi-player` is the one scope where we take over the page's vertical layout. Two
rules, both learned from a real bug report:

| Rule | Why |
|---|---|
| Never hard-code the dufs header height | `.head` is `display: flex; flex-wrap: wrap` — a long breadcrumb makes it 97 px instead of 49 px. The old `height: calc(100vh - 3.1em)` assumed one row and pushed ~47 px of the player (its whole control bar) below the fold. |
| Every level between `<body>` and the player must be a flex item with a definite height | `body > .head`, `body > .main`, `.main > .editor-page`. miss one and the player falls back to its inline `aspect-ratio` (`width × 9/16`), leaving a letterboxed box plus dead space instead of filling the page. |

Current shape:

```css
body.has-movi-player { display: flex; flex-direction: column; height: 100dvh; overflow: hidden }
body.has-movi-player .head { flex: 0 0 auto }
body.has-movi-player .main { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column }
body.has-movi-player .editor-page { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden }
body.has-movi-player .editor-page > .not-editable { flex: 0 0 auto }   /* error message keeps its space */
body.has-movi-player .editor-page > .movi-player { flex: 1 1 0; min-height: 0 }
```

Notes:

- movi-player writes an inline `aspect-ratio` and `--movi-player-*` custom properties on the
  host element. Do **not** try to override them with `!important`; give it a definite height
  instead and its own canvas letterboxes the frame correctly (verified with 4:3 content).
- `100dvh` with a `100vh` fallback: a dynamic mobile toolbar otherwise leaves the control bar
  under the toolbar.
- Verification is measurable, not visual: `.movi-player` bottom edge must equal
  `innerHeight` (±1 px) for a one-row header, a two-row header (deep path) and a three-row
  header (narrow window), and `document.body.scrollHeight` must equal `innerHeight`.

## 7. Seeking: the `fastseek` channels

`movi.js` implements three independent seek channels behind one attribute. **When the attribute
is absent all three are off** — that was the state of this project until the arrow keys were
reported as dead. `mountVideoPlayer()` therefore sets them explicitly:

```js
$player.setAttribute("fastseek", "keys gestures");
```

| Channel | Ours | Behaviour inside `movi.js` |
|---|---|---|
| `keys` | **on** | `←`/`→` = `performRelativeSeek()` ±10 s, chained within 1 s (10 → 20 → 30 …); `Ctrl`/`Cmd` + `←`/`→` = ±1 frame |
| `gestures` | **on** | horizontal drag on the picture = `dx / width × 90` s, continuous, OSD `mm:ss / mm:ss`; double-tap left 30 % / right 30 % = ∓10 s; double-tap centre = fullscreen |
| `buttons` | **off** | would add ±10 s buttons to the control bar — the bar is already full width on a phone, and the same seek is reachable three other ways |

Traps, all measured:

- **`fastseek=""` means all three.** An empty value is not "nothing"; spell the channels out.
- **The keys need focus.** The listener is on the host element, and movi focuses itself on any
  `pointerdown` inside it. Pressing `→` on a freshly loaded page (`activeElement === BODY`)
  does nothing — `30 → 30`. After clicking the picture, the play button or the progress bar,
  three presses measured `100.27 → 110.73 → 120.71 → 130.47`. We deliberately do **not**
  autofocus on mount (a script-triggered focus can raise a focus ring); one click inside the
  player is the expected first interaction.
- **The progress bar does not depend on `fastseek`.** It has its own `mousedown`/`touchstart` +
  document `mousemove`/`touchmove` path, so touch-drag seeking works even with all channels off
  (measured 25 % → 60 % of a 300 s file = 180.0 s). If the bar ever stops working, look there,
  not here.
- **Use the attribute; do not patch the seek code.** `movi.js` is a fork now (§10), but its seek
  behavior is upstream's; `fastseek` is the supported knob. Re-check this section when the fork is
  rebased.
- Keys are ignored while an `INPUT`/`TEXTAREA`/`SELECT` has focus (guarded upstream): with an
  injected `<input>` focused, `→` left `currentTime` at 180.0.

## 8. Third-party loading

- Load heavy third-party assets **lazily**, only on the page that needs them. The
  directory page must stay byte-identical to upstream.
- **ASS/SSA subtitles use jassub** through movi's `SubtitleRenderer` hook (see §10). The
  bridge extracts the media's embedded fonts over HTTP Range, feeds libass the ASS header and
  packets, and drives `manualRender()`. SRT/VTT stay on the built-in text renderer. If jassub
  or font extraction fails, clear the custom renderer so the text path takes over — never a
  blank page.
- Keep the loader idempotent with a module-level promise, and provide an `onerror`
  path that degrades to a readable message — never a blank page.
- Custom elements must survive `:not(:defined)` (hide them until upgraded).
- Verify empirically what a library actually does; do not infer it from its README.
  Example: movi-player injects an `@import` for a Google Font into its shadow root,
  and derives its wasm URL from `document.currentScript.src`, which means the injected
  `<script>` must be a real `src` script and `fetch()` must not see credentials in that
  URL.

## 9. Verification recipe

There is no test suite. Verification is manual, against a real dufs binary.

```bash
# dufs binary: GitHub release is fine, proxy if needed
curl -fL -o dufs.tgz https://github.com/sigoden/dufs/releases/download/v0.47.0/dufs-v0.47.0-x86_64-unknown-linux-musl.tar.gz
tar xzf dufs.tgz

# fixtures (kept in /tmp, never committed)
ffmpeg -f lavfi -i testsrc2=size=640x360:rate=25 -t 5 -c:v libx265 -pix_fmt yuv420p -tag:v hvc1 hevc.mkv
ffmpeg -f lavfi -i testsrc2=size=640x360:rate=25 -t 5 -c:v mpeg4 mpeg4.avi

./dufs /tmp/dufs-fixtures --assets "$PWD/assets" --bind 127.0.0.1 --port 5000
```

Checklist per change:

- [ ] `curl -sk -A "<browser UA>" https://host:port/ | grep -o 'index\.\(css\|js\)?v=[0-9]*'`
      → both present, with different numbers (they must match `date -r` of the two files).
      If they are missing, `index.html` was edited but dufs was not restarted (see §2.1)
- [ ] directory page: correct actions per file type, no duplicate icons
- [ ] text page: editor still works, no heavy assets requested
- [ ] `?view` on a video: plays, seeks
- [ ] `?view` on a video: `fastseekModes === "keys gestures"`, three `→` presses add ≈10 s
      each, a horizontal touch drag on the picture seeks, and the control bar has no ±10 s
      buttons (`getComputedStyle` → `display: none`)
- [ ] failure path: rename the player JS to force 404 → readable message, download works
- [ ] `?view` over plain HTTP is silent (no hint, no console errors)
- [ ] `?view` with an untrusted certificate (private window → click through) shows the hint and
      its link resolves to `.../trust/index.html`
- [ ] `?view` with the CA installed shows no hint, and
      `navigator.serviceWorker.getRegistrations()` is empty afterwards
- [ ] `git status` touches only the intended files

### Gotchas that cost time

| Gotcha | Detail |
|---|---|
| `--assets` has no directory index | The assets handler resolves *files*; a trailing-slash URL for a directory under `--assets` returns `500 Is a directory (os error 21)`. Link `trust/index.html`, never `trust/`. |
| `curl` gets the noscript page | dufs sniffs the UA and serves a server-rendered listing for `curl`/`wget`. Pass a browser UA when checking the HTML shell. `?view` is unaffected. |
| `--auth` syntax | `user:pass@/path:rw`. `user:pass` alone is rejected with `Invalid auth`. |
| Credentials in the URL break the player | `fetch()` cannot construct a request from a URL containing credentials, and movi derives its wasm URL from `document.currentScript.src`. Use the browser's auth cache. |
| Shared browser sessions | When automating, use a dedicated session name so parallel work does not hijack the page. |

## 10. Upstream bookkeeping

`UPSTREAM.md` records the dufs, movi-player and jassub versions, the exact local diff against
upstream `assets/`, the movi fork commit and patch list, and the sha256 of both movi files.
`assets/movi.js` is built from the fork by `build-movi.sh`; the wasm and glue stay on the
pinned npm release. `assets/jassub/<version>/` is built by `build-jassub.sh`. Any change to
either upstream must update that file in the same commit. The same applies to the files that exist only here:
`scripts/gen-tls.sh` and `assets/trust/` are local additions with no upstream counterpart,
and `UPSTREAM.md` lists them separately.
