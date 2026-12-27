package expo.modules.mpvplayer.cast.playback

import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.mpvplayer.cast.engine.CastLoadResult
import expo.modules.mpvplayer.cast.receiver.ReceiverLoadError
import expo.modules.mpvplayer.cast.receiver.ReceiverLoadOutcome
import expo.modules.mpvplayer.cast.receiver.ReceiverMessage
import expo.modules.mpvplayer.cast.receiver.ReceiverPlayRequest
import expo.modules.mpvplayer.cast.target.TargetDevice
import expo.modules.mpvplayer.nativeplayer.engine.RemotePhase

// What Play On passes between JS and native (Cast.types.ts).

/** What a Play On device can be asked: a control it lacks is not drawn. */
data class PlayOnCapabilities(
    val seek: Boolean = false,
    /** Next and previous. */
    val skip: Boolean = false,
    val audioTracks: Boolean = false,
    val subtitleTracks: Boolean = false,
    val volume: Boolean = false,
    val mute: Boolean = false,
    val navigate: Boolean = false,
    val text: Boolean = false,
    val message: Boolean = false,
    val shuffle: Boolean = false,
    val repeat: Boolean = false,
) {
    fun toMap(): Map<String, Any> = mapOf(
        "seek" to seek,
        "skip" to skip,
        "audioTracks" to audioTracks,
        "subtitleTracks" to subtitleTracks,
        "volume" to volume,
        "mute" to mute,
        "navigate" to navigate,
        "text" to text,
        "message" to message,
        "shuffle" to shuffle,
        "repeat" to repeat,
    )
}

/** A press on a control of a Play On device, or the sheet looking for such devices (PlayOnAction). */
sealed interface PlayOnAction {
    data class Discover(val active: Boolean) : PlayOnAction
    data class Load(val requestId: String, val request: ReceiverPlayRequest) : PlayOnAction
    data object Play : PlayOnAction
    data object Pause : PlayOnAction
    data object Stop : PlayOnAction
    data object Next : PlayOnAction
    data object Previous : PlayOnAction
    data class Seek(val positionSec: Double) : PlayOnAction
    data class Audio(val index: Int) : PlayOnAction
    data class Subtitle(val index: Int) : PlayOnAction
    data class Volume(val level: Double) : PlayOnAction
    data class Mute(val muted: Boolean) : PlayOnAction
    data class Command(val name: String) : PlayOnAction
    data class Text(val text: String) : PlayOnAction
    data class Message(val text: String) : PlayOnAction

    fun body(): Map<String, Any> = when (this) {
        is Discover -> mapOf("type" to "discover", "active" to active)
        is Load -> mapOf("type" to "load", "requestId" to requestId, "request" to request.toJs())
        Play -> mapOf("type" to "play")
        Pause -> mapOf("type" to "pause")
        Stop -> mapOf("type" to "stop")
        Next -> mapOf("type" to "next")
        Previous -> mapOf("type" to "previous")
        is Seek -> mapOf("type" to "seek", "positionSec" to positionSec)
        is Audio -> mapOf("type" to "audio", "index" to index)
        is Subtitle -> mapOf("type" to "subtitle", "index" to index)
        is Volume -> mapOf("type" to "volume", "level" to level)
        is Mute -> mapOf("type" to "mute", "muted" to muted)
        is Command -> mapOf("type" to "command", "name" to name)
        is Text -> mapOf("type" to "text", "text" to text)
        is Message -> mapOf("type" to "message", "text" to text)
    }
}

// ReceiverPlayRequest of Cast.types.ts: what is unknown is left out, and JS reads a number for the ticks.
private fun ReceiverPlayRequest.toJs(): Map<String, Any> = listOf(
    "items" to items.map { item ->
        listOf("id" to item.id, "name" to item.name, "type" to item.type, "mediaType" to item.mediaType, "isFolder" to item.isFolder)
            .known()
    },
    "startIndex" to startIndex,
    "startPositionTicks" to startPositionTicks?.toDouble(),
    "mediaSourceId" to mediaSourceId,
    "audioStreamIndex" to audioStreamIndex,
    "subtitleStreamIndex" to subtitleStreamIndex,
    "liveStreamId" to liveStreamId,
).known()

private fun List<Pair<String, Any?>>.known(): Map<String, Any> =
    mapNotNull { (key, value) -> value?.let { key to it } }.toMap()

class PlayOnDeviceRecord : Record {
    @Field var id: String = ""
    @Field var name: String = ""
    @Field var client: String? = null
    @Field var volume: Boolean = false

    fun toDevice() = TargetDevice(id, name, client, kind = TargetDevice.KIND_PLAYON, volume = volume)
}

class PlayOnCapabilitiesRecord : Record {
    @Field var seek: Boolean = false
    @Field var skip: Boolean = false
    @Field var audioTracks: Boolean = false
    @Field var subtitleTracks: Boolean = false
    @Field var volume: Boolean = false
    @Field var mute: Boolean = false
    @Field var navigate: Boolean = false
    @Field var text: Boolean = false
    @Field var message: Boolean = false
    @Field var shuffle: Boolean = false
    @Field var repeat: Boolean = false

    fun toCapabilities() = PlayOnCapabilities(
        seek, skip, audioTracks, subtitleTracks, volume, mute, navigate, text, message, shuffle, repeat,
    )
}

/** What a Play On device plays, which JS reads from the server (PlayOnPlaybackRecord). */
class PlayOnPlaybackRecord : Record {
    @Field var deviceId: String = ""
    @Field var phase: String = "none"
    @Field var reconnecting: Boolean = false
    @Field var stopRequested: Boolean = false
    @Field var itemId: String? = null
    @Field var title: String? = null
    @Field var imageUrl: String? = null
    @Field var playMethod: String? = null
    /** What plays can go on on this phone: a video of this server, neither live TV nor audio. */
    @Field var goesOnHere: Boolean = false
    @Field var positionSec: Double = 0.0
    @Field var durationSec: Double = 0.0
    @Field var audioIndex: Int = -1
    @Field var subtitleIndex: Int = -1
    @Field var queueItemIds: List<String> = emptyList()
    @Field var playingIndex: Int = -1
    @Field var volume: Double? = null
    @Field var muted: Boolean = false
    @Field var capabilities: PlayOnCapabilitiesRecord = PlayOnCapabilitiesRecord()

    val remotePhase: RemotePhase
        get() = RemotePhase.entries.firstOrNull { it.name.equals(phase, ignoreCase = true) } ?: RemotePhase.NONE
}

/** How JS says a load ended (RemoteLoadResult). */
class RemoteLoadResultRecord : Record {
    @Field var outcome: String = ""
    @Field var error: String? = null

    fun toResult(): CastLoadResult = when (outcome) {
        "loaded" -> CastLoadResult.Settled(ReceiverLoadOutcome.Loaded)
        "superseded" -> CastLoadResult.Settled(ReceiverLoadOutcome.Superseded)
        "timedOut" -> CastLoadResult.Settled(ReceiverLoadOutcome.TimedOut)
        "failed" -> CastLoadResult.Settled(
            ReceiverLoadOutcome.Failed(
                ReceiverLoadError.entries.firstOrNull { it.wireName == error } ?: ReceiverLoadError.PLAYBACK_FAILED,
                ReceiverMessage.Unparsed(error.orEmpty()),
            ),
        )
        else -> CastLoadResult.NotSent(error ?: outcome)
    }
}
