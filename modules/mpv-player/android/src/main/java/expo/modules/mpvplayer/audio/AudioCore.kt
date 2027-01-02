package expo.modules.mpvplayer.audio

import kotlin.math.abs

/**
 * The rules of the audio engine, apart from mpv and Android. It takes commands from the app and signals from
 * the player, calls [AudioPlayerPort] and emits [AudioEvent]s. The shared vectors in e2e/fixtures/audio-engine
 * pin its behaviour, and its Swift twin (ios/Audio/AudioCore.swift) replays the same files: change both
 * together. Not thread safe: the engine calls it from one thread.
 */
data class AudioTrack(
    val id: String,
    val url: String,
    val headers: Map<String, String> = emptyMap(),
    val title: String,
    val artist: String? = null,
    val album: String? = null,
    val artworkUrl: String? = null,
    val artworkHeaders: Map<String, String>? = null,
    val durationSeconds: Double? = null,
    val volume: Double = 1.0,
    val fastSeek: Boolean = false,
)

enum class AudioState { IDLE, LOADING, PLAYING, PAUSED, BUFFERING, ENDED, ERROR }

enum class AudioCause { APP, REMOTE, INTERRUPTION }

enum class RemoteCommand { PLAY, PAUSE, TOGGLE, NEXT, PREVIOUS, SEEK, SKIP_FORWARD, SKIP_BACK }

sealed interface AudioEvent {
    data class State(
        val trackId: String?,
        val state: AudioState,
        val playWhenReady: Boolean,
        val positionSeconds: Double,
        val durationSeconds: Double,
        val cause: AudioCause,
    ) : AudioEvent

    data class Progress(val trackId: String, val positionSeconds: Double, val durationSeconds: Double) : AudioEvent

    data class Seeked(val trackId: String, val positionSeconds: Double, val cause: AudioCause) : AudioEvent

    data class Advanced(val fromTrackId: String, val fromPositionSeconds: Double, val toTrackId: String) : AudioEvent

    data class Ended(val trackId: String, val positionSeconds: Double) : AudioEvent

    /** "next" | "previous" | "play" */
    data class RemoteRequest(val request: String, val positionSeconds: Double) : AudioEvent

    /** "elapsed" | "stopAt" */
    data class SleepTimer(val reason: String, val positionSeconds: Double) : AudioEvent

    data class Error(val trackId: String?, val message: String, val positionSeconds: Double) : AudioEvent
}

/** What the core asks of the player underneath (mpv). */
interface AudioPlayerPort {
    fun load(track: AudioTrack, startSeconds: Double, paused: Boolean)

    fun setNext(track: AudioTrack?)

    fun setPaused(paused: Boolean)

    fun seek(seconds: Double)

    fun setSpeed(rate: Double)

    /** 0..1, the track volume times the sleep fade. */
    fun setVolume(volume: Double)

    fun stop()
}

class AudioCore(private val port: AudioPlayerPort, private val emit: (AudioEvent) -> Unit) {
    private var track: AudioTrack? = null
    private var next: AudioTrack? = null

    // Where the file in the player stands. No file at all after a stop, an end or an error.
    private var stopped = false
    private var started = false
    private var loaded = false
    private var buffering = false
    private var ended = false
    private var failed = false

    // The end of a track with a next one armed: that one is taken off the next slot and the advance happens
    // when its file starts. A next track set meanwhile comes after it.
    private var advancingTo: AudioTrack? = null
    private val advancing get() = advancingTo != null

    // Where the track was last cut, and opened again.
    private var cutAt: Double? = null

    // A seek in flight until the player says it is done, and one asked before the file loaded.
    private var seeking = false
    private var seekCause = AudioCause.APP
    private var pendingSeek: Double? = null

    // Where play opens the track again once no file is left, set by a seek after an end, a stop or an error.
    private var resumeFrom: Double? = null

    private var baseVolume = 1.0
    private var sentVolume = 1.0

    private var stopAt: Double? = null

    // The last position seen while playing on, so a stop at a position trips only when playback crosses it.
    private var crossedFrom: Double? = null

    private var sleepRemainingMs: Long? = null
    private var sleepFadeMs = 0L

    private var askPlayAfterPausedMs: Long? = null
    private var resumeAfterInterruption = false

    private var lastState: Triple<String?, AudioState, Boolean>? = null

    var playWhenReady = false
        private set
    var positionSeconds = 0.0
        private set
    var durationSeconds = 0.0
        private set
    var rate = 1.0
        private set

    val trackId: String? get() = track?.id
    val nextTrackId: String? get() = next?.id
    val sleepTimerRemainingMs: Long? get() = sleepRemainingMs

    /** The track the player is opening after the end of the last one, until it starts. */
    val advancingTrackId: String? get() = advancingTo?.id

    val state: AudioState
        get() = when {
            track == null || stopped -> AudioState.IDLE
            failed -> AudioState.ERROR
            ended -> AudioState.ENDED
            !loaded -> AudioState.LOADING
            !playWhenReady -> AudioState.PAUSED
            buffering -> AudioState.BUFFERING
            else -> AudioState.PLAYING
        }

    /** No file left in the player: play opens the track again. */
    private val fileGone get() = stopped || ended || failed

    // Commands

    fun load(track: AudioTrack, startSeconds: Double, play: Boolean, rate: Double) {
        if (rate != this.rate) {
            this.rate = rate
            port.setSpeed(rate)
        }
        this.track = track
        next = null
        cutAt = null
        resumeAfterInterruption = false
        baseVolume = track.volume.coerceIn(0.0, 1.0)
        sendVolume()
        open(maxOf(0.0, startSeconds), play)
        stopAt = null
        publishState(AudioCause.APP)
    }

    fun setNext(track: AudioTrack?) {
        next = track
        port.setNext(track)
    }

    fun play(cause: AudioCause = AudioCause.APP) {
        if (cause != AudioCause.INTERRUPTION) resumeAfterInterruption = false
        if (track == null) return
        if (fileGone) {
            // Asked for again after a failure, the network can cut it at the same place once more.
            if (failed) cutAt = null
            // Rule 2: after the end, play starts again from 0, or from where a seek after it put the track.
            open(resumeFrom ?: if (ended) 0.0 else positionSeconds, true)
            publishState(cause)
            return
        }
        if (playWhenReady) return
        playWhenReady = true
        port.setPaused(false)
        publishState(cause)
    }

    fun pause(cause: AudioCause = AudioCause.APP) {
        if (cause != AudioCause.INTERRUPTION) resumeAfterInterruption = false
        if (track == null || fileGone || !playWhenReady) return
        playWhenReady = false
        port.setPaused(true)
        publishState(cause)
    }

    fun seekTo(seconds: Double, cause: AudioCause = AudioCause.APP) {
        val current = track ?: return
        // The track ended and the next one is opening: the seek would land on the next file.
        if (advancing) return
        var target = maxOf(0.0, seconds)
        if (durationSeconds > 0) target = minOf(target, durationSeconds)
        positionSeconds = target
        crossedFrom = null
        if (fileGone) {
            resumeFrom = target
            emit(AudioEvent.Seeked(current.id, target, cause))
            return
        }
        seekCause = cause
        if (!loaded) {
            pendingSeek = target
            return
        }
        seeking = true
        port.seek(target)
    }

    fun seekBy(seconds: Double, cause: AudioCause = AudioCause.APP) = seekTo(positionSeconds + seconds, cause)

    fun setRate(rate: Double) {
        if (rate == this.rate) return
        this.rate = rate
        port.setSpeed(rate)
    }

    fun setVolume(volume: Double) {
        baseVolume = volume.coerceIn(0.0, 1.0)
        sendVolume()
    }

    fun setStopAt(seconds: Double?) {
        stopAt = seconds
    }

    fun setSleepTimer(durationMs: Long?, fadeMs: Long) {
        // Below zero it is already over, and a count from Long.MIN_VALUE would wrap to a timer that never ends.
        sleepRemainingMs = durationMs?.coerceAtLeast(0L)
        sleepFadeMs = maxOf(0L, fadeMs)
        // A cancelled timer leaves no fade behind.
        sendVolume()
    }

    fun setAskPlayAfterPausedMs(ms: Long?) {
        askPlayAfterPausedMs = ms
    }

    /** A command from the lock screen, the notification, a headset or a car: carried out at once (rule 4). */
    fun remote(command: RemoteCommand, value: Double? = null, pausedForMs: Long = 0) {
        when (command) {
            RemoteCommand.PLAY -> remotePlay(pausedForMs)
            RemoteCommand.PAUSE -> pause(AudioCause.REMOTE)
            RemoteCommand.TOGGLE -> if (playWhenReady) pause(AudioCause.REMOTE) else remotePlay(pausedForMs)
            RemoteCommand.NEXT -> emit(AudioEvent.RemoteRequest("next", positionSeconds))
            RemoteCommand.PREVIOUS -> emit(AudioEvent.RemoteRequest("previous", positionSeconds))
            RemoteCommand.SEEK -> value?.let { seekTo(it, AudioCause.REMOTE) }
            RemoteCommand.SKIP_FORWARD -> value?.let { seekBy(it, AudioCause.REMOTE) }
            RemoteCommand.SKIP_BACK -> value?.let { seekBy(-it, AudioCause.REMOTE) }
        }
    }

    private fun remotePlay(pausedForMs: Long) {
        if (track == null || playWhenReady) return
        val ask = askPlayAfterPausedMs
        // After a long pause the app rewinds first (a book): playing here would be heard, then jump back.
        if (ask != null && pausedForMs >= ask) {
            emit(AudioEvent.RemoteRequest("play", positionSeconds))
            return
        }
        play(AudioCause.REMOTE)
    }

    /** A call or another app took the sound; its end resumes only what was playing, and only when told to. */
    fun interruption(began: Boolean, shouldResume: Boolean = false) {
        if (began) {
            val wasPlaying = playWhenReady && !fileGone
            pause(AudioCause.INTERRUPTION)
            resumeAfterInterruption = wasPlaying
            return
        }
        val resume = resumeAfterInterruption && shouldResume
        resumeAfterInterruption = false
        if (resume) play(AudioCause.INTERRUPTION)
    }

    fun stop(cause: AudioCause = AudioCause.APP) {
        if (track == null || stopped) return
        // A fade cut short would leave the volume down for the next open: given back while the player is ours.
        sleepRemainingMs = null
        sendVolume()
        port.stop()
        stopped = true
        playWhenReady = false
        resumeAfterInterruption = false
        next = null
        clearFile()
        stopAt = null
        publishState(cause)
    }

    // Signals from the player

    fun onFileStarted(trackId: String) {
        if (advancing) {
            advance()
            started = true
            publishState(AudioCause.APP)
            return
        }
        if (trackId == track?.id && !fileGone) started = true
    }

    fun onFileLoaded(trackId: String, durationSeconds: Double) {
        if (trackId != track?.id || fileGone || !started) return
        loaded = true
        if (durationSeconds > 0) this.durationSeconds = durationSeconds
        pendingSeek?.let { asked ->
            pendingSeek = null
            val target = if (this.durationSeconds > 0) minOf(asked, this.durationSeconds) else asked
            positionSeconds = target
            seeking = true
            port.seek(target)
        }
        publishState(AudioCause.APP)
    }

    fun onPosition(seconds: Double) {
        // Rule 3: nothing from before a seek, nor from the file a load replaced.
        if (!started || fileGone || seeking || pendingSeek != null || advancing) return
        positionSeconds = seconds
        // Played past its last cut, the file does not end there: another end at that place is a new cut.
        if (cutAt?.let { seconds > it + SAME_CUT_SECONDS } == true) cutAt = null
        val from = crossedFrom
        crossedFrom = seconds
        val at = stopAt ?: return
        if (from != null && from < at && seconds >= at) {
            stopAt = null
            if (playWhenReady) {
                pause(AudioCause.APP)
                emit(AudioEvent.SleepTimer("stopAt", positionSeconds))
            }
        }
    }

    fun onBuffering(on: Boolean) {
        if (fileGone) return
        buffering = on
        publishState(AudioCause.APP)
    }

    /**
     * [arrived] is false when the engine stopped waiting: the player can be anywhere. [at] is where it landed,
     * a little off the target; null when it cannot tell.
     */
    fun onSeekDone(arrived: Boolean = true, at: Double? = null) {
        // The player also says so when a file starts playing: only a seek in flight is done here.
        if (!seeking) return
        seeking = false
        // Playback goes on from there: a stop between here and the next position is crossed.
        if (arrived) crossedFrom = at ?: positionSeconds
        val current = track ?: return
        emit(AudioEvent.Seeked(current.id, positionSeconds, seekCause))
    }

    fun onEndFile(eof: Boolean, message: String? = null) {
        // An end before the file started belongs to the file a load replaced; one without a reason was asked for.
        if (!started || fileGone || advancing) return
        val current = track ?: return
        if (!eof) {
            if (message == null) return
            fail(message)
            return
        }
        if (wasCut) {
            cutAt = positionSeconds
            open(maxOf(0.0, positionSeconds - CUT_REWIND_SECONDS), playWhenReady)
            publishState(AudioCause.APP)
            return
        }
        next?.let {
            advancingTo = it
            next = null
            return
        }
        ended = true
        playWhenReady = false
        clearFile()
        publishState(AudioCause.APP)
        emit(AudioEvent.Ended(current.id, positionSeconds))
    }

    fun onIdle() {
        if (!advancing) return
        // The next track never started: say so for that track, never a silence.
        advance()
        fail(NEXT_DID_NOT_START)
    }

    /** The native 1 s clock, running only while play is asked. Progress and the sleep timer count played time. */
    fun onTick(elapsedMs: Long) {
        // Between two tracks nothing plays, for as long as the next file takes to open.
        if (state != AudioState.PLAYING || advancing) return
        val current = track ?: return
        if (!seeking) emit(AudioEvent.Progress(current.id, positionSeconds, durationSeconds))
        val remaining = sleepRemainingMs ?: return
        val left = remaining - elapsedMs
        sleepRemainingMs = left
        sendVolume()
        if (left <= 0) {
            sleepRemainingMs = null
            pause(AudioCause.APP)
            emit(AudioEvent.SleepTimer("elapsed", positionSeconds))
            sendVolume()
        }
    }

    // Internals

    private fun open(startSeconds: Double, play: Boolean) {
        val current = track ?: return
        clearFile()
        stopped = false
        ended = false
        failed = false
        playWhenReady = play
        positionSeconds = startSeconds
        durationSeconds = current.durationSeconds ?: 0.0
        port.load(current, startSeconds, !play)
        // The load replaced the player's whole list, the next track with it.
        next?.let(port::setNext)
    }

    /**
     * An end far from the duration, and not where the file already ended once. mpv only guesses the duration of some
     * files, so the end has to be far from the server's too. A file on the device has no network to lose.
     */
    private val wasCut: Boolean
        get() {
            val current = track ?: return false
            if (current.url.startsWith("file://")) return false
            val duration = minOf(durationSeconds, current.durationSeconds ?: durationSeconds)
            return duration - positionSeconds > END_MARGIN_SECONDS &&
                cutAt.let { it == null || abs(positionSeconds - it) > SAME_CUT_SECONDS }
        }

    private fun clearFile() {
        started = false
        loaded = false
        buffering = false
        advancingTo = null
        seeking = false
        pendingSeek = null
        resumeFrom = null
        crossedFrom = null
    }

    private fun advance() {
        val from = track ?: return
        val to = advancingTo ?: return
        val fromPosition = positionSeconds
        advancingTo = null
        cutAt = null
        track = to
        started = false
        loaded = false
        buffering = false
        // A seek or a stop at a position belonged to the track that ended.
        seeking = false
        pendingSeek = null
        stopAt = null
        crossedFrom = null
        positionSeconds = 0.0
        durationSeconds = to.durationSeconds ?: 0.0
        baseVolume = to.volume.coerceIn(0.0, 1.0)
        sendVolume()
        emit(AudioEvent.Advanced(from.id, fromPosition, to.id))
    }

    private fun fail(message: String) {
        val current = track ?: return
        failed = true
        playWhenReady = false
        // The player goes on by itself to the file behind a failed one: taken off it, and armed again by the next open.
        if (next != null) port.setNext(null)
        val position = positionSeconds
        clearFile()
        publishState(AudioCause.APP)
        emit(AudioEvent.Error(current.id, message, position))
    }

    /** The track volume times the sleep fade, sent only when it changes. */
    private fun sendVolume() {
        val remaining = sleepRemainingMs
        val fade = if (remaining != null && sleepFadeMs > 0 && remaining < sleepFadeMs) {
            maxOf(0.0, remaining.toDouble() / sleepFadeMs)
        } else {
            1.0
        }
        val volume = baseVolume * fade
        if (volume == sentVolume) return
        sentVolume = volume
        port.setVolume(volume)
    }

    private fun publishState(cause: AudioCause) {
        val now = Triple(trackId, state, playWhenReady)
        if (now == lastState) return
        lastState = now
        emit(AudioEvent.State(trackId, state, playWhenReady, positionSeconds, durationSeconds, cause))
    }

    companion object {
        const val NEXT_DID_NOT_START = "the next track did not start"

        // mpv ends a file the network cut as if it were over. An end further than this from the duration is a cut.
        private const val END_MARGIN_SECONDS = 5.0

        // A cut file opens again this long before its cut, so an end at the same place comes after some sound:
        // that one is the file's own, its announced duration was wrong.
        private const val CUT_REWIND_SECONDS = 1.0

        // mpv 0.42 puts a file's own end within 0.26 s of the last one, measured up to 3x.
        private const val SAME_CUT_SECONDS = 0.5
    }
}
