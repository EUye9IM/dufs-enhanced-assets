# dufs-enhanced-assets

一个面向 [dufs](https://github.com/sigoden/dufs) 的只读前端资源包，使用 TypeScript + Bun
构建，播放器使用 CDN 加载的 Video.js 10 默认界面。

它替换 dufs 内置前端，目前提供：

- 只读文件列表：文件夹、文件、大小、修改时间
- 媒体文件行的 **▶ Play** 按钮，打开 `<file>?view`
- `?view` 播放页：Video.js 默认视频/音频界面
  - `.mkv` / `.mka` 通过 libav.js 在浏览器内解封装并重新封装为 fragmented MP4，再交给 MSE 播放
  - 字幕文本单独提取为原生 `VTTCue` / `TextTrack`
- 通过 GitHub Actions 在任意 tag 上构建并发布 Release 归档

当前分支不沿用 movi-player、jassub、TLS 信任页面，也不包含上传/删除/移动/编辑等写操作。
浏览器原生支持的媒体直接播放；`.mkv` / `.mka` 走
[libav.js → fragmented MP4 → MSE](docs/player.md) 链路。编码支持仍受浏览器媒体管线和 MSE
能力限制（已实测 H.264 + AAC）。字幕只保留文本轨，ASS 排版和位图字幕不渲染。播放不要求 HTTPS。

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
| 播放历史 / 播放进度 | 构想阶段 | 记录播放历史和续播位置，具体方案后续设计 |
| 设置页面 | 未实现 | 主题、语言、播放器默认项；用户偏好保存在 `localStorage` |
| 多语言 | 未实现 | 轻量 i18n 字典；中文/英文起步，Video.js 界面语言同步 |
| 深色模式 | 部分完成 | 当前仅跟随系统 `prefers-color-scheme`；手动切换/持久化未实现 |

## 里程碑

详细范围与验收见 [docs/roadmap.md](docs/roadmap.md)。

| 里程碑 | 目标 | 主要交付 |
|---|---|---|
| **M0**（已完成，`v0.2.0`） | 只读基线 | 只读文件列表、Video.js `?view`、MKV H.264/AAC remux、内嵌文本字幕提取 |
| **M1（优先）** | MKV 与字幕 | MKV 播放稳定性/格式矩阵、seek、缓冲管理；内嵌多轨字幕、外挂同名字幕、ASS 样式方案；播放历史与进度（构想） |
| **M2（次优先）** | 文件夹播放列表 | 递归扫描文件夹、Play all / Play folder、上一项/下一项/随机/自动下一项、音视频混合；复用 M1 播放器内核 |
| **M3** | 统一体验、设置与多语言 | `?view` 作为单元素播放列表；设置页（主题/语言/播放器默认项）、i18n、手动深色模式 |
| **M4** | 原版功能收编 | 上传/下载/创建/移动/删除、鉴权、搜索 UI、文件预览、README 展示、文本编辑器与高亮 |

设计原则：M1 的播放器内核从一开始就以“播放列表”接口实现，单文件只是只有一项的列表；M2 只增加目录扫描和列表 UI，M3 收拢入口和状态，避免两套播放逻辑。

## 构建

```bash
bun install
bun run typecheck
bun run build
```

`bun run build` 使用 Bun 打包 `src/main.ts` 和 `src/style.css`，输出可直接部署的 `dist/`：

```text
dist/
  index.html
  favicon.ico
  assets/main-<hash>.js
  assets/style-<hash>.css
  libav/<libav-version>/
```

Bun 的国内镜像配置在 `~/.bunfig.toml`（`https://registry.npmmirror.com`）；`bun.lock`
记录了实际解析到的镜像地址。

## 测试

CI 只运行 `bun run typecheck`、`bun test` 和 `bun run build`。dufs 契约检查和浏览器播放验证不在
CI 中，开发/升级时按 [docs/testing.md](docs/testing.md) 手动执行。

当前文档适配 dufs **0.47.0**；升级 dufs 时同步更新文档中的兼容版本并重新跑契约检查。

## 部署

完整部署说明见 [docs/deploy.md](docs/deploy.md)。简要命令：

```bash
dufs /srv/files --assets /path/to/dist --port <port>
```

构建出的 `index.html` 会保留 dufs 的 `__ASSETS_PREFIX__` 和 `__INDEX_DATA__` 占位符；
dufs 在渲染页面时替换它们，不要手动改成固定路径。dufs 启动时只读取一次 `index.html`，
所以部署新构建后需要重启 dufs。

## Video.js CDN 与回退

`?view` 页面通过动态模块脚本加载 Video.js，按顺序尝试：

1. `https://cdn.jsdelivr.net/npm/@videojs/cdn@10.10.0/`
2. `https://unpkg.com/@videojs/cdn@10.10.0/`
3. 同源镜像 `<assets-prefix>videojs/`（存在该目录时生效）

每个来源失败或 15 秒内未加载完成就换下一个；成功加载的来源会在当前页面后续播放中优先使用。
版本固定在 `src/main.ts` 的 `VIDEOJS_VERSION`。文件列表页本身不依赖外部资源。

离线部署时把 `@videojs/cdn@10.10.0` 包目录复制到 `dist/videojs/` 即可（入口文件会引用同目录的
共享 chunk，必须保留完整目录结构），无需改代码。

## 发布

`.github/workflows/release.yml` 在任意 tag 推送和手动触发时运行：

1. 使用 `bun install --frozen-lockfile` 安装依赖，
2. 运行 typecheck、单元测试和构建，
3. 把 `dist/` 打包为 `.zip` 和 `.tar.gz`，
4. 上传为 workflow artifact，
5. tag 构建时创建 GitHub Release 并附上两个归档。

任意 tag 名称都可以，例如 `v0.1.0`、`videojs` 或 `movi`：

```bash
git tag videojs
git push origin videojs
```
