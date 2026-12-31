# MPV "gpu" Shows the Decoder Buffer's Padding

**Date**: 2026-12-29
**Category**: native-modules
**Key files**: `modules/mpv-player/android/src/main/java/expo/modules/mpvplayer/MpvGpuPadding.kt`, `MPVLayerRenderer.kt`

## Detail

A MediaCodec decoder can return a buffer larger than the picture. On the Google TV Streamer it is 1920x1088 for a 1920x818 film, and for a 1280x720 video too. The part outside the picture is green.

Since mpv 0.42 (commit 702abfd58, shipped in libmpv 1.1.0), `vo=gpu` works with the size of the buffer instead of the size of the picture. Its full render path still crops to the picture. Its simplified one, "dumb mode", does not: it squeezes the whole buffer into the frame. A 1920x818 film gets a green band at the bottom, a 720p video in a 1080p buffer only covers 44 % of the frame.

mpv picks dumb mode by itself when no option needs more than bilinear scaling, which is what `profile=fast` leaves on TV. So a scaler, deband or shader option added or removed there can hide the defect or bring it back.

- Android TV sets `gpu-dumb-mode=no` for `gpu` before each file, and gives the choice back to mpv (`auto`) once a file larger than 1080p at more than 30 fps is open. On the Google TV Streamer the full path dropped 33 % of the frames of a 4K h264 film at 60 fps, against 9 to 10 % in dumb mode, and none at 24 fps. That 4K h264 file had no padding; a fast 4K file that has some would still show it.
- The app cannot test for the padding itself: mpv only writes the size of the buffer in its verbose log ("Texture dimensions changed to").
- mpv applies the option to a running output, and still forces dumb mode on a GPU without the FBO formats it needs, whatever the option says.
- `gpu-next`, the default, has its own cropping and is not affected.
- Phones use `mediacodec-copy`, which copies the picture at its own size.
- mpv's own logs would name the mode, but they are off in the app on purpose: they carry the token.

The upstream report is https://github.com/mpv-player/mpv/issues/19008. Remove the option once libmpv ships a fix.
