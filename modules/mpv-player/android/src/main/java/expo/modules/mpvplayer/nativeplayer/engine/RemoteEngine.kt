package expo.modules.mpvplayer.nativeplayer.engine

import expo.modules.mpvplayer.cast.engine.CastLoadResult
import expo.modules.mpvplayer.cast.playback.PlayOnCapabilities
import expo.modules.mpvplayer.cast.receiver.ReceiverPlayRequest
import expo.modules.mpvplayer.cast.receiver.ReceiverServer

/**
 * Where the TV is in what it plays, as the remote screen shows it. [BETWEEN]: an item just finished
 * and the TV fetches the next one of its list. [STOPPED]: stopped before the end, the session holds,
 * and play resumes where it was. [ENDED]: the list is over.
 */
enum class RemotePhase { NONE, LOADING, PLAYING, PAUSED, BETWEEN, STOPPED, ENDED }

/** A chrome engine that plays on a TV: the state the remote screen and the JS read besides the position. */
interface RemoteEngine : ChromeEngine {
    val phase: RemotePhase

    /**
     * Idle on a Stop, from the TV's remote or a sender, not on an error: [phase] is [RemotePhase.STOPPED], or
     * [RemotePhase.NONE] once nothing is left (iOS drops a foreign item's media).
     */
    val stopRequested: Boolean

    /**
     * What the TV shows is from before a load of ours that failed (refused, or never started): its stop or its end is
     * not that load's. Until the next load or the TV playing. An engine with no receiver of its own (the fake TV)
     * never shows what one left.
     */
    val afterFailedLoad: Boolean
        get() = false

    /** True from a suspension of the session to its resume: what the engine holds may be stale. */
    val reconnecting: Boolean

    /** The list the engine cast, and where in it the TV plays, -1 when nowhere in it. */
    val queueItemIds: List<String>
    val playingIndex: Int

    /** The TV holds media without our receiver's item id: another app or sender loaded it. */
    val foreign: Boolean

    /** The Cast metadata's title and first image of what the TV holds, whoever loaded it; null without media. */
    val mediaTitle: String?
    val mediaImageUrl: String?

    /** How the TV plays what it holds, in the receiver's word ("DirectPlay", "DirectStream", "Transcode"); null unknown. */
    val playMethod: String?

    /** What a Play On device can be asked; null for a Cast receiver. */
    val capabilities: PlayOnCapabilities?
        get() = null

    /** A Play On device's media can go on on this phone; a Cast receiver's media status says it instead. */
    val goesOnHere: Boolean
        get() = false

    /** Called on the main thread when anything but the position changed: phase, item, list, index, a track, [reconnecting], the media's title or image. */
    var onStateChanged: (() -> Unit)?

    /**
     * The account's server for the commands that follow, sending nothing now. It names no cap (Auto is measured
     * at a send): the cap stays the one the last load or reload named.
     */
    fun useServer(server: ReceiverServer)

    /**
     * Plays [request] on the TV under [server], which the commands that follow carry; a newer load supersedes it.
     * [sessionId]: the Cast session the caller checked, nothing sent once the engine is another one's; null for its own.
     */
    fun load(
        server: ReceiverServer,
        request: ReceiverPlayRequest,
        sessionId: String? = null,
        onResult: (CastLoadResult) -> Unit,
    )

    /**
     * The item again where it is, under [server]: how a quality change applies its new cap. With
     * [subtitleStreamIndex], that subtitle instead (one the server just downloaded), and a server that names
     * no cap keeps the TV's, as [useServer] does. With the subtitle, [audioStreamIndex] names the audio the TV plays
     * as the server numbers it now; null keeps the index it plays. [onResult] hears how the receiver answered, or why
     * nothing left.
     */
    fun reloadCurrentItem(
        server: ReceiverServer,
        subtitleStreamIndex: Int? = null,
        audioStreamIndex: Int? = null,
        onResult: (CastLoadResult) -> Unit = {},
    )
}
