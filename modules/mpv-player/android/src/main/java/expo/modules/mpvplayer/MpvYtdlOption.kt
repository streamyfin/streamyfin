package expo.modules.mpvplayer

/**
 * Turns mpv's ytdl hook off. [MPVLib.create] sets it on every handle, before initialize().
 *
 * When a stream fails to open (an http error, an empty file), the hook starts
 * yt-dlp in a subprocess to try the URL again. The app ships no yt-dlp, and
 * forking the app process for it trips fdsan, which aborts the app (SIGABRT).
 */
internal fun applyMpvYtdlOption(
    setOption: (name: String, value: String) -> Int,
    warn: (String) -> Unit,
) {
    val result = setOption("ytdl", "no")
    if (result < 0) warn("mpv refused ytdl=no (error $result), a stream that fails to open may start a subprocess")
}
