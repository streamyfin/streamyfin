package expo.modules.mpvplayer

/**
 * Makes mpv exact where a seek names no precision, and only there: the start position of a load,
 * which mpv seeks to by itself. With "no", a resume started on the keyframe before its position,
 * and the app reported that one. The app's own seeks name theirs, see [mpvSeekTo] and [mpvSeekBy].
 */
internal fun applyMpvSeekPrecision(
    setOption: (name: String, value: String) -> Int,
    warn: (String) -> Unit,
) {
    val result = setOption("hr-seek", "absolute")
    if (result < 0) warn("mpv refused hr-seek=absolute (error $result), a resume may start before its position")
}

/**
 * A keyframe seek is much faster on a network stream, and mpv lets it cut short an exact one still
 * decoding. SyncPlay asks for exact: repeated drift corrections to a keyframe before the target can
 * otherwise keep playback from EOF.
 */
internal fun mpvSeekTo(seconds: Double, exact: Boolean): Array<String> =
    arrayOf("seek", seconds.toString(), if (exact) "absolute+exact" else "absolute+keyframes")

internal fun mpvSeekBy(seconds: Double): Array<String> =
    arrayOf("seek", seconds.toString(), "relative+keyframes")
