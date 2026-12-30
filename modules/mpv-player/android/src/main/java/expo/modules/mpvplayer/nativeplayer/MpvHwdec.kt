package expo.modules.mpvplayer.nativeplayer

/**
 * The `hwdec` mpv decodes a file with. `requested` is the config's `hwdec`, which JS
 * works out from the "Video decoding" setting for phones only.
 *
 *  - Emulator: software. Its MediaCodec can't bind an output surface (surface
 *    0x0); HEVC then fails cleanly and mpv falls back to software, but H.264
 *    "opens" deceptively and wedges the core with no fallback (black video, then
 *    any command deadlocks the UI thread and ends in an ANR).
 *  - TV: direct `mediacodec`, the fastest on low-power devices.
 *  - Phone: `mediacodec-copy`, the most compatible, unless direct is asked. mpv
 *    tries a list in order, so a phone that refuses direct plays through the copy.
 */
fun resolveMpvHwdec(requested: String?, isTv: Boolean, isEmulator: Boolean): String = when {
    isEmulator -> "no"
    isTv -> "mediacodec"
    requested == "direct" -> "mediacodec,mediacodec-copy"
    else -> "mediacodec-copy"
}
