# 测试与自验证

## CI 做什么

CI 只跑单元测试、类型检查和构建：

```text
ci.yml（push / pull_request）
  bun install --frozen-lockfile
  bun run typecheck
  bun test
  bun run build
```

`release.yml` 在 tag 构建前同样执行 `bun run typecheck` 和 `bun test`。

dufs 契约测试和浏览器播放验证**不在 CI 中运行**，在开发阶段和升级依赖时手动执行，方法如下。

## 单元测试

```bash
bun test
```

当前覆盖：

- `tests/utils.test.ts`：路径/扩展名/媒体判断/大小/时间/base64 工具函数
- `tests/logger.test.ts`：日志级别过滤、时间戳与结构化数据格式、环形缓冲裁剪、`setLevel`
- `tests/audioTracks.test.ts`：音轨列表初始化、切换通知、不支持音轨不可启用、重复选择无操作
- `tests/subtitleTracks.test.ts`：字幕语言标签归一化、ISO 639-2 别名、浏览器语言顺序匹配、
  default 回退/Off、忽略不支持轨道、Video.js track id 生成
- `tests/byteCache.test.ts`：字节区间缓存命中/合并/逐出/超限直读/EOF 短读/并发串行化
- `tests/playbackBuffer.test.ts`：高水位与字节上限、缓冲回收与保留窗口、`forgetRange` 字节折算
- `tests/packetTiming.test.ts`：libav.js 32 位拆分时间戳读写、缺失 DTS/PTS/duration 的补齐与单调性
- `tests/remuxPlayer.test.ts`：
  - `Fmp4Segmenter` 的 init segment 与 `moof+mdat` 分片、跨 chunk 缓冲、非法 box
  - 从 `moof` 的 `tfdt`/`tfhd`/`trun` 解析分片时间范围，以及无法解析时返回空时间
  - H.264 `avcC` 与 AAC AudioSpecificConfig 到 MSE codec string 的转换
  - SRT/ASS/SSA 字幕文本提取和 ASS 标签剥离

新增纯逻辑时优先补对应单元测试；涉及 DOM、MSE、libav.js worker 或真实 dufs 的部分放到下面的手动验证。

## 适用的 dufs 版本

当前适配 **dufs 0.47.0**。这是文档中的兼容性说明，不写进 `package.json`，避免看起来像被构建系统硬性限制。

未来升级 dufs 时需要同步检查以下契约，并更新文档里的适配版本：

- `index.html` 中的 `__ASSETS_PREFIX__` / `__INDEX_DATA__` 占位符是否仍然存在、替换规则是否变化
- `DATA` JSON 的字段（`kind`、`paths`、`href`、`uri_prefix` 等）是否兼容
- `?view` 是否仍渲染 `View` 页面并注入 `index-data`
- 静态资源是否仍带版本前缀 `/__dufs_v<version>__/`
- 静态文件 MIME：`.js` 为 `text/javascript`，`.wasm` 为 `application/wasm`
- 媒体文件是否仍支持 `HEAD`（`Content-Length`）和 `Range`（`206 Partial Content`）

## 手动契约检查（不跑在 CI）

准备：

```bash
bun install --frozen-lockfile
bun run build
# 准备一个测试目录和 dufs 0.47.0 二进制，DUFS_BIN 指向它
"$DUFS_BIN" <fixtures-dir> --assets ./dist --bind 127.0.0.1 --port <port>
```

注意：用 `curl` 检查目录页时必须带浏览器 UA，否则 dufs 返回 noscript 页。

检查项：

```bash
UA="Mozilla/5.0"

# 1. 渲染后的 HTML 使用版本前缀，且保留/替换了占位符
curl -s -A "$UA" "http://localhost:<port>/" | grep -o '/__dufs_v[^/]*__/'

# 2. 入口 JS/CSS 和 libav 文件可访问
curl -sI -A "$UA" "http://localhost:<port>/__dufs_v<dufs-version>__/assets/<main-hash>.js"
curl -sI -A "$UA" "http://localhost:<port>/__dufs_v<dufs-version>__/libav/6.11.9.0.2/libav-webcodecs.mjs"

# 3. 目录页和 ?view 页的 DATA kind
#    目录页 DATA.kind === "Index"，文件 ?view 页 DATA.kind === "View"
curl -s -A "$UA" "http://localhost:<port>/?q=<term>" | grep -o '<template id="index-data">[^<]*'

# 4. 媒体文件支持 HEAD 和 Range
curl -sI "http://localhost:<port>/<file>.mkv" | grep -i -E 'content-length|accept-ranges'
curl -s -D - -o /dev/null -H 'Range: bytes=0-1023' "http://localhost:<port>/<file>.mkv" | head -n 5
```

预期：`__ASSETS_PREFIX__` 已被替换为 `/__dufs_v<dufs-version>__/`；JS 返回 `text/javascript`，libav `.wasm` 返回 `application/wasm`；Range 返回 `206`；`?view` 的 DATA 为 `View`。

## 开发阶段浏览器自验证

### 生成 MKV 夹具

需要本机有 `ffmpeg`。生成 2 秒左右的 H.264/AAC + SRT MKV：

```bash
cat > /tmp/test.srt <<'SRT'
1
00:00:00,200 --> 00:00:01,200
Hello from SRT
SRT

ffmpeg -y -f lavfi -i testsrc2=size=320x180:rate=25 \
  -f lavfi -i sine=frequency=440:sample_rate=44100 \
  -i /tmp/test.srt -t 2 \
  -map 0:v -map 1:a -map 2:s \
  -c:v libx264 -preset ultrafast -pix_fmt yuv420p \
  -c:a aac -b:a 64k -c:s srt \
  -metadata:s:s:0 language=eng /tmp/test.mkv
```

同理可以生成带 ASS 字幕轨的 MKV（把 `.srt` 换成 `.ass`，`-c:s ass`）。

生成带 AAC/Opus/FLAC/AC3 音轨的多编码 MKV（用于验证音轨菜单、置灰和跨编码切换）：

```bash
ffmpeg -y -f lavfi -i testsrc=duration=20:size=320x180:rate=15 \
  -f lavfi -i sine=frequency=440:duration=20 \
  -f lavfi -i sine=frequency=660:duration=20 \
  -f lavfi -i sine=frequency=880:duration=20 \
  -f lavfi -i sine=frequency=220:duration=20 \
  -map 0:v -map 1:a -map 2:a -map 3:a -map 4:a \
  -c:v libx264 -preset ultrafast -pix_fmt yuv420p \
  -c:a:0 aac -c:a:1 libopus -c:a:2 flac -c:a:3 ac3 \
  -metadata:s:a:0 language=eng -metadata:s:a:0 title="English AAC" \
  -metadata:s:a:1 language=jpn -metadata:s:a:1 title="Japanese Opus" \
  -metadata:s:a:2 language=fra -metadata:s:a:2 title="French FLAC" \
  -metadata:s:a:3 language=deu -metadata:s:a:3 title="German AC3" \
  /tmp/multi-codec.mkv
```

生成带中文/英文/日文字幕和两条音轨的多字幕 MKV（用于验证字幕菜单与默认语言选择）：

```bash
printf '1\n00:00:00,500 --> 00:00:05,000\n你好，中文字幕\n' > /tmp/zh.srt
printf '1\n00:00:00,500 --> 00:00:05,000\nHello, English subtitle\n' > /tmp/en.srt
printf '1\n00:00:00,500 --> 00:00:05,000\nこんにちは、日本語字幕\n' > /tmp/ja.srt
ffmpeg -y -f lavfi -i testsrc=duration=15:size=320x180:rate=15 \
  -f lavfi -i sine=frequency=440:duration=15 \
  -f lavfi -i sine=frequency=660:duration=15 \
  -i /tmp/zh.srt -i /tmp/en.srt -i /tmp/ja.srt \
  -map 0:v -map 1:a -map 2:a -map 3:s -map 4:s -map 5:s \
  -c:v libx264 -preset ultrafast -pix_fmt yuv420p \
  -c:a:0 aac -c:a:1 libopus \
  -c:s:0 srt -c:s:1 srt -c:s:2 srt \
  -metadata:s:a:0 language=eng -metadata:s:a:0 title="English AAC" \
  -metadata:s:a:1 language=jpn -metadata:s:a:1 title="Japanese Opus" \
  -metadata:s:s:0 language=chi -metadata:s:s:0 title="中文 (简体)" \
  -metadata:s:s:1 language=eng -metadata:s:s:1 title="English" \
  -metadata:s:s:2 language=jpn -metadata:s:s:2 title="日本語" \
  /tmp/multi-sub.mkv
```

### 检查步骤

1. 把夹具放进 dufs 根目录，启动 dufs 并指向 `dist`。
2. 用 Chrome（确认支持 `MediaSource.isTypeSupported('video/mp4; codecs="avc1.42c00c,mp4a.40.2"')`）打开目录页：
   - 文件列表、目录导航、面包屑正常
   - 媒体行显示 `▶ Play`，链接指向 `?view`
   - 只读，没有上传/删除/编辑控件
3. 打开一个原生音频/视频的 `?view`：
   - Video.js 默认 UI 出现，能播放
4. 打开 `test.mkv?view`：
   - 等待 `<video>` `readyState >= 2`
   - `duration` 接近 2 秒，`buffered` 非空
   - 点击 Video.js 播放按钮后 `currentTime` 增加
   - `video.textTracks` 中出现 `eng` 字幕轨，cue 文本为 `Hello from SRT`
   - Video.js 字幕按钮可见
5. 打开带 ASS 的 MKV：字幕文本正确提取（标签被剥离），确认这是纯文本降级。
6. 放一个不支持编码的 MKV（例如 MPEG-4 Part 2）：页面显示错误信息、保留下载链接，不崩溃。
7. 打开浏览器 Network 面板：确认 MKV 使用多个 Range 请求，而不是一次下载整文件。
8. 用较长的 MKV（大于 1 分钟）验证缓冲：
   - 播放一段时间后暂停，确认不会持续产生新的 Range 请求（高水位背压）；
   - 继续播放越过 1 分钟后，Network 中出现重新读取前面区间的请求（缓冲回收后回看 seek）；
   - 拖动进度条到未缓冲位置，页面能继续播放，且已缓冲范围外 seek 会重新出现从目标附近开始的
     Range 请求。
9. 可选：在 Safari / Firefox 上重复第 4 步，记录差异。
10. 打开浏览器控制台，默认只输出 `warn`/`error`；给页面 URL 加上 `log=debug`（如
    `?view&log=debug`）后确认日志带 `[dufs 时间 +相对时间] LEVEL [tag]` 前缀，且覆盖 Range
    请求、MSE append、缓冲回收和 seek 阶段；在控制台执行 `dufsLog.dump()` 或
    `await dufsLog.copy()` 可导出最近 5000 条日志；加 `log=info` 可降低输出量。
11. 打开多编码 MKV（`multi-codec.mkv?view`）：
    - 控制栏有独立倍速按钮，菜单包含 `0.5× / 0.75× / 1× / 1.25× / 1.5× / 2× / 3×`，选择
      `3×` 后 `playbackRate === 3`；
    - 控制栏没有单独的 CC 按钮；齿轮菜单只显示 Subtitles 和 Audio（Speed 不在齿轮内）；
    - 齿轮 → Audio 中显示四条音轨，AAC/Opus/FLAC 可选（需浏览器支持对应 codec string），
      AC3 置灰且点击无效；
    - 播放中依次切换到 Opus、FLAC、AAC，日志出现 `audio track switch requested` /
      `change SourceBuffer type`，`currentTime` 继续推进、未暂停、无 `video.error`，选中状态同步；
    - 齿轮 → Subtitles 可以打开，显示 Off。
12. 打开多字幕 MKV（`multi-sub.mkv?view`）：
    - 齿轮 → Subtitles 显示 Off、中文 (简体)、English、日本語，均可选择；
    - 浏览器语言为 `zh-CN` 时默认选中中文 (简体)，播放到 0.5s 后 `TextTrack` 出现对应 cue；
    - 切换到 English / 日本語后对应轨道 mode 变为 `showing`，cue 文本正确；
    - 切换音轨后字幕选中状态和 cue 仍保留。
13. 打开单字幕/单音轨 MKV（`long.mkv?view`）：
    - 齿轮 → Audio 和 Subtitles 都可以打开；
    - 唯一音轨、唯一字幕轨置灰不可选，点击无效；字幕默认按语言不匹配时选择 Off。
14. 打开 `.mka`（`multi-audio.mka?view`）：
    - 控制栏有独立倍速按钮，菜单含 `3×`；
    - 齿轮菜单可打开，Audio 列表显示三条音轨，AC3 置灰，切换 AAC 音轨生效。

E2E 会依次尝试 `cdn.jsdelivr.net`、`unpkg.com` 和同源 `videojs/` 加载 Video.js；离线环境按 `docs/deploy.md` 放置同源镜像。
