package expo.modules.mpvplayer.nativeplayer.audio

import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import expo.modules.mpvplayer.nativeplayer.engine.ChromeEngine
import expo.modules.mpvplayer.nativeplayer.engine.PlayerEngine
import expo.modules.mpvplayer.nativeplayer.engine.TransportEngine
import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig
import kotlin.math.abs

/** A press on the audio screen, for JS to give the audio session. */
sealed interface RelayAction {
    data object Play : RelayAction
    data object Pause : RelayAction
    data object Next : RelayAction
    data object Previous : RelayAction
    data class Seek(val positionSec: Double) : RelayAction
    data class Rate(val rate: Double) : RelayAction

    /** The JS AudioPlayerAction (AudioPlayerPresentation.types.ts). */
    fun body(): Map<String, Any> = when (this) {
        Play -> mapOf("type" to "play")
        Pause -> mapOf("type" to "pause")
        Next -> mapOf("type" to "next")
        Previous -> mapOf("type" to "previous")
        is Seek -> mapOf("type" to "seek", "positionSec" to positionSec)
        is Rate -> mapOf("type" to "rate", "rate" to rate)
    }
}

/**
 * The engine of the audio screen, which plays nothing: the app's audio session plays, on the phone or on a TV. It
 * answers the chrome with what JS last published of the session, and turns each press into one action; what a press
 * changes shows once the session publishes it. It has no rendering face, so the chrome reads it as remote. Main
 * thread only; after [stop] it says and sends nothing. iOS: RelayEngine.swift.
 *
 * [now] in milliseconds; [send] gets one action per press.
 */
class RelayEngine(private val now: () -> Double, private val send: (RelayAction) -> Unit) : ChromeEngine {
    override var delegate: TransportEngine.Delegate? = null
    override var playbackResumeIntent = false

    /**
     * Where a seek was asked to go, kept until the session answers it: a position from before it would bring the bar
     * back. [requestId] is the chrome's number for it, which the position that ends the hold carries back.
     */
    private class Hold(val target: Double, val since: Double, val requestId: Long?)

    private var playing = false
    private var loading = false
    private var position = 0.0
    private var rate = 1.0
    override var duration = 0.0
        private set
    override var currentItemId: String? = null
        private set
    private var hold: Hold? = null
    private var published = false
    private var saidReady = false
    private var stopped = false

    // MARK: - What JS publishes

    fun publish(playing: Boolean, loading: Boolean, positionSec: Double, durationSec: Double, rate: Double, itemId: String?) {
        if (stopped) return
        val pauseChanged = !published || playing != this.playing
        val loadingChanged = !published || loading != this.loading
        published = true
        if (itemId != currentItemId) hold = null
        this.playing = playing
        this.loading = loading
        this.rate = rate
        currentItemId = itemId
        if (loadingChanged) delegate?.onLoadingChanged(loading)
        if (pauseChanged) delegate?.onPauseChanged(!playing)
        publishPosition(positionSec, durationSec)
    }

    fun publishPosition(positionSec: Double, durationSec: Double) {
        if (stopped) return
        position = positionSec
        duration = durationSec
        if (durationSec > 0 && !saidReady) {
            saidReady = true
            delegate?.onReadyToSeek()
        }
        heldTarget?.let { if (abs(positionSec - it) > PlayerConstants.RELAY_SEEK_SETTLE_SEC) return }
        val requestId = hold?.requestId
        hold = null
        if (requestId != null) {
            delegate?.onSeekCompleted(requestId, positionSec, durationSec, 0.0)
        } else {
            delegate?.onPositionChanged(positionSec, durationSec, 0.0)
        }
    }

    private val heldTarget: Double?
        get() = hold?.takeIf { now() - it.since < PlayerConstants.RELAY_SEEK_HOLD_MS }?.target

    // MARK: - Lifecycle

    override fun start(owner: PlayerEngine.Owner, onStarted: () -> Unit) = onStarted()
    override fun stop() { stopped = true }
    // The session chooses what plays: the screen has no stream to load.
    override fun load(config: VideoLoadConfig) {}
    override fun reloadCurrentItem() {}

    // MARK: - Transport

    override fun play() = press(RelayAction.Play)
    override fun pause() = press(RelayAction.Pause)
    override fun togglePause() = if (playing) pause() else play()
    override fun seekTo(seconds: Double) = seek(seconds, requestId = null)
    override fun seekToTracked(seconds: Double, exact: Boolean, requestId: Long) = seek(seconds, requestId)
    override fun seekBy(seconds: Double) = seekTo(currentPosition + seconds)
    override fun setSpeed(speed: Double) = press(RelayAction.Rate(speed))

    private fun seek(seconds: Double, requestId: Long?) {
        if (stopped || !seconds.isFinite()) return
        val clamped = maxOf(0.0, if (duration > 0) minOf(seconds, duration) else seconds)
        hold = Hold(clamped, now(), requestId)
        send(RelayAction.Seek(clamped))
    }

    private fun press(action: RelayAction) {
        if (!stopped) send(action)
    }

    // The chrome's own speed menu applies a speed before any answer: the audio screen has its own.
    override val canChangeSpeed = false
    override val isPausedState: Boolean get() = !playing
    override val currentPosition: Double get() = heldTarget ?: position
    override fun getSpeed() = rate
    override val isTv = false

    // MARK: - Queue

    override fun skipToNext() = press(RelayAction.Next)
    override fun skipToPrevious() = press(RelayAction.Previous)

    // MARK: - The audio session's or JS's own: nothing here

    override fun setMute(muted: Boolean) {}
    override fun getChapters() = emptyList<Map<String, Any>>()
    override fun getSubtitleTracks() = emptyList<Map<String, Any>>()
    override fun setSubtitleTrack(trackId: Int) {}
    override fun disableSubtitles() {}
    override fun getCurrentSubtitleTrack() = -1
    override fun addSubtitleFile(url: String, select: Boolean) {}
    override fun getAudioTracks() = emptyList<Map<String, Any>>()
    override fun setAudioTrack(trackId: Int) {}
    override fun getCurrentAudioTrack() = -1
    override fun setAudioDelay(seconds: Double) {}
    override fun setVolumeBoost(percent: Int) {}
    override fun setDialogueBoost(enabled: Boolean) {}
    override fun setMonoDownmix(enabled: Boolean) {}
}
