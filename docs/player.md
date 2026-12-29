# `?view` player

The `?view` page uses the Video.js 10 default skin (loaded from the CDN) around a
single native `<video>` element.

## Playback paths

1. **Browser-native files** — when the file is not a Matroska container, the
   `<video>`/`<audio>` element gets the file URL directly and the browser plays
   it with its own decoder.
2. **Matroska (`.mkv`, `.mka`)** — the browser cannot demux Matroska reliably, so
   the view page runs a client-side remux pipeline:
   - `libav.js` (`@libav.js/variant-webcodecs`, vendored under `dist/libav/<version>/`)
     reads the file through HTTP Range requests via a block reader device;
   - libavformat's `mp4` muxer writes fragmented MP4 (`empty_moov`,
     `default_base_moof`, `frag_keyframe`, `separate_moof`) through an `onwrite`
     callback;
   - the JS side splits the output into the init segment (`moov`) and
     `moof + mdat` fragments and appends them to a `SourceBuffer` (MSE);
   - the `<video>` element decodes the fMP4 with the browser's normal media
     pipeline — hardware decoding is the browser's decision and does **not**
     require WebCodecs or HTTPS.
   Files are limited by what MSE and the browser support. H.264 video and AAC
   audio are the tested path; unsupported audio tracks are dropped with a
   console warning, and unsupported video codecs report an error.

## Subtitles

Subtitle streams are not copied into the fMP4. Text subtitle packets are read
from the Matroska demuxer and attached to native `TextTrack`/`VTTCue` objects on
the `<video>` element, so Video.js's default captions menu can show and switch
them. ASS/SSA override tags are stripped to plain cue text; precise ASS
positioning, styling, vector drawings and bitmap subtitle formats (PGS/VobSub)
are not rendered.

## Current limitations

- Seeking outside the buffered range is not implemented; the native controls
  can seek within currently buffered data.
- One video and one audio track are selected (first of each); multi-track
  audio switching is not implemented.
- Only text subtitles (SRT/ASS/SSA/WebVTT packets) are extracted, as plain text.
- `mfra`/index boxes are ignored by the MSE segmenter.
- The CDN Video.js runtime requires the client to reach `cdn.jsdelivr.net`.

## libav.js files

`build.ts` copies three files from the npm package into the deploy output:

```text
dist/libav/6.11.9.0.2/libav-webcodecs.mjs
dist/libav/6.11.9.0.2/libav-6.11.9.0.2-webcodecs.wasm.mjs
dist/libav/6.11.9.0.2/libav-6.11.9.0.2-webcodecs.wasm.wasm
```

The files are loaded from the same origin as the page (workers cannot be loaded
cross-origin). libav.js includes FFmpeg under LGPL-2.1; keep the upstream source
availability obligation in mind when distributing builds (source:
https://github.com/Yahweasel/libav.js).
