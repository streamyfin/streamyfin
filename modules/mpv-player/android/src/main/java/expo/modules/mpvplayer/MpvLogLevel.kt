package expo.modules.mpvplayer

/**
 * How much of mpv's own log libmpv may write to logcat.
 *
 * libmpv-android asks mpv for its messages at "v" and prints every one it
 * gets to logcat, as is: `Set property: http-header-fields=...` (v) carries
 * the session token, `Playing: <url>` (info) and `Failed to open <url>`
 * (error) carry the stream URL with its ApiKey. LogRedaction.kt keeps the
 * token out of the module's own lines; mpv's cannot be redacted on the way,
 * so they stay out. Even "fatal" echoes the value of a choice or flag mpv
 * refused. Raise it in a local build to debug mpv itself.
 */
internal const val MPV_LOG_LEVEL = "no"

/** Asks mpv for its messages at [MPV_LOG_LEVEL] through [request] (libmpv's requestLogMessages). */
internal fun applyMpvLogLevel(request: (String) -> Int, warn: (String) -> Unit) {
    val result = request(MPV_LOG_LEVEL)
    if (result < 0) {
        warn("mpv refused log level $MPV_LOG_LEVEL ($result): its messages, stream URLs included, still reach logcat")
    }
}
