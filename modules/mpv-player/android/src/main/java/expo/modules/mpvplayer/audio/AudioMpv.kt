package expo.modules.mpvplayer.audio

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
}
