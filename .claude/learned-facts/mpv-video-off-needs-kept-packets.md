# Turning mpv's Video Off Needs Its Packets Kept

**Date**: 2026-12-17
**Category**: native-modules
**Key files**: `modules/mpv-player/ios/UnseenVideo.swift`, `modules/mpv-player/ios/MPVLayerRenderer.swift`, `tests/native/UnseenVideoTests.swift`

## Detail

While nothing can show the picture (the app in the background without picture in picture, the phone locked), iOS takes the hardware decoder away and fails the display layer. mpv decoding on regardless fell back to software decoding, which a 4K HDR stream cannot keep up with (Auto quality then took the stalls for a slow link and replaced the stream), and a layer flushed while paused stayed black until play. The renderer now turns the video track off then, and only the sound plays. Two ways that do not need an mpv change both failed on an iPhone 16 Pro Max:

- `vid=no` alone: the demuxer drops a deselected track's packets (`demux.c`), and selecting it again issues a refresh seek that clears the audio's forward cache and reads everything from the server again. A 4K stream at 140 Mb/s took 63 seconds to come back.
- `vd-lavc-skipframe=nonkey` (keyframes only, track kept): every change reopens the decoder and seeks. On files with a keyframe every 10 to 20 seconds the sound jumped back 8 to 10 seconds on the way out and the picture 40 seconds ahead on the way back, and a change during an open restarted the open.

What works is `--demuxer-keep-unselected-video`, an MPVKit patch (`0007-demux-keep-unselected-video.patch`): a deselected video track is still demuxed into the cache as back buffer, and selecting it again reads from the cached keyframe at or before the playback position, with no seek and the audio untouched. mpv then lets the video catch up with the audio clock, or draws the frame at a paused position. It acts only on a seekable cache with a back buffer (`demuxer-max-back-bytes` above 0), which `cache=auto` gives streams and not files on the device. So a stream played with the cache off, or a downloaded file unless the cache is set to `yes`, keeps its video on: selecting the track again would be a refresh seek, which in a downloaded MKV with no seek index crawls from byte 0 (`mpv-surface-loss-drops-video-track-and-seeks`). A keyframe pushed out of the cache delays the picture to the next keyframe; the sound still does not move. Turning the track off before a load's first playback restart costs the open another request round trip, so a file opening in the background keeps its track until then.

The app never picks a video track, so the track comes back as `vid=auto`: setting a track id instead would mark it as the user's choice for every later file. `vid=no` is kept across files, so the next episode played in the background opens with no video, unless that load keeps no packets (cache off, or a local file without `cache=yes`), which selects `vid=auto` before it opens. An mpv without the option refuses it at start, and the track then stays on.
