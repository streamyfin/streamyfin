package expo.modules.mpvplayer.nativeplayer

import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Choreographer
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import expo.modules.mpvplayer.MPVLayerRenderer
import expo.modules.mpvplayer.cast.target.RemoteTargetHub
import expo.modules.mpvplayer.cast.target.RemoteTargetListener
import expo.modules.mpvplayer.cast.target.RemoteTargetSnapshot
import expo.modules.mpvplayer.cast.target.TargetDevice
import expo.modules.mpvplayer.cast.target.TargetPhase
import expo.modules.mpvplayer.nativeplayer.engine.ChromeEngine
import expo.modules.mpvplayer.nativeplayer.engine.PlayerEngine
import expo.modules.mpvplayer.nativeplayer.engine.RenderingEngine
import expo.modules.mpvplayer.nativeplayer.engine.isRemote
import expo.modules.mpvplayer.nativeplayer.engine.RemoteEngine
import expo.modules.mpvplayer.nativeplayer.remote.EpisodeNeighbours
import expo.modules.mpvplayer.nativeplayer.remote.PreviousAction
import expo.modules.mpvplayer.nativeplayer.remote.previousAction
import expo.modules.mpvplayer.nativeplayer.engine.technicalInfoOf
import expo.modules.mpvplayer.nativeplayer.onscreen.OnScreenPeopleModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

internal fun calculateSubtitleScale(
    baseScale: Double,
    multiplier: Double,
    videoWidth: Int,
    videoHeight: Int,
    surfaceWidth: Int,
    surfaceHeight: Int
): Double {
    val scaled = baseScale * multiplier
    if (videoWidth <= 0 || videoHeight <= 0 || surfaceWidth <= 0 || surfaceHeight <= 0) {
        return scaled
    }

    val widthScale = surfaceWidth.toDouble() / videoWidth
    val heightScale = surfaceHeight.toDouble() / videoHeight
    val containScale = min(widthScale, heightScale)
    val boost = if (containScale < 1) min(1 / containScale, 3.0) else 1.0
    return (scaled * boost * 100).roundToInt() / 100.0
}

class PlayerViewModel : PlayerEngine.Delegate {

    companion object {
        private const val TAG = "PlayerViewModel"

        /**
         * Delay the FIRST auto-skip until playback has been stable this long.
         * Direct play is always seekable so the wait is invisible there; a
         * transcode is not, and seeking into it too early stalls at 0:00.
         */
        private const val AUTO_SKIP_ARM_DELAY_MS = 1_500L

        /** How long the "… skipped" notice stays up. */
        private const val SKIPPED_NOTICE_MS = 3_000L
    }

    var engine: ChromeEngine? = null

    // The screen of a local engine; null for one without, whose rendering calls do nothing.
    private val rendering: RenderingEngine?
        get() = engine as? RenderingEngine
    var emit: ((String, Map<String, Any?>) -> Unit)? = null
    var onDismissRequested: ((String) -> Unit)? = null
    var onRotateRequested: (() -> Unit)? = null
    var onHDRModeDetected: ((Boolean, Double) -> Unit)? = null
    var onHapticRequested: (() -> Unit)? = null
    var onPlaybackStateSync: (() -> Unit)? = null
    /** Each play (true) or pause for this player, on main: the buttons, the media session, another device, the group. */
    var onLocalTransport: ((Boolean) -> Unit)? = null
    var onMetadataSync: (() -> Unit)? = null
    /** Each position report, for the media session to catch a seek or stall. */
    var onPositionSync: (() -> Unit)? = null
    /** Keep the picture in picture parameters in sync with the displayed picture. */
    var onVideoGeometrySync: (() -> Unit)? = null
    var isTvChrome: Boolean = false

    /**
     * False when the chrome decodes through the Media3 engine: the UI hides
     * the rows whose engine calls are mpv-only no-ops there (volume boost,
     * dialogue boost, mono downmix, audio/subtitle sync).
     */
    var isMpvEngine by mutableStateOf(true)

    /** What the chrome offers for the engine it holds, read once per presentation. */
    var capabilities by mutableStateOf(
        ChromeCapabilities.of(isRemote = false, pictureInPictureSupported = false, canChangeSpeed = true)
    )
        private set

    private var pictureInPictureSupported = false

    /** Only the session knows whether the device floats a picture, and JS whether to cast; the rest is the engine's. */
    fun applyCapabilities(pictureInPictureSupported: Boolean, allowCast: Boolean = false) {
        this.pictureInPictureSupported = pictureInPictureSupported
        val held = engine
        capabilities = ChromeCapabilities.of(
            isRemote = held?.isRemote ?: false,
            pictureInPictureSupported = pictureInPictureSupported,
            canChangeSpeed = held?.canChangeSpeed ?: true,
            allowCast = allowCast,
        )
    }

    // MARK: - Cast hand-off

    /** The receiver's connection, for the Cast button's glyph: followed while the player is up. */
    var castPhase by mutableStateOf(TargetPhase.NONE)
        private set
    private var unfollowCast: (() -> Unit)? = null

    /** The Cast button: the session opens the output sheet over the player, from [anchor] in window pixels. */
    var onOutputSheetRequested: ((Rect) -> Unit)? = null

    /** The Cast button's name and state, as the header button's: TalkBack reads "Cast button, Connected". */
    val castButtonLabel: String
        get() = strings.get("castButton", "Cast button")
    val castButtonState: String
        get() = when (castPhase) {
            TargetPhase.CONNECTED -> strings.get("castConnected", "Connected")
            TargetPhase.CONNECTING -> strings.get("castConnecting", "Connecting")
            else -> strings.get("castNotConnected", "Not connected")
        }

    /**
     * What the play button is named after. TalkBack reads a name again when it changes under its cursor, and its voice
     * pauses a book: following that pause, the name was read again and the book never moved on. A pause asked for here
     * changes it at once, another one once it has lasted. Twin: useSpokenPlaying.ts, for the mini player.
     */
    var spokenPlaying by mutableStateOf(false)
        private set
    /** Until it plays on: the pause was asked for here. */
    var pauseAsked by mutableStateOf(false)
        private set
    private var spokenPlayingJob: Job? = null

    private fun namePlayButton(playing: Boolean) {
        spokenPlayingJob?.cancel()
        if (playing) pauseAsked = false
        if (playing || !spokenPlaying) {
            spokenPlaying = playing
        } else {
            settlePlayButtonName()
        }
    }

    private fun settlePlayButtonName() {
        spokenPlayingJob?.cancel()
        spokenPlayingJob = scope.launch {
            delay(PlayerConstants.SPOKEN_PAUSE_DELAY_MS)
            spokenPlaying = isPlaying
            if (isPlaying) pauseAsked = false
        }
    }

    /** The play button's name for TalkBack, in the app's language, the spinner shown or not. */
    val playPauseLabel: String
        get() = if (spokenPlaying) strings.get("pause", "Pause") else strings.get("play", "Play")

    /** The position bar's name for TalkBack; its state is the elapsed time. */
    val playbackPositionLabel: String
        get() = strings.get("playbackPosition", "Playback position")

    fun followCast(hub: RemoteTargetHub = RemoteTargetHub.shared) {
        unfollowCast?.invoke()
        castPhase = hub.snapshot.phase
        unfollowCast = hub.addListener(object : RemoteTargetListener {
            override fun targetChanged(snapshot: RemoteTargetSnapshot) {
                castPhase = snapshot.phase
            }

            override fun devicesChanged(devices: List<TargetDevice>) = Unit
        })
    }

    fun openOutputSheet(anchor: Rect) {
        onOutputSheetRequested?.invoke(anchor)
    }

    /**
     * The sheet handed the video off: paused here, JS sends the item to the receiver where the player is, read as
     * the dismiss that follows reads it, so the stop it reports is at that same position.
     */
    fun requestCastHandOff() {
        // The sheet keeps this callback until it closes: a player torn down meanwhile hands nothing off.
        if (isTearingDown) return
        // A video paused before the sheet opened stays paused when the hand-off does not go through.
        val wasPlaying = isPlaying
        // A group joined while the sheet was open owns playback: JS refuses the hand-off and the group plays on.
        if (!syncPlayActive) pauseLocal()
        // The item played here: in JS, an in-place swap may already hold the next one. None known leaves the key out,
        // as iOS does.
        val payload = mutableMapOf<String, Any?>("positionSec" to authoritativePosition, "wasPlaying" to wasPlaying)
        currentItemId?.let { payload["itemId"] = it }
        emit?.invoke("onCastHandOffRequested", payload)
    }

    /**
     * A Live TV channel: the stream has no start, no end and no resume point,
     * so nothing seeks it and the chrome shows LIVE where a film has its bar
     * and its times.
     */
    var isLive by mutableStateOf(false)
        private set

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val mainHandler = Handler(Looper.getMainLooper())

    // MARK: - Playback State (Compose State for fast UI bindings)
    var isPlaying by mutableStateOf(false)
    var isBuffering by mutableStateOf(true)
    var isReadyToSeek by mutableStateOf(false)
    /** The length the bar shows: the stream's own, or the server's while it opens (see [OpeningLength]). */
    val duration: Double
        get() = if (streamDuration > 0) streamDuration else openingDuration
    private var openingDuration by mutableDoubleStateOf(0.0)
    /**
     * The length the player read from the stream, 0 until it has. Seeks, the countdown and the lock screen go by this
     * one: the server's shows before the first frame, and mpv drops a seek asked for that early.
     */
    var streamDuration by mutableDoubleStateOf(0.0)
        private set
    var displayPosition by mutableDoubleStateOf(0.0)
    /** The position the bar shows: under a finger, the finger's. */
    val barPosition: Double
        get() = if (isScrubbing) scrubPosition else displayPosition
    /** The position the media session publishes: under a finger, the playback's, not the finger's. */
    val sessionPosition: Double
        get() = if (isScrubbing) authoritativePosition else displayPosition
    var cacheSeconds by mutableDoubleStateOf(0.0)
    /** The audio screen's session sets it too, to the speed JS publishes: it has no speed menu here. */
    var speed by mutableDoubleStateOf(1.0)
        internal set

    // MARK: - Mute
    //
    // Two sources OR-ed because neither covers every device: the output
    // volume, invisible on a box wired to a receiver that reports a fixed
    // volume, and mpv's own mute, driven by the controls. Mirrors
    // `useMuteState` in the JS player controls.

    /** mpv's own mute. Survives a stream swap: it belongs to the session. */
    var isPlayerMuted by mutableStateOf(false)
        private set

    /** Output volume at zero or mpv muted. What the mute button draws. */
    var isMuted by mutableStateOf(false)
        private set

    private var deviceMuted = false
    private var lastEmittedMute: Boolean? = null

    /**
     * Device output volume crossed zero. `seed` records the state a player
     * opened on without firing an event for it.
     */
    fun onDeviceMuteChanged(muted: Boolean, seed: Boolean = false) {
        deviceMuted = muted
        refreshMuteState(emitting = !seed)
    }

    /**
     * Mute mpv itself, leaving the output volume alone. The only mute path on
     * a TV, where the volume belongs to the display or the receiver over
     * HDMI-CEC.
     */
    fun toggleMute() {
        isPlayerMuted = !isPlayerMuted
        engine?.setMute(isPlayerMuted)
        haptic()
        refreshMuteState()
    }

    private fun refreshMuteState(emitting: Boolean = true) {
        val muted = deviceMuted || isPlayerMuted
        isMuted = muted
        val changed = muted != lastEmittedMute
        lastEmittedMute = muted
        if (!emitting || !changed) return
        emit?.invoke("onMuteStateChanged", mapOf(
            "muted" to muted,
            "positionSec" to displayPosition
        ))
    }
    var isHoldSpeedActive by mutableStateOf(false)

    /** The rate the engine plays at: the hold rate while hold-to-speed is held. */
    val playbackRate: Double
        get() = if (isHoldSpeedActive) uiOptions.holdToSpeedRate else speed
    var isPipActive by mutableStateOf(false)
    var errorMessage by mutableStateOf<String?>(null)
    var isZoomedToFill by mutableStateOf(false)
    var subtitleScale by mutableDoubleStateOf(1.0)
        private set
    var subtitleScaleLocked by mutableStateOf(false)
        private set
    var subtitlesAtTop by mutableStateOf(false)
        private set
    var subtitleDelay by mutableDoubleStateOf(0.0)
        private set
    var audioDelay by mutableDoubleStateOf(0.0)
        private set
    var volumeBoostPercent by mutableIntStateOf(100)
        private set
    var dialogueBoostEnabled by mutableStateOf(false)
    var monoAudioEnabled by mutableStateOf(false)

    // MARK: - UI State
    private var controlsShown by mutableStateOf(true)
    var controlsVisible: Boolean
        get() = controlsShown
        set(value) {
            controlsShown = value
            updateOnScreenPeople()
        }
    var controlsLocked by mutableStateOf(false)
    var unlockButtonRevealed by mutableStateOf(false)
    var volumeSliderRevealed by mutableStateOf(false)
    var brightnessSliderRevealed by mutableStateOf(false)
    private var scrubActive by mutableStateOf(false)
    var isScrubbing: Boolean
        get() = scrubActive
        set(value) {
            scrubActive = value
            updateOnScreenPeople()
        }

    /** Who is on screen, looked for while the controls are up. Null without a picture here, or on too small a device. */
    internal var onScreenPeople by mutableStateOf<OnScreenPeopleModel?>(null)
        private set
    var imageHeaders by mutableStateOf<Map<String, String>?>(null)
        private set
    var scrubPosition by mutableDoubleStateOf(0.0)
    var showTechnicalInfo by mutableStateOf(false)
    var showEpisodeList by mutableStateOf(false)
    var doubleTapSeekForward by mutableStateOf<Boolean?>(null)
    var showSubtitleSearch by mutableStateOf(false)
    var showSubtitleScaleOverlay by mutableStateOf(false)
    var seekFeedbackVisible by mutableStateOf(false)
    var showExitConfirmation by mutableStateOf(false)
    var tvMenuRoute by mutableStateOf<List<TvMenuScreen>>(emptyList())

    // MARK: - Content State
    var metadata by mutableStateOf<MetadataRecord?>(null)
    /** The stream being played; a local file needs no Wi-Fi lock in the background. */
    var sourceUrl: String = ""
    var chapters by mutableStateOf<List<ChapterRecord>>(emptyList())
    var segments by mutableStateOf<List<MediaSegmentRecord>>(emptyList())
    var activeSegment by mutableStateOf<MediaSegmentRecord?>(null)
    /** False while the remote screen's track menus are inactive (RemoteScreenModel): a choice then changes nothing. */
    var trackChoicesEnabled by mutableStateOf(true)
    /** Text of the "… skipped" notice while it is up, null the rest of the time. */
    var skippedSegmentNotice by mutableStateOf<String?>(null)
    /** One automatic skip per segment: re-entering it must not seek again. */
    private val autoSkippedSegmentIds = mutableSetOf<String>()
    /** When playback last became stable, for the auto-skip arming delay. */
    private var autoSkipStableSince: Long? = null
    private var noticeJob: Job? = null
    var nextEpisode by mutableStateOf<NextEpisodeRecord?>(null)
    var countdownRemaining by mutableStateOf<Double?>(null)
    var showStillWatching by mutableStateOf(false)
    var subtitleMenu by mutableStateOf<List<TrackMenuItemRecord>>(emptyList())
    var audioMenu by mutableStateOf<List<TrackMenuItemRecord>>(emptyList())
    var qualityMenu by mutableStateOf<List<TrackMenuItemRecord>>(emptyList())

    var subtitleSearchStatus by mutableStateOf("idle")
    var subtitleSearchResults by mutableStateOf<List<SubtitleSearchResultRecord>>(emptyList())
    var subtitleSearchError by mutableStateOf<String?>(null)
    var subtitleSearchLanguage by mutableStateOf("eng")
    var downloadingResultId by mutableStateOf<String?>(null)
    var episodeList by mutableStateOf<List<EpisodeListItemRecord>>(emptyList())
    var trickplay by mutableStateOf<TrickplayProvider?>(null)
    var sleepTimerMinutes by mutableStateOf<Int?>(null)
    var sleepTimerEndDate by mutableStateOf<Long?>(null)

    var uiOptions by mutableStateOf(UIOptionsRecord())
    var strings by mutableStateOf(PlayerStrings(emptyMap()))

    var syncPlay by mutableStateOf<SyncPlayStateRecord?>(null)
        private set
    var showSyncPlayQueue by mutableStateOf(false)
    /** TV: the queue entry whose page of actions is open, by playlist item id. */
    var syncPlayEntryMenu by mutableStateOf<String?>(null)
    val syncPlayActive: Boolean get() = syncPlay != null
    fun syncStr(key: String, fallback: String): String = syncPlay?.strings?.get(key) ?: fallback

    private val syncHandler = Handler(Looper.getMainLooper())
    private val syncScheduler = SyncPlayCommandScheduler(
        nowMs = System::currentTimeMillis,
        schedule = { delay, task ->
            val runnable = Runnable { task() }
            syncHandler.postDelayed(runnable, delay)
            val cancel: () -> Unit = { syncHandler.removeCallbacks(runnable) }
            cancel
        },
        execute = { command, position ->
            if (isTearingDown || engine == null) false else {
                forceNormalSpeed()
                when (command.command) {
                    "Pause" -> {
                        pauseLocal()
                        // Engine snapshots are throttled. A matching cached
                        // tick cannot prove the decoder paused at this target.
                        seekLocal(position)
                    }
                    "Seek" -> { pauseLocal(); seekLocal(position) }
                    "Unpause" -> {
                        // A decoder already at the target is not seeked: every
                        // seek reports loading, and a slow exact one would send
                        // the group it just resumed back to waiting.
                        val current = engine?.currentPosition
                        if (current == null ||
                            abs(current - position) > PlayerConstants.SYNC_PLAY_UNPAUSE_SEEK_TOLERANCE_SEC
                        ) seekLocal(position)
                        playLocal()
                    }
                    "Stop" -> { pauseLocal(); onDismissRequested?.invoke("programmatic") }
                }
                true
            }
        }
    )

    fun updateSyncPlay(state: SyncPlayStateRecord?) {
        val active = state?.takeIf { it.groupId.isNotEmpty() }
        syncScheduler.updateIdentity(active?.groupId, active?.currentPlaylistItemId, active?.connected == true)
        val previous = syncPlay
        // Before the publish below: a hold still running would be published at the hold rate.
        if (active != null) forceNormalSpeed()
        syncPlay = active
        // The media session offers Previous and Next from the group's queue:
        // republish when that changes, even while paused.
        if ((previous == null) != (active == null) ||
            previous?.hasPrevious != active?.hasPrevious ||
            previous?.hasNext != active?.hasNext
        ) {
            // A join forces 1x: published from the engine's clock, as every rate change is.
            anchorOnEngineClock()
            onPlaybackStateSync?.invoke()
        }
        if (active == null) {
            showSyncPlayQueue = false
        } else {
            cancelCountdown()
            countdownRemaining = null
            showStillWatching = false
            activeSegment = null
            // This runs on every state push, and cancelSleepTimer() re-arms the
            // auto-hide: without the check the chrome could never stay hidden.
            if (sleepTimerMinutes != null) cancelSleepTimer()
            if (tvMenuRoute.any { it == TvMenuScreen.SPEED }) closeTvMenu()
        }
    }

    fun applySyncPlayCommand(command: SyncPlayCommandRecord, completion: (Boolean) -> Unit) {
        syncScheduler.submit(command.scheduled(), completion)
    }

    fun cancelSyncPlayCommands() = syncScheduler.cancel()

    private fun forceNormalSpeed() {
        isHoldSpeedActive = false
        speedBeforeHold = null
        speed = 1.0
        engine?.setSpeed(1.0)
    }

    fun syncPlayAction(action: String, details: Map<String, Any?> = emptyMap()) {
        val state = syncPlay ?: return
        if (isTearingDown || (!state.connected && action != "leave" && action != "suspend")) return
        emit?.invoke("onSyncPlayAction", mapOf(
            "action" to action,
            "positionSec" to (engine?.currentPosition ?: authoritativePosition),
            "playlistItemId" to state.currentPlaylistItemId
        ) + details)
    }

    fun openSyncPlayQueue() {
        if (!syncPlayActive) return
        showSyncPlayQueue = true
        autoHideJob?.cancel()
    }

    fun closeSyncPlayQueue() {
        showSyncPlayQueue = false
        syncPlayEntryMenu = null
        showControls()
        restoreTvControlsFocus()
    }

    fun str(key: String, fallback: String? = null): String = strings.get(key, fallback)

    // Controllers
    var volumeController: SystemVolumeController? = null
    var brightnessController: BrightnessController? = null

    // Internals
    // Read by NativePlayerSession.dismiss(): what onDismiss reports. Never
    // written by the Choreographer or a scrub, unlike displayPosition.
    var authoritativePosition: Double = 0.0
        private set
    private var hasAuthoritativePosition = false
    // Decoder completion, rather than a nearby ordinary progress tick, reports
    // didSeek=true so the JS coordinator persists the physical landing clock.
    private val pendingSeekReport = PendingSeekReport()
    private var speedBeforeHold: Double? = null
    private var currentItemId: String? = null
    private var isTearingDown = false
    private var wasPlayingBeforeScrub = false
    private var subtitleScaleMultiplier = 1.0
    private var subtitleMarginY: Int? = null
    private var subtitleVideoWidth = 0
    private var subtitleVideoHeight = 0
    /** The size the decoder reported for the stream that plays, 0 until it does. */
    private var decoderVideoWidth = 0
    private var decoderVideoHeight = 0
    /** The video's size: the media source's until the decoder reports it, 0 when neither knows. */
    val videoWidth: Int get() = subtitleVideoWidth
    val videoHeight: Int get() = subtitleVideoHeight
    private var subtitleSurfaceWidth = 0
    private var subtitleSurfaceHeight = 0
    private var countdownCanceled = false
    private var countdownFired = false

    private var autoHideJob: Job? = null
    private var countdownJob: Job? = null
    private var volumeRevealJob: Job? = null
    private var brightnessRevealJob: Job? = null
    private var unlockRevealJob: Job? = null
    private var doubleTapFeedbackJob: Job? = null
    private var sleepTimerJob: Job? = null
    private var seekFeedbackJob: Job? = null

    private var lastTickNanos: Long = 0L
    private val frameCallback = object : Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) {
            if (isTearingDown) return
            if (isPlaying && hasAuthoritativePosition && !isScrubbing && !isBuffering) {
                if (lastTickNanos != 0L) {
                    val deltaSec = (frameTimeNanos - lastTickNanos) / 1_000_000_000.0
                    val newPos = displayPosition + (deltaSec * playbackRate)
                    if (streamDuration > 0 && newPos <= streamDuration) {
                        displayPosition = newPos
                        checkSegmentsAndCountdown(newPos)
                    }
                }
                lastTickNanos = frameTimeNanos
                Choreographer.getInstance().postFrameCallback(this)
            } else {
                lastTickNanos = 0L
            }
        }
    }

    fun apply(config: PlayerPresentConfigRecord) {
        // Before the group: a change of group syncs the play state, and the picture in picture
        // window's buttons read the stream's seek on that sync.
        isLive = config.stream.isLive
        updateSyncPlay(config.syncPlay)
        val newItemId = config.metadata?.itemId
        val sameItem = newItemId != null && newItemId == currentItemId
        openingDuration = OpeningLength.value(
            sameItem = sameItem, shown = duration, hint = config.metadata?.durationSec, isLive = isLive)
        if (!sameItem) {
            countdownCanceled = false
            countdownFired = false
            subtitleDelay = 0.0
            audioDelay = 0.0
            volumeBoostPercent = 100
            dialogueBoostEnabled = false
            monoAudioEnabled = false
            subtitleSearchStatus = "idle"
            subtitleSearchResults = emptyList()
            subtitleSearchError = null
            downloadingResultId = null
            subtitleSearchLanguage = config.ui.subtitleSearchDefaultLanguage
        }
        currentItemId = newItemId
        metadata = config.metadata
        val previousUrl = sourceUrl
        sourceUrl = config.stream.url
        autoQuality = config.stream.autoQuality
        imageHeaders = config.imageHeaders
        onScreenPeople?.setPeople(config.people, newItemId, config.imageHeaders)
        chapters = config.chapters.sortedBy { it.startSec }
        segments = config.segments
        nextEpisode = config.nextEpisode
        episodeList = config.episodeList
        subtitleMenu = config.tracks?.subtitles ?: emptyList()
        audioMenu = config.tracks?.audio ?: emptyList()
        qualityMenu = config.tracks?.quality ?: emptyList()
        trickplay = config.trickplay?.let { TrickplayProvider(it) }
        uiOptions = config.ui
        // A stream loaded in place brings its own Cast rule: a downloaded file swapped for a stream, or back.
        applyCapabilities(pictureInPictureSupported, config.ui.allowCast)
        strings = PlayerStrings(config.ui.strings)
        subtitleScale = config.subtitleStyle?.scale ?: 1.0
        subtitleScaleMultiplier = config.subtitleStyle?.renderScaleMultiplier ?: 1.0
        subtitleScaleLocked = config.subtitleStyle?.scaleLocked ?: false
        subtitlesAtTop = config.subtitleStyle?.alignY == "top"
        subtitleMarginY = config.subtitleStyle?.marginY
        // The engine skips a load of the stream it plays (an audio or subtitle change), so the
        // decoder reports no size again: keep the one it gave for that stream. It wins over the
        // media source's, the stored size, which an anamorphic video does not show.
        val sameStream = previousUrl == config.stream.url
        if (!sameStream) {
            decoderVideoWidth = 0
            decoderVideoHeight = 0
        }
        if (decoderVideoWidth > 0 && decoderVideoHeight > 0) {
            subtitleVideoWidth = decoderVideoWidth
            subtitleVideoHeight = decoderVideoHeight
        } else {
            subtitleVideoWidth = config.stream.videoWidth ?: if (sameStream) subtitleVideoWidth else 0
            subtitleVideoHeight = config.stream.videoHeight ?: if (sameStream) subtitleVideoHeight else 0
        }
        onVideoGeometrySync?.invoke()

        val startPos = config.stream.startPositionSec ?: 0.0
        authoritativePosition = startPos
        displayPosition = startPos
        hasAuthoritativePosition = false
        onMetadataSync?.invoke()
        onPlaybackStateSync?.invoke()
        showControls()
    }

    fun prepareForReload() {
        cancelSyncPlayCommands()
        pendingSeekReport.reset()
        isHoldSpeedActive = false
        speedBeforeHold = nilSpeed()
        isBuffering = true
        isReadyToSeek = false
        isScrubbing = false
        scrubPosition = 0.0
        // Still shown: apply() keeps it for the same item and sets the next one's.
        openingDuration = duration
        streamDuration = 0.0
        cacheSeconds = 0.0
        activeSegment = null
        resetAutoSkipState()
        cancelCountdown()
        countdownRemaining = null
        showStillWatching = false
        showEpisodeList = false
        showSubtitleSearch = false
        downloadingResultId = null
        errorMessage = null
        seekFeedbackVisible = false
        showExitConfirmation = false
        tvMenuRoute = emptyList()
        hideSeekFeedback()
    }

    private fun nilSpeed(): Double? = null

    fun updateSegments(newSegments: List<MediaSegmentRecord>) {
        segments = newSegments
        // The modes travel with the segments, so a settings change mid-playback
        // arrives here: clear the per-segment guard or a type just switched to
        // "auto" would never fire for the segment already under the playhead.
        resetAutoSkipState()
        checkSegmentsAndCountdown(displayPosition)
    }

    private fun resetAutoSkipState() {
        autoSkippedSegmentIds.clear()
        autoSkipStableSince = null
        noticeJob?.cancel()
        skippedSegmentNotice = null
    }

    fun updateNextEpisode(next: NextEpisodeRecord?) {
        nextEpisode = next
        checkSegmentsAndCountdown(displayPosition)
        // The media session offers Next from it. Published only with the next
        // pause or seek, a next episode that came mid-playback left the lock
        // screen and a headset without Next for the rest of the episode.
        onPlaybackStateSync?.invoke()
    }

    fun updateChapters(newChapters: List<ChapterRecord>) {
        chapters = newChapters.sortedBy { it.startSec }
    }

    fun updateTrickplay(config: TrickplayRecord?) {
        trickplay = config?.let { TrickplayProvider(it) }
    }

    fun updateTrackMenus(menus: TrackMenusRecord) {
        subtitleMenu = menus.subtitles
        audioMenu = menus.audio
        qualityMenu = menus.quality
    }

    fun updateMetadata(newMetadata: MetadataRecord) {
        metadata = newMetadata
        onMetadataSync?.invoke()
    }

    fun updateEpisodeList(episodes: List<EpisodeListItemRecord>) {
        episodeList = episodes
    }

    // As on iOS: "applied" closes the sheet and resets it, so the next open searches fresh (the track list changed). The
    // remote screen reloads nothing on the phone, and the reload was all that closed it here.
    fun updateSubtitleSearch(state: SubtitleSearchStateRecord) {
        if (state.status != "downloading") downloadingResultId = null
        if (state.status == "applied") {
            closeSubtitleSearch()
            subtitleSearchStatus = "idle"
            subtitleSearchResults = emptyList()
            subtitleSearchError = null
        } else {
            subtitleSearchStatus = state.status
            subtitleSearchResults = state.results
            subtitleSearchError = state.errorMessage
        }
    }

    // MARK: - Auto Hide
    fun toggleControls() {
        if (controlsLocked) {
            if (unlockButtonRevealed) {
                unlockRevealJob?.cancel()
                unlockButtonRevealed = false
            } else {
                revealUnlockButton()
            }
            return
        }
        if (controlsVisible) {
            controlsVisible = false
            autoHideJob?.cancel()
        } else {
            showControls()
        }
    }

    // Only unlocking shows locked controls, not the next episode loading (iOS parity).
    fun showControls() {
        if (controlsLocked) return
        controlsVisible = true
        scheduleAutoHide()
    }

    /**
     * TV: when a focused composable unmounts (skip-segment button, technical
     * info close), Compose focus dies with it and the remote goes dead —
     * the ComposeView keeps view-level focus so keys land in a focus-less
     * tree. Bump this tick to have TvControlsRow re-grab its default focus.
     */
    var tvControlsFocusRestoreTick by mutableStateOf(0)
        private set

    fun restoreTvControlsFocus() {
        showControls()
        tvControlsFocusRestoreTick++
    }

    /**
     * Every control interaction calls this to give the controls their whole delay again. It only runs while nothing
     * is open or held: hiding the controls takes an open menu with them.
     */
    fun scheduleAutoHide() {
        autoHideJob?.cancel()
        // A remote control keeps its controls up: nothing under them to uncover.
        if (!capabilities.autoHide) return
        autoHideJob = scope.launch {
            // Read from the clock: a wait lasts a little longer than asked, and there are many.
            var freeSince = SystemClock.uptimeMillis()
            while (SystemClock.uptimeMillis() - freeSince < PlayerConstants.AUTO_HIDE_DELAY_MS) {
                delay(PlayerConstants.AUTO_HIDE_LOOK_MS)
                // Hidden meanwhile: showing them again starts a new delay.
                if (!controlsVisible) return@launch
                if (!canAutoHide()) freeSince = SystemClock.uptimeMillis()
            }
            controlsVisible = false
        }
    }

    /** The phone's menus open over the controls: see HoldControlsWhile. */
    private var openMenus = 0

    fun menuOpened() {
        openMenus++
    }

    fun menuClosed() {
        openMenus--
        // A menu closed at once can fall between two looks of the delay.
        scheduleAutoHide()
    }

    /** TalkBack reads the controls one by one, which takes longer than the delay. The session answers. */
    var isTalkBackOn: () -> Boolean = { false }

    private val isHoldingSlider: Boolean
        get() = volumeController?.isUserInteracting == true || brightnessController?.isUserInteracting == true

    private fun canAutoHide(): Boolean {
        return isPlaying && !isScrubbing && !isBuffering && !isHoldingSlider && openMenus == 0 &&
            !showSyncPlayQueue && !showEpisodeList && !showTechnicalInfo && !showSubtitleSearch &&
            !showSubtitleScaleOverlay && tvMenuRoute.isEmpty() && !showExitConfirmation && errorMessage == null &&
            !isTalkBackOn()
    }

    private fun revealUnlockButton() {
        unlockButtonRevealed = true
        unlockRevealJob?.cancel()
        unlockRevealJob = scope.launch {
            delay(3000L)
            unlockButtonRevealed = false
        }
    }

    fun revealVolumeSliderTransiently() {
        volumeSliderRevealed = true
        volumeRevealJob?.cancel()
        volumeRevealJob = scope.launch {
            delay(2000L)
            volumeSliderRevealed = false
        }
    }

    fun revealBrightnessSliderTransiently() {
        brightnessSliderRevealed = true
        brightnessRevealJob?.cancel()
        brightnessRevealJob = scope.launch {
            delay(2000L)
            brightnessSliderRevealed = false
        }
    }

    // MARK: - Playback Transport
    fun play() {
        if (syncPlayActive) { syncPlayAction("play"); return }
        playLocal()
    }

    fun playLocal() {
        onLocalTransport?.invoke(true)
        engine?.play()
    }

    fun pause() {
        if (syncPlayActive) { syncPlayAction("pause"); return }
        pauseLocal()
    }

    fun pauseLocal() {
        onLocalTransport?.invoke(false)
        engine?.pause()
    }

    fun togglePlayPause() {
        haptic()
        if (isPlaying) {
            spokenPlaying = false
            pauseAsked = true
            // Named again after what plays on, if the pause is refused.
            settlePlayButtonName()
            pause()
        } else play()
        scheduleAutoHide()
    }

    fun seekTo(positionSec: Double) {
        // Before the group branch: in a group the seek never reaches
        // seekLocal's guard, it goes to everyone on the channel.
        if (isLive) return
        if (syncPlayActive) {
            val target = max(0.0, if (streamDuration > 0) min(positionSec, streamDuration) else positionSec)
            syncPlayAction("seek", mapOf("positionSec" to target))
            scheduleAutoHide()
            return
        }
        seekLocal(positionSec)
    }

    /** A tap on the bar. */
    fun seekToFraction(fraction: Float) {
        if (streamDuration > 0) seekTo(fraction * streamDuration)
    }

    fun seekLocal(positionSec: Double, trackOnly: Boolean = !syncPlayActive) {
        // Every seek ends here: the screen, the remote, a headset, the lock
        // screen, the picture in picture window, a Seek from another device.
        if (isLive) return
        val clamped = max(0.0, if (streamDuration > 0) min(positionSec, streamDuration) else positionSec)
        val requestId = pendingSeekReport.request(clamped)
        if (trackOnly) {
            displayPosition = clamped
            authoritativePosition = clamped
        }
        engine?.seekToTracked(clamped, exact = syncPlayActive, requestId = requestId)
        onPlaybackStateSync?.invoke()
        // Move JS's tracked position with the seek right away rather than on
        // the next time-pos tick: at teardown JS takes the later of its tracked
        // position and authoritativePosition above, so a backward seek has to
        // lower the tracked value first or an exit before that tick reports
        // the pre-seek position. trackingOnly keeps this tick out of the
        // progress reports: it carries the requested target and mpv may still
        // snap to a nearby keyframe, so the report rides the next
        // authoritative tick (didSeek).
        if (trackOnly && !isTearingDown) {
            emit?.invoke("onProgress", mapOf(
                "position" to clamped,
                "duration" to streamDuration,
                "progress" to if (streamDuration > 0) clamped / streamDuration else 0.0,
                "cacheSeconds" to cacheSeconds,
                "trackingOnly" to true
            ))
        }
        scheduleAutoHide()
    }

    fun seekBy(seconds: Double) {
        val target = max(0.0, displayPosition + seconds)
        seekTo(target)
    }

    /** The value the position bar publishes to TalkBack for [position]: a Float, within the length. */
    fun positionBarValue(position: Double): Float =
        position.toFloat().coerceIn(0f, duration.toFloat().coerceAtLeast(0f))

    /** TalkBack's adjustment of the position bar: one skip step toward the value it asks for, as VoiceOver's
     *  adjustable action on iOS, rather than the 5% of the length Compose would derive. [said] is the position the bar
     *  last gave TalkBack. */
    fun adjustPosition(toward: Float, said: Double): Boolean {
        if (streamDuration <= 0) return false
        // Compared as the bar published it: a Float within the length, never the Double it came from.
        val current = positionBarValue(said)
        if (toward == current) return false
        seekBy(if (toward > current) uiOptions.seekForwardSec else -uiOptions.seekBackwardSec)
        return true
    }

    fun flashSeekFeedback() {
        seekFeedbackVisible = true
        seekFeedbackJob?.cancel()
        seekFeedbackJob = scope.launch {
            delay(PlayerConstants.TV_SEEK_FEEDBACK_DURATION_MS)
            seekFeedbackVisible = false
        }
    }

    fun hideSeekFeedback() {
        seekFeedbackJob?.cancel()
        seekFeedbackVisible = false
    }

    fun doubleTapSeek(forward: Boolean) {
        if (!uiOptions.doubleTapToSeekEnabled || isLive) return
        seekWithPill(forward)
    }

    /** Seeks one step and flashes the chrome's pill on that side. The remote artwork's double tap calls it
     *  directly: no setting gates it there, as no single tap shares the artwork with it. */
    fun seekWithPill(forward: Boolean) {
        val delta = if (forward) uiOptions.seekForwardSec else -uiOptions.seekBackwardSec
        seekBy(delta)
        doubleTapSeekForward = forward
        doubleTapFeedbackJob?.cancel()
        doubleTapFeedbackJob = scope.launch {
            delay(700L)
            doubleTapSeekForward = null
        }
    }

    /**
     * Whether the speed menu is offered. A group plays at one speed, and a
     * live stream plays as it airs: faster drains what is buffered.
     */
    val canChangeSpeed: Boolean get() = !syncPlayActive && !isLive

    @JvmName("applySpeed")
    fun setSpeed(newSpeed: Double) {
        // Before SyncPlay's own rule: an engine that cannot change speed gets no speed at all.
        if (!capabilities.speed) return
        // Not told to JS: the speed the viewer saved stays theirs.
        if (!canChangeSpeed) { forceNormalSpeed(); return }
        // A speed picked during a hold-to-speed replaces the hold.
        isHoldSpeedActive = false
        speedBeforeHold = null
        speed = newSpeed
        engine?.setSpeed(newSpeed)
        emit?.invoke("onSpeedChange", mapOf("speed" to newSpeed))
        anchorOnEngineClock()
        onPlaybackStateSync?.invoke()
        scheduleAutoHide()
    }

    fun startHoldSpeed() {
        if (!capabilities.speed || !canChangeSpeed || !uiOptions.holdToSpeedEnabled || isHoldSpeedActive || isScrubbing) return
        haptic()
        speedBeforeHold = speed
        isHoldSpeedActive = true
        engine?.setSpeed(uiOptions.holdToSpeedRate)
        anchorOnEngineClock()
        onPlaybackStateSync?.invoke()
    }

    fun stopHoldSpeed() {
        if (!isHoldSpeedActive) return
        isHoldSpeedActive = false
        val original = speedBeforeHold ?: 1.0
        speedBeforeHold = null
        engine?.setSpeed(original)
        anchorOnEngineClock()
        onPlaybackStateSync?.invoke()
    }

    /**
     * Moves the position onto the engine's latest clock before a rate change is
     * published: position ticks arrive once a second, and session followers
     * extrapolate from the published position at the published rate.
     */
    private fun anchorOnEngineClock() {
        // Only mpv's cached clock follows every frame and every seek target;
        // ExoPlayerEngine's is a 1 s poll that a seek does not update, and
        // anchoring on it would move the position back, before a recent seek.
        if (!isMpvEngine || !hasAuthoritativePosition || isScrubbing) return
        val clock = engine?.currentPosition?.takeIf { it.isFinite() && it >= 0 } ?: return
        authoritativePosition = clock
        displayPosition = clock
    }

    // MARK: - Scrubbing (Phone Touch)
    /** The item the drag started on. A remote target plays on through the drag and may move to its next item. */
    private var scrubItemId: String? = null

    /**
     * A position dragged to belongs to the item it was dragged on: once the target has moved from it to another, it
     * seeks nothing. An item unknown at either end (the target still loading) is no move.
     */
    private fun scrubbedSameItem(): Boolean {
        val now = engine?.currentItemId
        return scrubItemId == null || now == null || now == scrubItemId
    }

    /** Seeks to the position dragged to or, once the target left the item, puts the bar back on its position. */
    private fun releaseScrub(target: Double) {
        if (scrubbedSameItem()) seekTo(target) else displayPosition = authoritativePosition
    }

    fun startScrubbing() {
        // Only the server's length yet: nothing to seek. A remote engine guards its own seeks, and its screen closes
        // on a drag down that scrubs nothing.
        if (rendering != null && streamDuration <= 0 && duration > 0) {
            wasPlayingBeforeScrub = false
            return
        }
        // A remote target keeps playing through the drag: pausing it would stall its stream for nothing.
        wasPlayingBeforeScrub = isPlaying && capabilities.pausesWhileScrubbing
        if (wasPlayingBeforeScrub && !syncPlayActive) engine?.pause()
        scrubItemId = engine?.currentItemId
        isScrubbing = true
        scrubPosition = displayPosition
        scheduleAutoHide()
    }

    fun updateScrub(targetPosition: Double) {
        if (!isScrubbing) return
        val clamped = max(0.0, targetPosition)
        scrubPosition = clamped
        if (!syncPlayActive) displayPosition = clamped
        scheduleAutoHide()
    }

    fun finishScrubbing(targetPosition: Double) {
        // Not scrubbing: a drag startScrubbing refused, or one a new stream took away. It seeks nothing, but the film
        // it paused plays on.
        if (isScrubbing) {
            isScrubbing = false
            releaseScrub(max(0.0, targetPosition))
        }
        if (wasPlayingBeforeScrub && !syncPlayActive) {
            engine?.play()
        }
        wasPlayingBeforeScrub = false
        scheduleAutoHide()
    }

    /**
     * The end of a drag on the bar, ended or cancelled. A bar the TV's state disabled mid-drag (it reconnects) takes
     * the drag away: nothing is sought, and the bar goes back to where the playback is.
     */
    fun endScrubDrag(seeks: Boolean) {
        // With no scrub left there is nothing to put back: finishScrubbing seeks nothing then.
        if (seeks || !isScrubbing) {
            finishScrubbing(scrubPosition)
            return
        }
        displayPosition = authoritativePosition
        cancelScrub()
    }

    // MARK: - Scrubbing (TV Remote Armed Scrub)
    fun beginScrub() {
        if (isScrubbing) return
        wasPlayingBeforeScrub = isPlaying && capabilities.pausesWhileScrubbing
        if (wasPlayingBeforeScrub && !syncPlayActive) engine?.pause()
        scrubItemId = engine?.currentItemId
        isScrubbing = true
        scrubPosition = displayPosition
        autoHideJob?.cancel()
    }

    fun nudgeScrub(deltaSec: Double) {
        val maxDuration = if (duration > 0) duration else Double.MAX_VALUE
        val newPos = (scrubPosition + deltaSec).coerceIn(0.0, maxDuration)
        scrubPosition = newPos
    }

    fun commitScrub() {
        if (!isScrubbing) return
        val target = scrubPosition
        isScrubbing = false
        releaseScrub(target)
        if (wasPlayingBeforeScrub && !syncPlayActive) {
            engine?.play()
        }
        scheduleAutoHide()
    }

    fun commitScrubAndPlay() {
        if (!isScrubbing) return
        val target = scrubPosition
        isScrubbing = false
        releaseScrub(target)
        play()
        scheduleAutoHide()
    }

    fun cancelScrub() {
        if (!isScrubbing) return
        isScrubbing = false
        if (wasPlayingBeforeScrub && !syncPlayActive) {
            engine?.play()
        }
        scheduleAutoHide()
    }

    // MARK: - Chapters
    fun currentChapterIndex(): Int {
        if (chapters.isEmpty()) return -1
        val pos = if (isScrubbing) scrubPosition else displayPosition
        for (i in chapters.indices.reversed()) {
            if (pos >= chapters[i].startSec) {
                return i
            }
        }
        return -1
    }

    fun chapterName(at: Double = displayPosition): String? {
        if (chapters.isEmpty()) return null
        for (i in chapters.indices.reversed()) {
            if (at >= chapters[i].startSec) {
                return chapters[i].name ?: "${i + 1}"
            }
        }
        return null
    }

    fun goToNextChapter() {
        val currentIndex = currentChapterIndex()
        val nextIndex = currentIndex + 1
        if (nextIndex in chapters.indices) {
            seekTo(chapters[nextIndex].startSec)
        }
    }

    fun goToPreviousChapter() {
        val currentIndex = currentChapterIndex()
        if (currentIndex < 0) return
        val currentChapter = chapters[currentIndex]
        val timeInChapter = displayPosition - currentChapter.startSec
        if (timeInChapter > PlayerConstants.CHAPTER_RESTART_THRESHOLD_SEC || currentIndex == 0) {
            seekTo(currentChapter.startSec)
        } else {
            val prevIndex = currentIndex - 1
            if (prevIndex in chapters.indices) {
                seekTo(chapters[prevIndex].startSec)
            }
        }
    }

    // MARK: - Video Zoom & Track Controls
    fun toggleZoomToFill() {
        if (!capabilities.zoom) return
        haptic()
        isZoomedToFill = !isZoomedToFill
        applyZoomState()
        onVideoGeometrySync?.invoke()
        scheduleAutoHide()
    }

    fun applyZoomState() {
        rendering?.setZoomedToFill(isZoomedToFill)
    }

    /**
     * What the technical info overlay shows: empty for an engine without a screen. Read off the caller's thread: the
     * overlay asks every second from the main one, and a slow mpv takes seconds to answer.
     */
    suspend fun technicalInfo(): Map<String, Any> = withContext(Dispatchers.IO) { technicalInfoOf(engine) }

    /** The panel's line on the quality, finished in JS: what Auto asked the server for this stream. */
    var autoQuality by mutableStateOf<String?>(null)
        private set

    /** The panel's lines when JS writes them (capabilities.technicalInfoFromJs): what the TV plays. */
    var technicalLines by mutableStateOf<List<Pair<String, String>>>(emptyList())

    /**
     * The panel opened or closed: JS writes its lines while it is open, from the first. Emptied both ways: lines JS
     * sent before it heard of a close land on the closed panel.
     */
    fun technicalInfoShown(shown: Boolean) {
        if (!capabilities.technicalInfoFromJs) return
        technicalLines = emptyList()
        emit?.invoke(if (shown) "onTechnicalInfoRequested" else "onTechnicalInfoClosed", emptyMap())
    }

    fun updateSubtitleGeometry(width: Int, height: Int) {
        subtitleSurfaceWidth = width
        subtitleSurfaceHeight = height
        applySubtitleGeometry()
    }

    fun applySubtitleGeometry() {
        subtitleMarginY?.let { margin ->
            rendering?.setSubtitleMarginY(margin)
        }
        rendering?.setSubtitleScale(
            if (isMpvEngine) {
                calculateSubtitleScale(
                    baseScale = subtitleScale,
                    multiplier = subtitleScaleMultiplier,
                    videoWidth = subtitleVideoWidth,
                    videoHeight = subtitleVideoHeight,
                    surfaceWidth = subtitleSurfaceWidth,
                    surfaceHeight = subtitleSurfaceHeight
                )
            } else {
                // Media3 text is already relative to the viewport.
                subtitleScale * subtitleScaleMultiplier
            }
        )
    }

    @JvmName("applySubtitleScale")
    fun setSubtitleScale(scale: Double) {
        if (subtitleScaleLocked) return
        subtitleScale = scale.coerceIn(0.1, 3.0)
        applySubtitleGeometry()
        emit?.invoke("onSubtitleScaleChange", mapOf("scale" to subtitleScale))
        scheduleAutoHide()
    }

    @JvmName("applySubtitleDelay")
    fun setSubtitleDelay(seconds: Double) {
        subtitleDelay = seconds
        rendering?.setSubtitleDelay(seconds)
        scheduleAutoHide()
    }

    @JvmName("applyAudioDelay")
    fun setAudioDelay(seconds: Double) {
        audioDelay = seconds
        engine?.setAudioDelay(seconds)
        scheduleAutoHide()
    }

    @JvmName("applyVolumeBoost")
    fun setVolumeBoost(percent: Int) {
        volumeBoostPercent = percent
        engine?.setVolumeBoost(percent)
        scheduleAutoHide()
    }

    fun toggleDialogueBoost() {
        dialogueBoostEnabled = !dialogueBoostEnabled
        engine?.setDialogueBoost(dialogueBoostEnabled)
        scheduleAutoHide()
    }

    fun toggleMonoAudio() {
        monoAudioEnabled = !monoAudioEnabled
        engine?.setMonoDownmix(monoAudioEnabled)
        scheduleAutoHide()
    }

    fun selectSubtitle(item: TrackMenuItemRecord) {
        if (!trackChoicesEnabled) return
        haptic()
        emit?.invoke("onTrackSelectionRequested", mapOf(
            "kind" to "subtitle",
            "jellyfinIndex" to item.jellyfinIndex,
            "positionSec" to displayPosition
        ))
        if (!item.requiresReload) {
            subtitleMenu = subtitleMenu.map { it.copy(selected = (it.jellyfinIndex == item.jellyfinIndex)) }
        }
        scheduleAutoHide()
    }

    fun selectAudio(item: TrackMenuItemRecord) {
        if (!trackChoicesEnabled) return
        haptic()
        emit?.invoke("onTrackSelectionRequested", mapOf(
            "kind" to "audio",
            "jellyfinIndex" to item.jellyfinIndex,
            "positionSec" to displayPosition
        ))
        if (!item.requiresReload) {
            audioMenu = audioMenu.map { it.copy(selected = (it.jellyfinIndex == item.jellyfinIndex)) }
        }
        scheduleAutoHide()
    }

    fun selectQuality(item: TrackMenuItemRecord) {
        haptic()
        emit?.invoke("onQualitySelected", mapOf(
            "bitrateValue" to item.jellyfinIndex,
            "positionSec" to displayPosition
        ))
        scheduleAutoHide()
    }

    // MARK: - Who is on screen
    internal fun nameOnScreenPeople(model: OnScreenPeopleModel) {
        model.position = { sessionPosition }
        // While a film opens or seeks the position is already where it goes, and the picture still where it was.
        model.isSettled = {
            isReadyToSeek && !isBuffering && !isScrubbing && !isPipActive && !pendingSeekReport.isPending && !isTearingDown
        }
        onScreenPeople = model
        updateOnScreenPeople()
    }

    fun toggleOnScreenPeople() {
        onScreenPeople?.toggle()
        scheduleAutoHide()
    }

    private fun updateOnScreenPeople() {
        onScreenPeople?.setControlsShown(controlsVisible && !isScrubbing && !isTearingDown)
    }

    // MARK: - Lock Controls & Rotation
    fun lockControls() {
        controlsLocked = true
        controlsVisible = false
        revealUnlockButton()
    }

    fun unlockControls() {
        controlsLocked = false
        unlockButtonRevealed = false
        showControls()
    }

    fun requestRotate() {
        onRotateRequested?.invoke()
        scheduleAutoHide()
    }

    fun close() {
        onDismissRequested?.invoke("closeButton")
    }

    // The error card's Close, under its own reason (iOS parity).
    fun dismissError() {
        onDismissRequested?.invoke("error")
    }

    // MARK: - Sleep Timer
    fun setSleepTimer(minutes: Int) {
        // Remote: a sleeping phone could not stop the TV, so the timer is not offered.
        if (syncPlayActive || !capabilities.sleepTimer) return
        sleepTimerMinutes = minutes
        val deadline = System.currentTimeMillis() + (minutes * 60 * 1000L)
        sleepTimerEndDate = deadline
        sleepTimerJob?.cancel()
        sleepTimerJob = scope.launch {
            delay(minutes * 60 * 1000L)
            onDismissRequested?.invoke("programmatic")
        }
        scheduleAutoHide()
    }

    fun cancelSleepTimer() {
        sleepTimerMinutes = null
        sleepTimerEndDate = null
        sleepTimerJob?.cancel()
        scheduleAutoHide()
    }

    // MARK: - Segments & Countdown
    private fun checkSegmentsAndCountdown(pos: Double) {
        if (syncPlayActive) return
        // The list arrives in priority order (Commercial > Recap > Intro >
        // Preview > Outro), so the first match is the one to act on.
        val matched = segments.firstOrNull { pos >= it.startSec && pos < it.endSec }
        activeSegment = matched

        // Auto-skip, mirroring the JS and iOS drivers: one segment at a time,
        // once per segment, and only once playback has been stable for a moment
        // AND the renderer reports it can seek, so the seek lands on a timeline
        // the source can actually serve — a transcode can still be catching up
        // when the fixed delay alone would already have elapsed.
        if (isPlaying && isReadyToSeek && !isBuffering && !isScrubbing) {
            if (autoSkipStableSince == null) autoSkipStableSince = SystemClock.elapsedRealtime()
        } else {
            autoSkipStableSince = null
        }
        val armed = autoSkipStableSince?.let {
            SystemClock.elapsedRealtime() - it >= AUTO_SKIP_ARM_DELAY_MS
        } ?: false

        if (armed && matched != null && matched.skipMode == "auto") {
            val id = "${matched.type}:${matched.startSec}-${matched.endSec}"
            if (autoSkippedSegmentIds.add(id)) {
                skip(matched, automatic = true)
                return
            }
        }

        // Next episode countdown; a remote target moves on by itself.
        if (!capabilities.nextEpisodeCountdown) return
        val next = nextEpisode ?: return
        if (countdownCanceled || countdownFired) return

        val remaining = streamDuration - pos
        val countdownSecs = next.countdownSeconds
        val shouldArm = countdownSecs > 0 && remaining <= countdownSecs && remaining > 0

        if (shouldArm) {
            if (countdownRemaining == null) {
                startCountdown(remaining)
            }
        }
    }

    private fun startCountdown(initialSecs: Double) {
        countdownRemaining = initialSecs
        countdownJob?.cancel()
        countdownJob = scope.launch {
            var rem = initialSecs
            // The countdown must survive a pause: only tick while playing,
            // but keep the loop alive so it resumes when playback does.
            while (rem > 0) {
                delay(500L)
                if (isPlaying) {
                    rem -= 0.5
                    countdownRemaining = max(0.0, rem)
                    if (rem <= 0.0) {
                        fireNextEpisode(reason = "countdown")
                        break
                    }
                }
            }
        }
    }

    fun skipActiveSegment() {
        val segment = activeSegment ?: return
        haptic()
        skip(segment, automatic = false)
    }

    private fun skip(segment: MediaSegmentRecord, automatic: Boolean) {
        // Do NOT disarm the countdown for an outro skip. Seeking lands short of
        // the file end so the natural EOF flow can still autoplay the next
        // episode; disarming would make onPlaybackEnded() fall through to a
        // dismiss instead. fireNextEpisode() is idempotent, so the short
        // countdown that arms over the final seconds cannot fire a duplicate.

        // The reported end of an outro sometimes overshoots the file. Land two
        // seconds short so the natural end-of-video flow still runs, and do
        // nothing at all when that target is already behind the playhead, which
        // would otherwise rewind.
        var target = segment.endSec
        if (segment.type == "Outro" && streamDuration > 0 && target >= streamDuration) {
            target = max(0.0, streamDuration - 2.0)
            if (target <= displayPosition) return
        }

        seekTo(target)

        // An automatic skip is otherwise silent and reads as the video jumping
        // on its own. A manual one needs no notice: the user just tapped for it.
        if (automatic) showSkippedNotice(segment.type)
    }

    /** Pill label for a segment type. */
    fun skipLabel(type: String): String = segmentSkipLabel(type, strings)

    /**
     * "… skipped" notice for a segment type. Whole sentences rather than a
     * template: the agreement follows the noun, so only the translator can
     * write them.
     */
    private fun skippedNoticeText(type: String): String = when (type) {
        "Outro" -> strings.get("segmentSkippedOutro", "Credits skipped")
        "Recap" -> strings.get("segmentSkippedRecap", "Recap skipped")
        "Commercial" -> strings.get("segmentSkippedCommercial", "Commercial skipped")
        "Preview" -> strings.get("segmentSkippedPreview", "Preview skipped")
        else -> strings.get("segmentSkippedIntro", "Intro skipped")
    }

    private fun showSkippedNotice(type: String) {
        showNotice(skippedNoticeText(type))
    }

    /**
     * Transient one-line explanation, on the same surface as the "… skipped"
     * notice. Pushed from JS for anything the coordinator decides, such as the
     * automatic subtitles switching on while muted.
     */
    fun showNotice(text: String) {
        skippedSegmentNotice = text
        noticeJob?.cancel()
        noticeJob = scope.launch {
            delay(SKIPPED_NOTICE_MS)
            skippedSegmentNotice = null
        }
    }

    /**
     * Kill the countdown for good before an episode change: cancelCountdown()
     * alone leaves countdownCanceled false, so checkSegmentsAndCountdown can
     * re-arm it while the next episode is still loading and fire a second
     * advance.
     */
    fun disarmCountdownForEpisodeChange() {
        countdownCanceled = true
        cancelCountdown()
        countdownRemaining = null
    }

    fun playNextEpisode() {
        if (syncPlayActive) { if (syncPlay?.hasNext == true) syncPlayAction("next"); return }
        haptic()
        disarmCountdownForEpisodeChange()
        fireNextEpisode(reason = "userTap")
    }

    fun playNextEpisodeNow() {
        if (syncPlayActive) { if (syncPlay?.hasNext == true) syncPlayAction("next"); return }
        haptic()
        disarmCountdownForEpisodeChange()
        fireNextEpisode(reason = "userTap")
    }

    fun playPreviousEpisode() {
        if (syncPlayActive) { if (syncPlay?.hasPrevious == true) syncPlayAction("previous"); return }
        haptic()
        disarmCountdownForEpisodeChange()
        emit?.invoke("onPreviousEpisodeRequested", mapOf(
            "positionSec" to displayPosition
        ))
    }

    fun cancelNextEpisodeCountdown() {
        haptic()
        countdownCanceled = true
        cancelCountdown()
        countdownRemaining = null
    }

    private fun cancelCountdown() {
        countdownJob?.cancel()
        countdownJob = null
    }

    private fun fireNextEpisode(reason: String) {
        if (syncPlayActive) return
        // Idempotent: the countdown tick and the EOF handler can both reach
        // here for the same transition. Emit onNextEpisodeRequested only once.
        if (countdownFired) return
        countdownFired = true
        countdownRemaining = null
        emit?.invoke("onNextEpisodeRequested", mapOf(
            "reason" to reason,
            "positionSec" to displayPosition
        ))
    }

    /** JS refuses the next episode until the first stream loads: one asked for before that can be asked for again. */
    fun rearmNextEpisode() {
        countdownFired = false
        countdownCanceled = false
    }

    fun continueWatchingFromStillWatching() {
        showStillWatching = false
        fireNextEpisode(reason = "userTap")
    }

    // MARK: - TV Menus
    fun openTvMenu(screen: TvMenuScreen) {
        if (syncPlayActive && screen == TvMenuScreen.SPEED) return
        tvMenuRoute = listOf(screen)
    }

    fun pushTvMenu(screen: TvMenuScreen) {
        tvMenuRoute = tvMenuRoute + screen
    }

    fun popTvMenu(): Boolean {
        if (tvMenuRoute.isNotEmpty()) {
            tvMenuRoute = tvMenuRoute.dropLast(1)
            if (tvMenuRoute.isEmpty()) scheduleAutoHide()
            return true
        }
        return false
    }

    fun closeTvMenu() {
        tvMenuRoute = emptyList()
        scheduleAutoHide()
    }

    // MARK: - Exit Confirmation
    fun requestExitConfirmation() {
        cancelCountdown()
        if (!uiOptions.confirmExitEnabled) {
            confirmExit()
            return
        }
        showExitConfirmation = true
    }

    fun dismissExitConfirmation() {
        showExitConfirmation = false
    }

    fun confirmExit() {
        showExitConfirmation = false
        onDismissRequested?.invoke("closeButton")
    }

    // MARK: - Remote previous and next

    /**
     * Previous and next on a remote screen, from the episode list: the receiver's queue ends where the bounded list
     * does. A list that is not a series has no episode list, and moves inside the receiver's queue.
     */
    val remoteNeighbours: EpisodeNeighbours
        get() {
            if (episodeList.isNotEmpty()) {
                return EpisodeNeighbours.of(episodeList.map { it.itemId }, episodeList.firstOrNull { it.isCurrent }?.itemId)
            }
            val remote = engine as? RemoteEngine ?: return EpisodeNeighbours(hasPrevious = false, hasNext = false)
            val index = remote.playingIndex
            return EpisodeNeighbours(hasPrevious = index > 0, hasNext = index in 0 until remote.queueItemIds.size - 1)
        }

    /** Restarts the episode on the engine past the first seconds or on the first one, else asks JS for the one before. */
    fun remotePrevious() {
        haptic()
        when (previousAction(displayPosition, remoteNeighbours.hasPrevious)) {
            PreviousAction.RESTART -> seekTo(0.0)
            PreviousAction.PREVIOUS_ITEM -> emit?.invoke("onPreviousEpisodeRequested", mapOf("positionSec" to displayPosition))
        }
    }

    /** JS sends the episode after the one the TV plays, with its own bounded list. */
    fun remoteNext() {
        haptic()
        emit?.invoke("onNextEpisodeRequested", mapOf("reason" to "userTap", "positionSec" to displayPosition))
    }

    // MARK: - Episode List & Subtitle Search
    fun selectEpisode(itemId: String) {
        haptic()
        disarmCountdownForEpisodeChange()
        emit?.invoke("onEpisodeSelected", mapOf(
            "itemId" to itemId,
            "positionSec" to displayPosition
        ))
        showEpisodeList = false
    }

    fun openSubtitleSearch() {
        showSubtitleSearch = true
        searchSubtitles(subtitleSearchLanguage)
        scheduleAutoHide()
    }

    fun closeSubtitleSearch() {
        showSubtitleSearch = false
        scheduleAutoHide()
    }

    fun searchSubtitles(language: String) {
        if (downloadingResultId != null) return
        subtitleSearchLanguage = language
        subtitleSearchStatus = "searching"
        emit?.invoke("onSubtitleSearchRequested", mapOf("language" to language))
    }

    fun downloadSubtitle(resultId: String) {
        if (downloadingResultId != null) return
        downloadingResultId = resultId
        subtitleSearchError = null
        subtitleSearchStatus = "downloading"
        emit?.invoke("onSubtitleDownloadRequested", mapOf(
            "resultId" to resultId,
            "positionSec" to displayPosition
        ))
    }

    fun haptic() {
        if (uiOptions.hapticsEnabled) {
            onHapticRequested?.invoke()
        }
    }

    fun willTeardown() {
        isTearingDown = true
        onScreenPeople?.stop()
        onScreenPeople = null
        unfollowCast?.invoke()
        unfollowCast = null
        onOutputSheetRequested = null
        cancelSyncPlayCommands()
        autoHideJob?.cancel()
        countdownJob?.cancel()
        volumeRevealJob?.cancel()
        brightnessRevealJob?.cancel()
        unlockRevealJob?.cancel()
        doubleTapFeedbackJob?.cancel()
        sleepTimerJob?.cancel()
        seekFeedbackJob?.cancel()
        scope.cancel()
    }

    // MARK: - MPVLayerRenderer.Delegate Implementation

    override fun onPositionChanged(position: Double, duration: Double, cacheSeconds: Double) {
        reportPosition(position, duration, cacheSeconds, requestId = null)
    }

    override fun onSeekCompleted(requestId: Long, position: Double, duration: Double, cacheSeconds: Double) {
        if (!pendingSeekReport.acceptCompletion(requestId, position)) return
        reportPosition(position, duration, cacheSeconds, requestId)
        // seekLocal published the requested target; the decoder landed here
        // (mpv seeks to a keyframe), often within the drift republish's threshold.
        if (!isTearingDown) onPlaybackStateSync?.invoke()
    }

    private fun reportPosition(position: Double, duration: Double, cacheSeconds: Double, requestId: Long?) {
        // renderer.stop() zeroes its cached position, and a tick posted to the
        // main handler before that runs still delivers those zeroed fields
        // afterwards — emitting it would hand JS position 0 while teardown is
        // still awaiting its stop report, which is the bug this whole path
        // exists to prevent.
        if (isTearingDown) return
        authoritativePosition = position
        // mpv gives as a live stream's duration how far it has read, which
        // grows with every tick: each new value republished the session's
        // metadata and the notification, some 25 times a second. A live
        // stream has no length, so it keeps the 0 of an unknown one.
        val length = if (isLive) 0.0 else duration
        // ExoPlayer ticks while it opens, with no length: the server's stays up until the stream gives one.
        if (length > 0) openingDuration = 0.0
        if (streamDuration != length) {
            streamDuration = length
            onMetadataSync?.invoke()
        }
        this.cacheSeconds = cacheSeconds
        hasAuthoritativePosition = true

        if (!isScrubbing) {
            displayPosition = position
        }
        onPositionSync?.invoke()

        val didSeek = requestId != null

        emit?.invoke("onProgress", mapOf(
            "position" to position,
            "duration" to length,
            "progress" to if (length > 0) (position / length) else 0.0,
            "cacheSeconds" to cacheSeconds,
            "didSeek" to didSeek
        ))

        // After the emit: an auto-skip fired from here seeks, and its tick has
        // to follow this one, or this pre-skip position consumes the skip's
        // seek report and the tick that lands at the segment end goes
        // unreported until the next interval.
        if (!isScrubbing) {
            checkSegmentsAndCountdown(position)
        }
    }

    override fun onPauseChanged(isPaused: Boolean) {
        if (isTearingDown) return
        val playing = !isPaused
        isPlaying = playing
        namePlayButton(playing)
        if (playing) {
            Choreographer.getInstance().postFrameCallback(frameCallback)
            scheduleAutoHide()
        } else {
            autoHideJob?.cancel()
            onScreenPeople?.lookNow()
        }
        onPlaybackStateSync?.invoke()
        emit?.invoke("onPlaybackStateChange", mapOf(
            "isPaused" to isPaused,
            "isPlaying" to playing,
            "isLoading" to isBuffering,
            "isReadyToSeek" to isReadyToSeek
        ))
    }

    override fun onLoadingChanged(isLoading: Boolean) {
        if (isTearingDown) return
        isBuffering = isLoading
        onPlaybackStateSync?.invoke()
        emit?.invoke("onPlaybackStateChange", mapOf(
            "isPaused" to !isPlaying,
            "isPlaying" to isPlaying,
            "isLoading" to isLoading,
            "isReadyToSeek" to isReadyToSeek
        ))
    }

    override fun onReadyToSeek() {
        if (isTearingDown) return
        isReadyToSeek = true
        pendingSeekReport.settle()
        onPlaybackStateSync?.invoke()
        emit?.invoke("onPlaybackStateChange", mapOf(
            "isPaused" to !isPlaying,
            "isPlaying" to isPlaying,
            "isLoading" to isBuffering,
            "isReadyToSeek" to true
        ))
    }

    override fun onTracksReady() {
        // A swap's FILE_LOADED can post this after willTeardown(); letting it
        // through would run the auto-subtitle path against a closed player.
        if (isTearingDown) return
        emit?.invoke("onTracksReady", emptyMap())
    }

    override fun onError(message: String) {
        if (isTearingDown) return
        // mpv's own errors are texts of the renderer, in English, for JS and the log. Media3's say
        // more than a translation of ours would.
        val isRendererText = message == MPVLayerRenderer.LOAD_FAILED_ERROR ||
            message.startsWith(MPVLayerRenderer.START_FAILED_ERROR)
        errorMessage = if (isRendererText) strings.get("playbackFailed", message) else message
        emit?.invoke("onError", mapOf("error" to message))
    }

    override fun onVideoDimensionsChanged(width: Int, height: Int) {
        Log.i(TAG, "Video dimensions changed: ${width}x${height}")
        decoderVideoWidth = width
        decoderVideoHeight = height
        subtitleVideoWidth = width
        subtitleVideoHeight = height
        applySubtitleGeometry()
        onVideoGeometrySync?.invoke()
    }

    override fun onChaptersChanged(chapters: List<Map<String, Any>>) {
        this.chapters = chapters.map {
            ChapterRecord().apply {
                name = it["name"] as? String
                startSec = (it["startSec"] as? Double) ?: 0.0
            }
        }.sortedBy { it.startSec }
    }

    override fun onHDRModeDetected(isHdr: Boolean, fps: Double) {
        onHDRModeDetected?.invoke(isHdr, fps)
    }

    override fun onPlaybackEnded() {
        if (isTearingDown) return
        if (syncPlayActive) {
            syncPlayAction("ended")
            return
        }
        // What follows a remote end is the remote screen's to decide, from the state of the TV (RemoteScreenModel).
        if (!capabilities.nextEpisodeCountdown) return
        val next = nextEpisode
        if (next != null && capabilities.nextEpisodeCountdown && next.countdownSeconds > 0 && !countdownCanceled) {
            cancelCountdown()
            fireNextEpisode(reason = "countdown")
        } else if (next?.stillWatchingRequired == true && capabilities.nextEpisodeCountdown) {
            isPlaying = false
            namePlayButton(playing = false)
            showStillWatching = true
            // The media session and its locks follow the play state.
            onPlaybackStateSync?.invoke()
            // JS too: it holds the inactivity sign-out while a video plays. mpv pauses itself at
            // the end of a file and says so, ExoPlayer does not.
            emit?.invoke("onPlaybackStateChange", mapOf("isPaused" to true, "isPlaying" to false))
        } else {
            emit?.invoke("onPlaybackEnded", mapOf("positionSec" to displayPosition))
            onDismissRequested?.invoke("playbackEnded")
        }
    }

    private fun TrackMenuItemRecord.copy(selected: Boolean): TrackMenuItemRecord {
        val orig = this
        return TrackMenuItemRecord().apply {
            label = orig.label
            detail = orig.detail
            jellyfinIndex = orig.jellyfinIndex
            this.selected = selected
            requiresReload = orig.requiresReload
        }
    }
}
