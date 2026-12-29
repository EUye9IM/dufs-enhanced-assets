# dufs-enhanced-assets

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

## 功能清单

对应 [issue #1](https://github.com/EUye9IM/dufs-enhanced-assets/issues/1)，状态按当前 `main`（`v0.2.0`）整理：

### 原版功能收编

| 功能 | 状态 | 说明 |
|---|---|---|
| 目录浏览 / 导航 | 已完成（只读） | 面包屑、文件夹进入、文件列表、大小/修改时间 |
| 文件 / 文件夹上传、下载 | 部分 | 文件名链接可直接打开/下载；上传、文件夹 zip 下载未实现 |
| 创建 / 移动 / 删除文件、文件夹 | 未实现 | 当前为只读前端 |
| 文本编辑 | 未实现 | |
| 文件预览（浏览器原生支持） | 部分 | 文件链接交给浏览器；`?view` 目前只处理音视频，图片/PDF/文本预览未实现 |
| 搜索 | 未实现 | 服务端 `?q=` 仍可用，但无搜索 UI |
| 鉴权 | 未实现 | 依赖浏览器自身的 Basic/Digest 凭据；无登录/登出 UI |

### 增强功能

| 功能 | 状态 | 说明 |
|---|---|---|
| README 展示 | 未实现 | |
| 文本编辑器 | 未实现 | |
| 文本编辑器高亮 | 未实现 | |
| 媒体播放器：MKV 格式支持 | 部分完成 | `.mkv`/`.mka` 走 libav.js 解封装 + fragmented MP4 + MSE；已实测 H.264/AAC，其他 codec 取决于浏览器 MSE |
| 媒体播放器：内嵌/外挂字幕 | 部分完成 | 内嵌文本字幕（SRT/ASS/SSA/WebVTT）提取为原生 `TextTrack`；外挂字幕未实现，ASS 目前只保留纯文本 |
| 媒体播放器：字幕样式 | 未实现 | ASS 定位/字体/颜色/矢量绘制、位图字幕（PGS/VobSub）未实现 |
| 媒体播放器：播放列表 | 未实现 | |
| 媒体播放器：播放文件夹 | 未实现 | |

## 里程碑

详细范围与验收见 [docs/roadmap.md](docs/roadmap.md)。

| 里程碑 | 目标 | 主要交付 |
|---|---|---|
| **M0**（已完成，`v0.2.0`） | 只读基线 | 只读文件列表、Video.js `?view`、MKV H.264/AAC remux、内嵌文本字幕提取 |
| **M1（优先）** | MKV 与字幕 | MKV 播放稳定性/格式矩阵、seek、缓冲管理；内嵌多轨字幕、外挂同名字幕、ASS 样式方案 |
| **M2（次优先）** | 文件夹播放列表 | 递归扫描文件夹、Play all / Play folder、上一项/下一项/随机/自动下一项、音视频混合；复用 M1 播放器内核 |
| **M3** | 统一体验 | `?view` 作为单元素播放列表，与文件夹列表共用同一播放器组件、状态和入口 |
| **M4** | 原版功能收编 | 上传/下载/创建/移动/删除、鉴权、搜索 UI、文件预览、README 展示、文本编辑器与高亮 |

设计原则：M1 的播放器内核从一开始就以“播放列表”接口实现，单文件只是只有一项的列表；M2 只增加目录扫描和列表 UI，M3 收拢入口和状态，避免两套播放逻辑。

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

## Testing

CI 只运行 `bun run typecheck`、`bun test` 和 `bun run build`。dufs 契约检查和浏览器播放验证不在 CI 中，开发/升级时按 [docs/testing.md](docs/testing.md) 手动执行。

当前文档适配 dufs **0.47.0**；升级 dufs 时同步更新文档中的兼容版本并重新跑契约检查。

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
