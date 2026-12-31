package expo.modules.mpvplayer

import android.util.Log
import expo.modules.networksession.HeaderRelay
import expo.modules.networksession.HeaderScope
import java.io.Closeable
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

/**
 * How mpv reaches one stream and its subtitles: what to open for a URL, and the [headers] to set.
 *
 * mpv has its own HTTP client and one list of headers for all it opens. With the user's own
 * headers, the app makes the requests ([HeaderRelay]) and mpv sets none; without them, mpv opens
 * the URLs themselves, as they are. Close it once mpv is through with the stream.
 */
internal class MpvStreamAccess private constructor(
    private val url: String,
    val headers: Map<String, String>?,
    private val relay: HeaderRelay?,
) : Closeable {
    private val originals = ConcurrentHashMap<String, String>()

    /** What mpv opens for [url]. */
    fun address(url: String): String {
        val address = relay?.address(url) ?: return url
        originals[address] = url
        return address
    }

    /** The URL [address] was given for: what the app knows a track by. */
    fun original(address: String): String = originals[address] ?: address

    /** Whether [other] can be opened through this one and get the same headers. */
    fun serves(other: String): Boolean = relay == null || HeaderScope.covers(url, other)

    override fun close() {
        relay?.close()
    }

    companion object {
        private const val TAG = "MpvStreamAccess"

        // Twin: STREAM_AUTHORIZATION in constants/Jellyfin.ts, which the app puts on every video the
        // Jellyfin server serves. A stream without it is a channel's own address, and mpv sends what
        // that channel requires (RequiredHttpHeaders).
        private const val STREAM_AUTHORIZATION = "MediaBrowser Token=\"\""

        // What the app sends of its own, and which says nothing about the user.
        private val APP_HEADERS = setOf("authorization", "accept-language")

        fun forVideo(url: String, headers: Map<String, String>?): MpvStreamAccess =
            if (headers?.get("Authorization") == STREAM_AUTHORIZATION) open(url, headers) else direct(url, headers)

        fun forAudio(url: String, headers: Map<String, String>): MpvStreamAccess = open(url, headers)

        private fun direct(url: String, headers: Map<String, String>?) = MpvStreamAccess(url, headers, null)

        private fun open(url: String, headers: Map<String, String>): MpvStreamAccess {
            val ofTheApp = headers.filterKeys { it.lowercase() in APP_HEADERS }
            // Nothing of the user's, or a file: mpv needs nobody.
            if (ofTheApp.size == headers.size || !HeaderScope.covers(url, url)) return direct(url, headers)
            return try {
                MpvStreamAccess(url, null, HeaderRelay(url, headers))
            } catch (e: IOException) {
                Log.w(TAG, "No local port for the stream, opening it without the custom headers", e)
                direct(url, ofTheApp)
            }
        }
    }
}

/**
 * The stream accesses of one mpv instance: the one it opened last, and any it may still read from.
 * Closed with that instance, all of them: a hung mpv never says it is through with one.
 */
internal class MpvStreamAccessSlot : Closeable {
    private val opened = mutableSetOf<MpvStreamAccess>()
    private var current: MpvStreamAccess? = null
    private var isClosed = false

    @Synchronized
    fun get(): MpvStreamAccess? = current

    /** Makes [access] the current one and returns the one it replaces, to [drop] once mpv left it. */
    @Synchronized
    fun set(access: MpvStreamAccess): MpvStreamAccess? {
        // A hung mpv may answer after its instance was given up.
        if (isClosed) {
            access.close()
            return null
        }
        opened += access
        return current.also { current = access }
    }

    @Synchronized
    fun drop(access: MpvStreamAccess) {
        opened -= access
        access.close()
    }

    @Synchronized
    override fun close() {
        isClosed = true
        opened.forEach { it.close() }
        opened.clear()
        current = null
    }
}
