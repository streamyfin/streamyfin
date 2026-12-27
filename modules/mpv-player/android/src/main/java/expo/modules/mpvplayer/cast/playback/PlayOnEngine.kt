package expo.modules.mpvplayer.cast.playback

import expo.modules.mpvplayer.cast.ReceiverChannelHub
import expo.modules.mpvplayer.cast.engine.CastLoadResult
import expo.modules.mpvplayer.cast.receiver.ReceiverLoadOutcome
import expo.modules.mpvplayer.cast.receiver.ReceiverPlayRequest
import expo.modules.mpvplayer.cast.receiver.ReceiverServer
import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import expo.modules.mpvplayer.nativeplayer.engine.PlayerEngine
import expo.modules.mpvplayer.nativeplayer.engine.RemoteEngine
import expo.modules.mpvplayer.nativeplayer.engine.RemotePhase
import expo.modules.mpvplayer.nativeplayer.engine.TransportEngine
import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig
import java.util.UUID
import kotlin.math.abs

/**
 * The engine of another Jellyfin client, which JS talks to through the server: it shows what JS last published and
 * turns each press into one action, as RelayEngine does for the audio session; what a press changes shows once JS
 * publishes it. A press the device's capabilities leave out sends nothing. The server record and its token stay
 * here. Main thread only; after [stop] it says and sends nothing.
 *
 * [now] in milliseconds; [send] gets one action per press.
 */
class PlayOnEngine(
    val deviceId: String,
    private val now: () -> Double,
    private val schedule: (Long, () -> Unit) -> (() -> Unit),
    private val send: (PlayOnAction) -> Unit,
) : RemoteEngine {
    override var delegate: TransportEngine.Delegate? = null
    override var playbackResumeIntent = false
    override var onStateChanged: (() -> Unit)? = null

    /** Where a seek was asked to go, kept until the device reports near it (RelayEngine's hold). */
    private class Hold(val target: Double, val since: Double, val requestId: Long?)

    private class PendingLoad(val requestId: String, val onResult: (CastLoadResult) -> Unit, val cancelBound: () -> Unit)

    private var record = PlayOnPlaybackRecord()
    private var published = false
    private var saidReady = false
    private var stopped = false
    private var position = 0.0
    private var hold: Hold? = null
    private var pendingLoad: PendingLoad? = null

    // Nothing until JS publishes: a screen opened meanwhile offers no control the device may lack.
    override var capabilities = PlayOnCapabilities()
        private set

    // MARK: - What JS publishes

    fun publish(next: PlayOnPlaybackRecord) {
        if (stopped) return
        val wasPaused = isPausedState
        val wasLoading = isLoading
        if (next.itemId != record.itemId) {
            hold = null
            saidReady = false
        }
        record = next
        capabilities = next.capabilities.toCapabilities()
        if (!published || wasLoading != isLoading) delegate?.onLoadingChanged(isLoading)
        if (!published || wasPaused != isPausedState) delegate?.onPauseChanged(isPausedState)
        published = true
        publishPosition(next.positionSec, next.durationSec)
        onStateChanged?.invoke()
    }

    private fun publishPosition(positionSec: Double, durationSec: Double) {
        position = positionSec
        if (durationSec > 0 && record.itemId != null && !saidReady) {
            saidReady = true
            delegate?.onReadyToSeek()
        }
        heldTarget?.let { if (abs(positionSec - it) > PlayerConstants.PLAY_ON_SEEK_SETTLE_SEC) return }
        val requestId = hold?.requestId
        hold = null
        if (requestId != null) {
            delegate?.onSeekCompleted(requestId, positionSec, durationSec, 0.0)
        } else {
            delegate?.onPositionChanged(positionSec, durationSec, 0.0)
        }
    }

    private val heldTarget: Double?
        get() = hold?.takeIf { now() - it.since < PlayerConstants.PLAY_ON_SEEK_HOLD_MS }?.target

    private val isLoading: Boolean
        get() = record.remotePhase == RemotePhase.LOADING || record.remotePhase == RemotePhase.BETWEEN

    // MARK: - Loading

    override fun load(
        server: ReceiverServer,
        request: ReceiverPlayRequest,
        sessionId: String?,
        onResult: (CastLoadResult) -> Unit,
    ) {
        // A load meant for a Cast session is not this device's.
        if (sessionId != null) return onResult(CastLoadResult.NotSent(ReceiverChannelHub.OTHER_SESSION_ERROR))
        if (stopped) return onResult(CastLoadResult.NotSent(RemotePlayback.NO_ENGINE_ERROR))
        settle(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded))
        val requestId = UUID.randomUUID().toString()
        val cancelBound = schedule(PlayerConstants.PLAY_ON_LOAD_TIMEOUT_MS) {
            answer(requestId, CastLoadResult.Settled(ReceiverLoadOutcome.TimedOut))
        }
        pendingLoad = PendingLoad(requestId, onResult, cancelBound)
        send(PlayOnAction.Load(requestId, request))
    }

    /** JS's word on a load; nothing for one already settled. */
    fun answer(requestId: String, result: CastLoadResult) {
        if (pendingLoad?.requestId == requestId) settle(result)
    }

    private fun settle(result: CastLoadResult) {
        val pending = pendingLoad ?: return
        pendingLoad = null
        pending.cancelBound()
        pending.onResult(result)
    }

    // MARK: - Lifecycle

    override fun start(owner: PlayerEngine.Owner, onStarted: () -> Unit) = onStarted()

    override fun stop() {
        settle(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded))
        stopped = true
    }

    // The device chooses its streams: there is no URL to load, and no receiver to hand a server or a cap to.
    override fun load(config: VideoLoadConfig) {}
    override fun reloadCurrentItem() {}
    override fun useServer(server: ReceiverServer) {}
    override fun reloadCurrentItem(
        server: ReceiverServer,
        subtitleStreamIndex: Int?,
        audioStreamIndex: Int?,
        onResult: (CastLoadResult) -> Unit,
    ) = onResult(CastLoadResult.NotSent(RELOAD_ERROR))

    // MARK: - Transport

    override fun play() = press(PlayOnAction.Play)
    override fun pause() = press(PlayOnAction.Pause)
    override fun togglePause() = if (isPausedState) play() else pause()
    override fun seekTo(seconds: Double) = seek(seconds, requestId = null)
    override fun seekToTracked(seconds: Double, exact: Boolean, requestId: Long) = seek(seconds, requestId)
    override fun seekBy(seconds: Double) = seekTo(currentPosition + seconds)

    private fun seek(seconds: Double, requestId: Long?) {
        if (stopped || !seconds.isFinite()) return
        // The chrome waits for a tracked seek: one the device cannot take answers where it is.
        if (!capabilities.seek) {
            requestId?.let { delegate?.onSeekCompleted(it, position, duration, 0.0) }
            return
        }
        val clamped = maxOf(0.0, if (duration > 0) minOf(seconds, duration) else seconds)
        hold = Hold(clamped, now(), requestId)
        send(PlayOnAction.Seek(clamped))
    }

    private fun press(action: PlayOnAction) {
        if (!stopped) send(action)
    }

    override val canChangeSpeed = false
    override fun setSpeed(speed: Double) {}
    override fun getSpeed() = 1.0
    override fun setMute(muted: Boolean) {
        if (capabilities.mute) press(PlayOnAction.Mute(muted))
    }

    // MARK: - Queue and volume

    override val currentItemId: String? get() = record.itemId
    override fun skipToNext() {
        if (capabilities.skip) press(PlayOnAction.Next)
    }

    override fun skipToPrevious() {
        if (capabilities.skip) press(PlayOnAction.Previous)
    }

    override val targetVolume: Double? get() = record.volume

    override fun setTargetVolume(level: Double) {
        if (capabilities.volume) press(PlayOnAction.Volume(level.coerceIn(0.0, 1.0)))
    }

    // MARK: - The remote's pad and fields

    /** [name] is one of PlayOnCommand's. */
    fun command(name: String) {
        val takes = when {
            name == "ToggleShuffle" -> capabilities.shuffle
            name.startsWith("Repeat") -> capabilities.repeat
            else -> capabilities.navigate
        }
        if (takes) press(PlayOnAction.Command(name))
    }

    fun sendText(text: String) {
        if (capabilities.text) press(PlayOnAction.Text(text))
    }

    fun sendMessage(text: String) {
        if (capabilities.message) press(PlayOnAction.Message(text))
    }

    // MARK: - Tracks: Jellyfin indexes, the menus come from JS.

    override fun getChapters() = emptyList<Map<String, Any>>()
    override fun getSubtitleTracks() = emptyList<Map<String, Any>>()
    override fun setSubtitleTrack(trackId: Int) {
        if (capabilities.subtitleTracks) press(PlayOnAction.Subtitle(trackId))
    }

    override fun disableSubtitles() = setSubtitleTrack(-1)
    override fun getCurrentSubtitleTrack() = record.subtitleIndex
    override fun addSubtitleFile(url: String, select: Boolean) {}
    override fun getAudioTracks() = emptyList<Map<String, Any>>()
    override fun setAudioTrack(trackId: Int) {
        if (capabilities.audioTracks) press(PlayOnAction.Audio(trackId))
    }
    override fun getCurrentAudioTrack() = record.audioIndex
    override fun setAudioDelay(seconds: Double) {}
    override fun setVolumeBoost(percent: Int) {}
    override fun setDialogueBoost(enabled: Boolean) {}
    override fun setMonoDownmix(enabled: Boolean) {}

    // MARK: - State snapshots

    override val goesOnHere: Boolean get() = record.goesOnHere
    override val phase: RemotePhase get() = record.remotePhase
    override val stopRequested: Boolean get() = record.stopRequested
    override val reconnecting: Boolean get() = record.reconnecting
    override val queueItemIds: List<String> get() = record.queueItemIds
    override val playingIndex: Int get() = record.playingIndex
    override val foreign: Boolean = false
    override val mediaTitle: String? get() = record.title
    override val mediaImageUrl: String? get() = record.imageUrl
    override val playMethod: String? get() = record.playMethod
    override val isPausedState: Boolean
        get() = when (record.remotePhase) {
            RemotePhase.PLAYING, RemotePhase.LOADING, RemotePhase.BETWEEN -> false
            else -> true
        }
    override val currentPosition: Double get() = heldTarget ?: position
    override val duration: Double get() = record.durationSec
    override val isTv = false

    companion object {
        const val RELOAD_ERROR = "A Play On device takes no reload"
    }
}
