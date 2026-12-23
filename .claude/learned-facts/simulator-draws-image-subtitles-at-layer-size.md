# The Simulator Draws Image Subtitles At Layer Size

**Date**: 2026-12-13
**Category**: native-modules
**Key files**: `modules/mpv-player/ios/MPVLayerRenderer.swift` (`compositesSubtitles`), MPVKit's `patch/libmpv/0004-avfoundation-video-output.patch`

## Detail

`compositesSubtitles` is false on tvOS and in the iOS Simulator, true on iPhone and iPad devices, and it picks how MPVKit's avfoundation output draws subtitles:

- **Composite (devices)**: the OSD mpv draws into is the video frame (`vo->params` width and height), so a PGS bitmap maps 1:1 onto the picture and scales with it in either orientation.
- **Overlay (Simulator, tvOS)**: the OSD is the display layer's pixel size, with no video margins in `mp_osd_res`. mpv scales bitmap subtitles as if the video filled the whole layer, while the picture is drawn aspect-fit inside it.

So in the Simulator a 1920x1080 PGS on a portrait phone is drawn larger than the video, below it and cut off at the sides (seen with embedded PGS and with an external `.sup`), and with a full-frame 16:9 video rotated to landscape the cue was not visible at all (an external `.sup`, online). Text subtitles are laid out by `SubtitleLayout` in both modes and look right. On tvOS the layer is close to the 16:9 PGS canvas, so the error is small there.

Do not judge PGS size or position from the Simulator: check presence, text and timing there, and geometry on a device.
