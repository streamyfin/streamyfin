package expo.modules.mpvplayer.playback

/**
 * The texts of the playback notification, the media session and the picture in picture window, in
 * the app's language. JS sends them at launch and when the language changes
 * (utils/playbackLabels.ts): a player only starts after that, and they last as long as the process.
 */
object PlaybackLabels {
    @Volatile
    private var labels: Map<String, String> = emptyMap()

    fun set(sent: Map<String, String>) {
        labels = sent
    }

    val play get() = text("play", "Play")
    val pause get() = text("pause", "Pause")
    val skipBack get() = text("skipBack", "Skip back")
    val skipForward get() = text("skipForward", "Skip forward")
    val previousTrack get() = text("previousTrack", "Previous track")
    val nextTrack get() = text("nextTrack", "Next track")

    /** The title of a video that has none. */
    val video get() = text("video", "Video")

    fun skipBackBy(seconds: Int) = text("skipBackSeconds", "Back %SECONDS% seconds").withSeconds(seconds)

    fun skipForwardBy(seconds: Int) = text("skipForwardSeconds", "Forward %SECONDS% seconds").withSeconds(seconds)

    private fun text(name: String, fallback: String) = labels[name].takeUnless { it.isNullOrBlank() } ?: fallback

    private fun String.withSeconds(seconds: Int) = replace("%SECONDS%", seconds.toString())
}
