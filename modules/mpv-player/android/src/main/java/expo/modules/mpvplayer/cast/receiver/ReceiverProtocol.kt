package expo.modules.mpvplayer.cast.receiver

import android.util.JsonReader
import android.util.JsonToken
import expo.modules.mpvplayer.nativeplayer.engine.RemotePhase
import java.io.IOException
import java.io.StringReader
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import kotlin.math.roundToLong

/** What every message carries: the receiver re-reads the server and the token on each one. */
data class ReceiverServer(
    val serverAddress: String,
    val accessToken: String,
    val userId: String,
    val receiverName: String? = null,
    /** The Cast device's own id, which the receiver takes as its DeviceId instead of one made from the name. */
    val receiverId: String? = null,
    /** Bit/s; none sends [ReceiverProtocol.UNCAPPED_BITRATE]. */
    val maxBitrate: Long? = null,
)

/** The fields of an item the receiver reads; it fetches the rest from the server. */
data class ReceiverItem(
    val id: String?,
    val name: String? = null,
    val type: String? = null,
    val mediaType: String? = null,
    val isFolder: Boolean = false,
    val channelId: String? = null,
    val channelName: String? = null,
)

data class ReceiverPlayRequest(
    val items: List<ReceiverItem>,
    val startIndex: Int? = null,
    val startPositionTicks: Long? = null,
    val mediaSourceId: String? = null,
    val audioStreamIndex: Int? = null,
    val subtitleStreamIndex: Int? = null,
    val liveStreamId: String? = null,
)

/** The parts of a Cast device the receiver's Jellyfin device name comes from. */
data class ReceiverDevice(val friendlyName: String?, val deviceId: String?)

data class QueueWindow<T>(val items: List<T>, val startIndex: Int)

/** A message from the receiver's bus: JSON as it sent it, or the raw text when it is not JSON. */
sealed interface ReceiverMessage {
    data class Parsed(val json: JSONObject) : ReceiverMessage {
        val type: String? get() = json.optString("type").ifEmpty { null }
    }

    data class Unparsed(val raw: String) : ReceiverMessage
}

/** Why the receiver failed a load, named after what its bus message means. */
/**
 * A request holding a container, refused before anything is sent: the receiver plays children it
 * picks itself, and startIndex counts in its own list of them, so no item id tells that load from
 * the media the TV already plays. Callers send the items to play instead, as music does with its
 * tracks.
 */
class ReceiverContainerRefused(val item: ReceiverItem) : IllegalArgumentException(
    "Cannot cast ${item.type ?: "item"} ${item.id}: the receiver plays a container through children it picks, so cast its items instead",
)

enum class ReceiverLoadError(val wireName: String) {
    /** connectionerror: its PlaybackInfo request or the item lookups before it failed, an unreachable server included. */
    PLAYBACK_INFO_FAILED("playback_info_failed"),

    /** playbackerror: PlaybackInfo answered NotAllowed, NoCompatibleStream or RateLimitExceeded. */
    PLAYBACK_FAILED("playback_failed"),

    /** error: the message lacked a required field. An answer to a command it does not know is none of them. */
    REJECTED("rejected"),
}

/** The receiver's media customData, every field optional: media another sender loaded has none. */
data class ReceiverCustomData(
    val itemId: String? = null,
    val playSessionId: String? = null,
    val audioStreamIndex: Int? = null,
    val subtitleStreamIndex: Int? = null,
    val mediaSourceId: String? = null,
    val playMethod: String? = null,
    val runtimeTicks: Long? = null,
    val startPositionTicks: Long? = null,
    val canSeek: Boolean? = null,
    val canClientSeek: Boolean? = null,
    val liveStreamId: String? = null,
)

/**
 * The Streamyfin receiver's protocol, kept from the Jellyfin receiver 1.3.2 it forks, as
 * utils/cast/jellyfinReceiver.ts speaks it: both replay e2e/fixtures/receiver-protocol, so they
 * cannot drift apart.
 */
object ReceiverProtocol {
    const val NAMESPACE = "urn:x-cast:com.connectsdk"
    const val FALLBACK_NAME = "Chromecast"
    const val FALLBACK_ID_LENGTH = 8

    /**
     * The cap sent when the user picked none: the receiver keeps the last cap it was given for as
     * long as its app runs, so a message without one would leave an earlier cast's cap in place.
     * Same value as RECEIVER_UNCAPPED_BITRATE in constants/Cast.ts.
     */
    const val UNCAPPED_BITRATE = 120_000_000L
    const val TICKS_PER_SECOND = 10_000_000L

    /**
     * How the receiver begins its answer to a command it does not know, the command's name after it.
     * Same text as RECEIVER_UNKNOWN_COMMAND in constants/Cast.ts.
     */
    const val UNKNOWN_COMMAND = "Unknown command: "

    /**
     * A whole count JS sent as a number (a cap, ticks): none for no number, an infinity or one below zero, which a
     * cap of zero would not say. Past Long the largest Long.
     */
    fun wholeFromJs(value: Double?): Long? = value?.takeIf { it.isFinite() && it >= 0 }?.toLong()

    /** A playlist, an artist or a genre plays through children the receiver picks, as any folder does. */
    private val CONTAINER_TYPES = setOf("Playlist", "MusicArtist", "MusicGenre")

    /**
     * JavaScript's `\s` (the receiver cleans its name with it): Java's and ICU's differ, so the set
     * is written out.
     */
    private val JS_WHITESPACE: Set<Char> = buildSet {
        addAll(listOf('\t', '\n', '\u000B', '\u000C', '\r', ' ', '\u00A0', '\u1680'))
        addAll('\u2000'..'\u200A')
        addAll(listOf('\u2028', '\u2029', '\u202F', '\u205F', '\u3000', '\uFEFF'))
    }

    private fun isAsciiWord(char: Char) = char in 'a'..'z' || char in 'A'..'Z' || char in '0'..'9' || char == '_'

    /** One message: the receiver drops any that lacks command, serverAddress or accessToken. */
    fun message(command: String, server: ReceiverServer, options: JSONObject = JSONObject()): JSONObject {
        val sent = JSONObject(options.toString())
        // Seek takes seconds, and the receiver turns them into ticks unrounded, which the server may reject.
        if (command == "Seek") {
            (sent.opt("position") as? Number)?.let { sent.put("position", it.toDouble().roundToLong()) }
        }
        return JSONObject().apply {
            put("command", command)
            put("serverAddress", server.serverAddress)
            put("accessToken", server.accessToken)
            put("userId", server.userId)
            server.receiverName?.takeIf { it.isNotEmpty() }?.let { put("receiverName", it) }
            server.receiverId?.takeIf { it.isNotEmpty() }?.let { put("receiverId", it) }
            put("maxBitrate", server.maxBitrate?.takeIf { it > 0 } ?: UNCAPPED_BITRATE)
            put("options", sent)
        }
    }

    /**
     * A guide program is not playable itself, and the receiver has no lookup from a program to its
     * channel: its channel plays instead, live, with none of the program's stream picks.
     */
    fun toReceiverRequest(request: ReceiverPlayRequest): ReceiverPlayRequest {
        val first = request.items.singleOrNull() ?: return request
        if (first.type != "Program" || first.channelId == null) return request
        val channel = ReceiverItem(
            id = first.channelId,
            name = first.channelName ?: first.name,
            type = "TvChannel",
            mediaType = "Video",
            isFolder = false,
        )
        return ReceiverPlayRequest(items = listOf(channel))
    }

    fun playNow(server: ReceiverServer, request: ReceiverPlayRequest): JSONObject {
        request.items.firstOrNull { isContainer(it) }?.let { throw ReceiverContainerRefused(it) }
        val sent = toReceiverRequest(request)
        val options = JSONObject().apply {
            sent.startIndex?.let { put("startIndex", it) }
            sent.startPositionTicks?.let { put("startPositionTicks", it) }
            sent.mediaSourceId?.let { put("mediaSourceId", it) }
            sent.audioStreamIndex?.let { put("audioStreamIndex", it) }
            sent.subtitleStreamIndex?.let { put("subtitleStreamIndex", it) }
            sent.liveStreamId?.let { put("liveStreamId", it) }
            // The receiver reads only these and refetches the rest: whole items would pass Cast's 64 KB limit.
            put("items", JSONArray(sent.items.map(::slim)))
        }
        return message("PlayNow", server, options)
    }

    /** Items added at the end of the receiver's queue (PlayNext does the same); nothing starts if nothing plays. */
    fun playLast(server: ReceiverServer, itemIds: List<String>): JSONObject =
        message("PlayLast", server, JSONObject().put("items", JSONArray(itemIds.map { slim(ReceiverItem(id = it)) })))

    private fun slim(item: ReceiverItem) = JSONObject().apply {
        item.id?.let { put("Id", it) }
        item.name?.let { put("Name", it) }
        item.type?.let { put("Type", it) }
        item.mediaType?.let { put("MediaType", it) }
        put("IsFolder", item.isFolder)
    }

    /** The part of a queue that fits one PlayNow and keeps the selected item, and its index in it. */
    fun <T> queueWindow(queue: List<T>, selectedIndex: Int, maxItems: Int): QueueWindow<T> {
        val selected = selectedIndex.coerceAtMost(queue.size - 1).coerceAtLeast(0)
        val start = selected.coerceAtMost(queue.size - maxItems).coerceAtLeast(0)
        return QueueWindow(queue.subList(start, minOf(queue.size, start + maxItems)), selected - start)
    }

    /** The receiver's own cleanup of the name it is given, before it uses it as its device name. */
    fun toReceiverDeviceName(receiverName: String): String =
        receiverName.filter { isAsciiWord(it) || it in JS_WHITESPACE }

    /**
     * The name to hand the receiver. It keeps only ASCII letters, digits, `_` and whitespace, then
     * calls btoa() on the rest, so a whitespace above U+00FF (which btoa refuses) becomes a plain
     * space, and a name with no ASCII letter or digit falls back to "Chromecast" and the id's tail.
     */
    fun receiverNameFor(device: ReceiverDevice?): String? {
        if (device == null) return null
        val name = (device.friendlyName ?: "").map { if (it in JS_WHITESPACE && it.code > 0xFF) ' ' else it }.joinToString("")
        if (toReceiverDeviceName(name).any(::isAsciiWord)) return name
        val id = (device.deviceId ?: "").filter { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' }.takeLast(FALLBACK_ID_LENGTH)
        return if (id.isNotEmpty()) "$FALLBACK_NAME $id" else FALLBACK_NAME
    }

    /**
     * The bridges deliver what the receiver sent as a string; it is JSON unless something broke.
     * org.json takes unquoted names, single quotes, comments and text after the object, which
     * JSON.parse and JSONSerialization refuse: a strict reader decides first, so all three agree.
     */
    fun parseMessage(raw: String): ReceiverMessage {
        if (!isStrictJsonObject(raw)) return ReceiverMessage.Unparsed(raw)
        return try {
            ReceiverMessage.Parsed(JSONObject(raw))
        } catch (_: JSONException) {
            ReceiverMessage.Unparsed(raw)
        }
    }

    private fun isStrictJsonObject(raw: String): Boolean = try {
        JsonReader(StringReader(raw)).use { reader ->
            if (reader.peek() != JsonToken.BEGIN_OBJECT) return false
            reader.skipValue()
            reader.peek() == JsonToken.END_DOCUMENT
        }
    } catch (_: IOException) {
        false
    } catch (_: IllegalStateException) {
        false
    }

    fun loadErrorOf(message: ReceiverMessage): ReceiverLoadError? = when ((message as? ReceiverMessage.Parsed)?.type) {
        "connectionerror" -> ReceiverLoadError.PLAYBACK_INFO_FAILED
        "playbackerror" -> ReceiverLoadError.PLAYBACK_FAILED
        // A receiver older than a command answers it so, maybe while a load is on its way: that load still plays.
        "error" -> if (isUnknownCommandAnswer(message)) null else ReceiverLoadError.REJECTED
        else -> null
    }

    /** The receiver's answer to a command it does not know: never about a load, as every receiver knows PlayNow. */
    fun isUnknownCommandAnswer(message: ReceiverMessage): Boolean =
        message is ReceiverMessage.Parsed &&
            message.type == "error" &&
            (message.json.opt("message") as? String)?.startsWith(UNKNOWN_COMMAND) == true

    private fun stringOrNull(value: Any?) = value as? String

    /** A number as written, or as a non-blank string the bridges turned it into; nothing else. */
    private fun numberOrNull(value: Any?): Double? = when (value) {
        is Number -> value.toDouble().takeIf { it.isFinite() }
        is String -> value.trim().takeIf { it.isNotEmpty() }?.toDoubleOrNull()?.takeIf { it.isFinite() }
        else -> null
    }

    fun parseCustomData(customData: JSONObject?): ReceiverCustomData {
        val data = customData ?: return ReceiverCustomData()
        fun value(key: String) = data.opt(key).takeUnless { it == JSONObject.NULL }
        return ReceiverCustomData(
            itemId = stringOrNull(value("itemId")),
            playSessionId = stringOrNull(value("playSessionId")),
            audioStreamIndex = numberOrNull(value("audioStreamIndex"))?.toInt(),
            subtitleStreamIndex = numberOrNull(value("subtitleStreamIndex"))?.toInt(),
            mediaSourceId = stringOrNull(value("mediaSourceId")),
            playMethod = stringOrNull(value("playMethod")),
            runtimeTicks = numberOrNull(value("runtimeTicks"))?.toLong(),
            startPositionTicks = numberOrNull(value("startPositionTicks"))?.toLong(),
            canSeek = value("canSeek") as? Boolean,
            canClientSeek = value("canClientSeek") as? Boolean,
            liveStreamId = stringOrNull(value("liveStreamId")),
        )
    }

    /**
     * Where the receiver is in the item, in seconds, from its media status currentTime. A stream it
     * cannot seek in itself (transcoded music, live TV) runs from the position it was loaded at.
     */
    fun positionInItem(currentTime: Double, customData: ReceiverCustomData): Double =
        if (customData.canClientSeek == false) {
            currentTime + (customData.startPositionTicks ?: 0L).toDouble() / TICKS_PER_SECOND
        } else {
            currentTime
        }

    /** Whether the receiver would play children it picks itself instead of this item. */
    fun isContainer(item: ReceiverItem): Boolean = item.type in CONTAINER_TYPES || item.isFolder

    /**
     * The phase of what the TV plays (phases.json), from the media status in CastMapping's names and
     * what the engine holds: a load or reload on its way, the wait for the next item after an end,
     * and a list it can play again. An interrupted item is loading: the SDK names that idle reason
     * for a stream another load replaces.
     */
    fun phase(
        hasMedia: Boolean,
        playerState: String,
        idleReason: String,
        loadPending: Boolean,
        waitingForNext: Boolean,
        hasQueue: Boolean,
    ): RemotePhase = when {
        loadPending || playerState == "buffering" || playerState == "loading" -> RemotePhase.LOADING
        playerState == "playing" -> RemotePhase.PLAYING
        playerState == "paused" -> RemotePhase.PAUSED
        playerState != "idle" -> RemotePhase.NONE
        idleReason == "finished" -> if (waitingForNext) RemotePhase.BETWEEN else RemotePhase.ENDED
        idleReason == "interrupted" -> RemotePhase.LOADING
        hasMedia || hasQueue -> RemotePhase.STOPPED
        else -> RemotePhase.NONE
    }
}
