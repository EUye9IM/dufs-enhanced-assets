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

  文件可播放性受 MSE 和浏览器支持范围限制。已实测 H.264 视频 + AAC/Opus/FLAC 音频；不支持
  的音频编码会在 Audio 菜单中置灰，不支持的视频编码会报错。播放器控制栏提供独立的倍速按钮
  （0.5×–3×），设置齿轮菜单只包含 Subtitles 和 Audio 两个二级菜单，始终可以打开；只有一个
  字幕轨或音轨时对应选项置灰不可选。

## 缓冲与 seek

Matroska 播放路径有两层内存缓冲，均不落盘：

- **源文件字节缓存**（`src/byteCache.ts`）：位于 `onblockread` 与 HTTP Range 请求之间，按字节区间
  缓存已读取内容，默认上限 16 MiB，按最近使用顺序逐出，相邻区间会合并。libav 在 seek 或重复读取
  同一段数据时复用缓存，不重复请求网络。
- **播放缓冲**（`src/playbackBuffer.ts`）：以 MSE `SourceBuffer.buffered()` 为准，跟踪播放位置和
  已写入分片的字节数。缓冲末尾超过播放位置 30 秒时暂停生产者（高水位）；播放位置身后保留 30 秒
  数据，超出保留窗口 5 秒后调用 `SourceBuffer.remove()` 回收；写入分片的估算字节数超过 64 MiB 时
  把回收窗口收紧到播放位置，阻止继续生产。

seek 时前端接管 `<video>` / `<audio>` 的 `currentTime` 赋值：

- 目标在已缓冲范围内：直接设置元素时间，不中断生产者。
- 目标在已缓冲范围外：清空 MSE 缓冲并释放当前 muxer，从目标时间重新 seek demuxer、重建 mp4
  muxer（产生新的 init segment）并继续生产；等目标位置被新分片覆盖后再设置元素时间。
- 重启 muxer 后 libavformat 会把新分片的时间戳归零；前端在追加新分片前设置
  `SourceBuffer.timestampOffset` 为 seek 后首个关键帧的源时间，使新分片落回源时间轴，与字幕
  时间保持一致。
- 播放到 EOF 后生产者不退出，继续等待后续 seek；再次 seek 到未缓冲区域会重新打开 muxer 并
  append，MediaSource 从 `ended` 回到 `open`。
- 分片时间范围从 `moof` 的 `tfdt`、`tfhd`/`trun` 采样时长和 `moov` 中的 track timescale 解析；
  解析失败时退回用当前批次输入包的 PTS 估算，仅影响字节回收估算，不影响可 seek 范围（以 MSE
  `buffered` 为准）。

## 音轨选择

Matroska 播放路径会列出所有音频流，并通过设置齿轮菜单的 Audio 二级菜单提供选择：

- 每条音轨按 `title` / `language` 生成名称，并附带编码名；第一个可播放音轨默认选中。
- Audio 菜单始终可以打开；只有一条音轨时该音轨选项置灰不可选，不隐藏菜单入口。
- `.mka` 纯音频播放器使用自定义设置齿轮菜单显示 Audio 列表，倍速按钮仍独立显示。
- codec string 支持 AAC（`mp4a.40.*`）、Opus、FLAC、MP3（`mp4a.40.34`）和 ALAC；最终是否可播
  由 `MediaSource.isTypeSupported()` 决定。libav MP4 muxer 当前可写入这些编码；AC3/EAC3 因
  `empty_moov` 写入失败暂未映射。
- 编码没有 MSE codec string、或 `MediaSource.isTypeSupported()` 返回 false 的音轨保留在菜单中，
  但标记为 `unsupported`、置灰并禁止点击。
- 切换不同 codec string 的音轨时调用 `SourceBuffer.changeType(newMimeType)`（在清空缓冲并
  drain 之后）；浏览器不支持 `changeType` 时，codec 与当前 `SourceBuffer` 不同的音轨会置灰。
- 切换音轨采用与未缓冲 seek 相同的方式：清空 MSE 缓冲，释放旧 muxer，按新音轨重建选中的
  stream 列表并重新打开 muxer，seek 到当前播放位置后继续生产；播放位置、播放/暂停状态不变，
  但会短暂停顿并丢失已缓冲数据。
- 字幕轨不受影响，重新解封装时的 cue 由去重表跳过。

## 字幕

字幕流不会封装进 fMP4。前端为每条字幕流创建一个原生 `TextTrack`（`kind = "subtitles"`），
通过设置齿轮菜单的 Subtitles 二级菜单选择；文本字幕包解码后以 `VTTCue` 挂到对应轨道上。
Subtitles 菜单始终可以打开，包含 `Off` 和所有字幕轨；只有一条字幕轨时该轨置灰不可选。
不支持的位图字幕轨以 `(CODEC, unsupported)` 占位项显示并置灰，不渲染。ASS/SSA 的 override
标签会被剥离为纯文本；ASS 精确定位、样式和矢量绘制不会渲染。

初始字幕轨按浏览器 `navigator.languages` 顺序匹配轨道 `language`：先精确匹配语言标签，再按
主语言匹配（兼容 Matroska 的 `eng` / `chi` / `jpn` 等 ISO 639-2 代码与浏览器的 `en` / `zh` /
`ja` 代码）；同一语言多条时优先 `default` 标记，其次按轨道顺序。没有匹配且没有 `default`
标记时默认选择 `Off`。用户手动切换后，seek 或切换音轨不会重新套用默认语言。

字幕 cue 在解封装过程中按时间顺序添加并全程保留在内存中（文本量小）；seek 重新解封装时会用
`stream index + start + end + text` 去重，避免重复添加同一 cue。

## 日志

前端没有服务端日志，排查依赖浏览器控制台和内存日志缓冲（`src/logger.ts`）。

- 控制台输出格式为 `[dufs HH:MM:SS.mmm +相对启动秒数] LEVEL [tag] 消息 数据`；浏览器和 Bun
  单测环境默认级别均为 `warn`，排查时用 URL 参数 `log=debug|info|warn|error|off` 覆盖（例如
  `?view&log=debug`）。级别过滤在日志产生时生效，`dufsLog.setLevel()` 只影响之后的日志，需要
  早期日志时应在加载页面时带 `log` 参数。
- 日志覆盖页面初始化、Video.js 各 CDN 源尝试、`HEAD`/Range 请求、字节缓存命中与逐出、demuxer
  流信息与编解码器选择、MSE `mimeType`/`SourceBuffer` 操作、fMP4 分片、缓冲决策与回收、seek
  各阶段、字幕轨创建/默认语言选择/cue 去重、音轨探测与切换、播放器 UI 菜单装饰（`ui`）、
  媒体元素事件，以及全局 `error` / `unhandledrejection`。
- 最近 5000 条日志保存在内存中，通过 `window.dufsLog` 访问：
  - `dufsLog.dump()` 返回完整文本
  - `await dufsLog.copy()` 复制到剪贴板
  - `dufsLog.entries()` 返回结构化条目
  - `dufsLog.clear()` 清空
  - `dufsLog.setLevel("debug")` / `dufsLog.getLevel()` 运行时调整级别
- 日志可能包含页面 URL、文件名、Range 区间和字幕 cue 文本片段（最多 80 字符）。
- Bun 单测环境默认 `warn`，避免测试输出被调试日志淹没；需要观察时在测试里显式传入级别或调用
  `log.setLevel("debug")`。

## 当前限制

- 缓冲范围外的 seek 会丢弃已缓冲数据并从目标前的关键帧重新解封装，回看旧位置需要重新读取。
- 视频轨只选择第一条，不支持多视频轨切换。
- 音频编码白名单为 AAC/Opus/FLAC/MP3/ALAC，实际能否播放由浏览器裁决；AC3/EAC3 尚未映射。
- 只提取文本字幕（SRT/ASS/SSA/WebVTT 包），并降级为纯文本；位图字幕只显示置灰占位项。
- libav.js 的 stream 信息不暴露容器 `default` disposition，字幕默认回退到 `Off`；语言匹配
  仍按浏览器语言列表进行。
- 字幕和音轨都只有一条时选项置灰不可选；`.mka` 的设置菜单只包含 Audio，不显示 Subtitles。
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
