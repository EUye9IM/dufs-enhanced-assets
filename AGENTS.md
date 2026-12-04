<!-- TRELLIS:START -->
# Trellis Instructions

These instructions are for AI assistants working in this project.

This project is managed by Trellis. The working knowledge you need lives under `.trellis/`:

- `.trellis/workflow.md` — development phases, when to create tasks, skill routing
- `.trellis/spec/` — package- and layer-scoped coding guidelines (read before writing code in a given layer)
- `.trellis/workspace/` — per-developer journals and session traces
- `.trellis/tasks/` — active and archived tasks (PRDs, research, jsonl context)

If a Trellis command is available on your platform (e.g. `/trellis:finish-work`, `/trellis:continue`), prefer it over manual steps. Not every platform exposes every command.

If you're using Codex or another agent-capable tool, additional project-scoped helpers may live in:
- `.agents/skills/` — reusable Trellis skills
- `.codex/agents/` — optional custom subagents

Managed by Trellis. Edits outside this block are preserved; edits inside may be overwritten by a future `trellis update`.

<!-- TRELLIS:END -->

## Asset cache busting (must read before editing `assets/`)

dufs serves everything under `--assets` with `Cache-Control: public, max-age=31536000, immutable`
and ignores query strings, so a deployed `index.css` / `index.js` keeps running from cache until
its URL changes. `assets/index.html` is `no-cache`, which is why it carries the version query.

**After editing `assets/index.css` or `assets/index.js`, or rebuilding `assets/movi.js`, run
`./bump-assets.sh` before committing.**
It bakes each file's mtime into `assets/index.html` as `?v=<mtime>` (or into the
`movi-version` meta for `movi.js`). Forgetting it means the change
silently does nothing in every browser that has visited before — no error, no hint, just the old
code.

`assets/movi.js` is built from our fork with `./build-movi.sh`; it is versioned through the
`movi-version` meta that `bump-assets.sh` writes, because it changes between deployments. The wasm
and Emscripten glue still come from the upstream 0.4.1 npm tarball and stay unversioned, as do
`index.html`, `favicon.ico` and `trust/*`.

`assets/jassub/<version>/` is a versioned third-party directory (jassub/libass) loaded lazily for
ASS/SSA tracks. Its path is the cache key: bump `JASSUB_DIR` in `assets/index.js` when rebuilding
it with `./build-jassub.sh`. Never edit the generated bundles by hand; `bridge.js` is ours.

dufs reads `index.html` **once, at startup** (`index.css` / `index.js` / `movi.js` are per-request),
so a bump only takes effect after `systemctl restart dufs` on the deploy target. That includes a
movi rebuild, whose new `movi-version` lives in `index.html`. A served file whose URL did not change
is read per request, but browsers may still serve the cached copy.
