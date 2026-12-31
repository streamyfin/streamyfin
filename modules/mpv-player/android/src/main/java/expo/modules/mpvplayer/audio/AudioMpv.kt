package expo.modules.mpvplayer.audio

import expo.modules.mpvplayer.MpvStreamAccess
import org.json.JSONObject
import kotlin.math.cbrt

/** What the audio engine tells mpv, apart from mpv itself. The Swift twin is ios/Audio/AudioMpv.swift. */
internal object AudioMpv {
    /**
     * How much of a stream mpv holds. Its own limits are 150 MiB ahead and 50 behind, made for video: hours of a
     * book, fetched on the user's data. Ten minutes ahead ride out a cut; the sizes bound a lossless track.
     */
    val cacheOptions = mapOf("cache-secs" to "600", "demuxer-max-bytes" to "32MiB", "demuxer-max-back-bytes" to "8MiB")

    /** mpv's volume for a linear gain, 0 to 1: mpv cubes what it is given. */
    fun volume(gain: Double): Double = cbrt(gain) * 100

    /**
     * Whether mpv goes on by itself to a file appended now. Once its list has run out it is idle, with no current
     * entry, and an append starts nothing. A list that cannot be read is taken as playing.
     */
    fun startsAppended(playlist: List<JSONObject>?): Boolean = playlist?.any { it.optBoolean("current") } ?: true

    /**
     * How mpv reaches [next] by itself, behind the file it plays through [access] with [headers]. Null when it cannot:
     * other headers, a server [access] does not serve, another way to seek ([seeksAsSet]), or a list that ran out.
     */
    fun accessForNext(
        next: AudioTrack,
        access: MpvStreamAccess?,
        headers: Map<String, String>,
        seeksAsSet: Boolean,
        playlist: List<JSONObject>?,
    ): MpvStreamAccess? =
        access?.takeIf { seeksAsSet && next.headers == headers && it.serves(next.url) && startsAppended(playlist) }
}

/**
 * Whether mpv computes a place in the next file it opens, or looks for it: FFmpeg reads an mp3 from its first byte to
 * find one. mpv reads the option as it opens a file, the next track's while this one plays, and drops what it opened
 * ahead when the option changes. So it is global, as an option of each file would change every time, and says the next
 * track's way only once the one before it is open: a next track that seeks another way is given to mpv from then on, as
 * mpv can open it before the engine reads that the one before it is loaded. The Swift twin is in
 * ios/Audio/AudioMpv.swift.
 */
internal class AudioFastSeek(private val set: (String) -> Unit) {
    private var current = false
    private var next: Boolean? = null
    private var phase = Phase.CLOSED

    private enum class Phase { CLOSED, STARTED, OPEN }

    fun load(fastSeek: Boolean) {
        phase = Phase.CLOSED
        next = null
        apply(fastSeek)
    }

    /** False when the next track has to wait for the one before it to be open: ask again then. */
    fun queue(fastSeek: Boolean?): Boolean {
        next = fastSeek
        if (fastSeek == null) return true
        if (phase == Phase.OPEN) apply(fastSeek)
        return fastSeek == current
    }

    fun closed() {
        phase = Phase.CLOSED
    }

    fun started() {
        phase = Phase.STARTED
    }

    fun loaded() {
        // Without a start: a file a load replaced, still on its way.
        if (phase != Phase.STARTED) return
        phase = Phase.OPEN
        next?.let(::apply)
    }

    private fun apply(fastSeek: Boolean) {
        if (fastSeek == current) return
        current = fastSeek
        set(if (fastSeek) "fflags=+fastseek" else "")
    }

    companion object {
        const val OPTION = "demuxer-lavf-o"
    }
}
