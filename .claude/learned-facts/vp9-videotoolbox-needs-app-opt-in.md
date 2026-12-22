# VP9 in VideoToolbox Needs the App to Ask

**Date**: 2026-12-22
**Category**: native-modules
**Key files**: `modules/mpv-player/ios/SupplementalDecoders.swift`, `modules/mpv-player/ios/VideoDecoders.swift`, `modules/mpv-player/ios/MPVLayerRenderer.swift` (`start()`)

## Detail

Apple ships a hardware VP9 decoder that stays hidden until the app calls
`VTRegisterSupplementalVideoDecoderIfAvailable(kCMVideoCodecType_VP9)`, once per
process. The call exists on macOS 11, and on iOS and tvOS from 26.2.

FFmpeg makes that call on macOS only (`!TARGET_OS_IPHONE` in
`libavcodec/videotoolbox.c`, still so in n9.1), and it requires the hardware
decoder for VP9. So on iOS and tvOS mpv silently decodes VP9 in software, although
MPVKit has the VP9 hwaccel compiled in: nothing has to change there.

Before the call, `VTIsHardwareDecodeSupported(kCMVideoCodecType_VP9)` says false
and opening a session fails with `-12906`. After it, on a chip that has the
decoder, both succeed. The call must come before mpv opens a decoder and before
the device profile asks what is supported.

VP9 has no level the system can be asked about: a session opens the same for
levels 6.0, 6.1 and 6.2. The profile therefore claims 8K at 30 fps and no more.

## Symptom pattern

A VP9 file shows `hwdec-current` at `no` on an iPhone or Apple TV while the same
file plays in hardware on a Mac.
