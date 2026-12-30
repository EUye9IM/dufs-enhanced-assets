# `?view` 播放器

`?view` 页面使用从 CDN 加载的 Video.js 10 默认界面，包裹一个原生 `<video>` 元素。

## 播放路径

1. **浏览器原生文件** — 非 Matroska 容器直接把文件 URL 设给 `<video>` / `<audio>`，
   由浏览器自己的解码器播放。
2. **Matroska（`.mkv`、`.mka`）** — 浏览器无法可靠地解封装 Matroska，因此 `?view` 页面运行
   客户端 remux 管线：
   - `libav.js`（`@libav.js/variant-webcodecs`，随构建复制到 `dist/libav/<version>/`）
     通过 HTTP Range 请求和 block reader device 读取文件；
   - libavformat 的 `mp4` muxer 通过 `onwrite` 回调输出 fragmented MP4
     （`empty_moov`、`default_base_moof`、`frag_keyframe`、`separate_moof`）；
   - JS 侧把输出拆成 init segment（`moov`）和 `moof + mdat` 分片，追加到 `SourceBuffer`（MSE）；
   - `<video>` 使用浏览器正常媒体管线解码 fMP4——是否硬件解码由浏览器决定，
     **不依赖 WebCodecs，也不要求 HTTPS**。

  文件可播放性受 MSE 和浏览器支持范围限制。已实测 H.264 视频 + AAC 音频；不支持的音轨会
  带控制台警告丢弃，不支持的视频编码会报错。

## 字幕

字幕流不会封装进 fMP4。前端从 Matroska demuxer 读取文本字幕包，挂到 `<video>` 的原生
`TextTrack` / `VTTCue` 上，因此 Video.js 默认字幕菜单可以显示和切换。ASS/SSA 的 override
标签会被剥离为纯文本；ASS 精确定位、样式、矢量绘制和位图字幕（PGS/VobSub）不会渲染。

## 当前限制

- 不支持缓冲范围外的 seek；原生控件只能跳到已缓冲的数据内。
- 只选择第一条视频轨和第一条音频轨；不支持多音轨切换。
- 只提取文本字幕（SRT/ASS/SSA/WebVTT 包），并降级为纯文本。
- MSE 分片器会忽略 `mfra`/索引 box。
- Video.js 依次从 `cdn.jsdelivr.net`、`unpkg.com` 和同源 `videojs/` 镜像加载，客户端至少能访问其中一个。

## libav.js 文件

`build.ts` 会从 npm 包复制三个文件到部署产物：

```text
dist/libav/6.11.9.0.2/libav-webcodecs.mjs
dist/libav/6.11.9.0.2/libav-6.11.9.0.2-webcodecs.wasm.mjs
dist/libav/6.11.9.0.2/libav-6.11.9.0.2-webcodecs.wasm.wasm
```

这些文件必须从同源加载（worker 不能跨源）。libav.js 内含 LGPL-2.1 的 FFmpeg；分发构建产物时
需要留意上游源码提供义务（源码：https://github.com/Yahweasel/libav.js）。
