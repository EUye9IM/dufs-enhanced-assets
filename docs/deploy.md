# 部署

## 环境要求

- dufs **0.47.0**（当前前端针对该版本的 HTML 占位符和页面协议）。
- 一份静态的 `dist/` 目录：可以从 GitHub Release 下载归档，或本地
  `bun install && bun run build` 构建。
- 打开 `?view` 的客户端需要能访问 `cdn.jsdelivr.net` 或 `unpkg.com`，或者部署了同源
  `videojs/` 镜像；目录列表页不依赖外部资源。Matroska remux 链路和编码/字幕限制见
  [player.md](player.md)。

## 使用 Release 产物

从 GitHub Releases 页面下载 `dufs-enhanced-assets-<version>.zip` 或 `.tar.gz`，解压到任意目录，
例如 `/opt/dufs-assets`。解压后根目录需要包含 `index.html`：

```text
/opt/dufs-assets/
  index.html
  favicon.ico
  assets/
  libav/<libav-version>/
```

启动 dufs 时把该目录传给 `--assets`：

```bash
dufs /srv/files --assets /opt/dufs-assets --port <port>
```

服务器上只需要这个静态目录，不需要 Node、Bun 或源码。

## 从源码构建

```bash
bun install --frozen-lockfile
bun run typecheck
bun run build
```

把生成的 `dist/` 复制到服务器，并让 `--assets` 指向它。

## dufs 如何提供构建产物

- `--assets` 下的所有文件都通过版本前缀 `/__dufs_v<dufs-version>__/` 访问。
- dufs 只在渲染 HTML 时替换 `__ASSETS_PREFIX__`，因此构建出的 `index.html` 中 favicon、
  样式和脚本 URL 都保留该占位符。不要手动改成固定的绝对或相对路径。
- dufs 会把页面数据注入 `<template id="index-data">__INDEX_DATA__</template>`；
  前端读取它来渲染目录页（`DATA.kind === "Index"`）或播放页（`DATA.kind === "View"`）。
- dufs 在启动时**只读取一次 `index.html`**。部署新构建后（`index.html` 和带哈希的资源名
  会变化）需要重启 dufs。`assets/` 下的带哈希文件可以保留，浏览器会从新 HTML 获取新 hash。

## 查看实际资源前缀

```bash
UA="Mozilla/5.0"
curl -s -A "$UA" "http://<host>:<port>/" | grep -o '/__dufs_v[^/]*__/'
```

渲染后的 HTML 中的资源前缀应该是当前 dufs 版本的前缀，而不是写死的路径。

## HTTPS

当前构建通过 Video.js 和 MSE 使用浏览器原生媒体播放，播放本身不要求 HTTPS，也没有证书信任页面。
如果需要传输隐私或把 dufs 暴露在不可信网络之外，请自行启用 HTTPS；这里不使用 WebCodecs。

## CDN 与离线使用

`?view` 页面按顺序尝试 `cdn.jsdelivr.net`、`unpkg.com`，最后回退到同源
`<assets-prefix>videojs/`。在线部署不需要额外配置；离线局域网使用时，把
`@videojs/cdn@10.10.0` 包目录复制到 `dist/videojs/`（入口文件会引用共享 chunk，必须保留完整
目录结构），再重新构建或打包部署即可，无需改代码。CDN 都不可达时前端会依次尝试同源镜像，
同源也没有才显示加载失败。

## Release 流水线

`.github/workflows/release.yml` 在任意 tag 推送和手动 `workflow_dispatch` 时触发：
使用 Bun frozen-lockfile 安装依赖、运行 typecheck、单元测试和构建，把 `dist/` 打成 zip 和
tar.gz，上传为 workflow artifact；tag 推送时创建 GitHub Release 并附上两个归档。

任意 tag 名称都可以，例如 `v0.1.0`、`videojs` 或 `movi`：

```bash
git tag videojs
git push origin videojs
```
