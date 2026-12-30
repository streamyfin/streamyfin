@file:OptIn(androidx.media3.common.util.UnstableApi::class)

package expo.modules.mpvplayer.nativeplayer.engine

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.Surface
import android.view.SurfaceView
import android.view.View
import android.widget.FrameLayout
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.ColorInfo
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.text.Cue
import androidx.media3.common.text.CueGroup
import androidx.media3.common.VideoSize
import androidx.media3.decoder.ffmpeg.FfmpegLibrary
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DecoderReuseEvaluation
import androidx.media3.exoplayer.ExoPlaybackException
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.audio.AudioCapabilities
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.LoadEventInfo
import androidx.media3.exoplayer.source.MediaLoadData
import androidx.media3.datasource.DefaultDataSource
import java.io.File
import java.io.IOException
import java.lang.ref.WeakReference
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.ceil
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.SubtitleView
import expo.modules.mpvplayer.DeviceKind
import expo.modules.mpvplayer.redactStreamUrls
import expo.modules.mpvplayer.MpvPauseReport
import expo.modules.mpvplayer.nativeplayer.MpvOwnership
import expo.modules.networksession.UpgradeRedirectDataSource
import kotlin.math.roundToInt

/**
 * Media3/ExoPlayer implementation of [PlayerEngine] for the native chrome.
 *
 * The engine logic mirrors the JS-route ExoPlayerView (modules/exoplayer-player):
 * same Dolby passthrough probe, same mpv-cache→LoadControl mapping, same
 * 1-based-per-kind track id scheme, same side-loaded subtitle id stamping, and
 * the same mpv-matched 1.5x subtitle size baseline. Differences are the
 * hosting model: the session owns the SurfaceView (the engine resizes it for
 * zoom), subtitles render into the engine-owned [subtitleOverlay] stacked
 * between the video surface and the ComposeView, and callbacks drive the
 * shared [PlayerEngine.Delegate] instead of JS events.
 *
 * Threading: the chrome's module layer reads track lists and technical info
 * on a background HandlerThread, and some setters arrive off-main. Media3's
 * Player throws on off-looper access, so every player-touching method posts
 * to the main handler and the getters return main-thread-maintained
 * snapshots.
 */
class ExoPlayerEngine(private val context: Context) : PlayerEngine {

    companion object {
        private const val TAG = "ExoPlayerEngine"
        private const val PROGRESS_INTERVAL_MS = 1000L

        // Prefix stamped into Format.id of side-loaded subtitle tracks so
        // getSubtitleTracks() can report the source URL the JS resolver
        // matches against (mirrors mpv's external-filename field).
        private const val SIDELOAD_ID_PREFIX = "sideload:"

        // Excludes the platform's DTS decoders from the MediaCodec decode
        // path for the DTS formats FFmpeg decodes, handing them to the FFmpeg
        // renderer instead — see ensurePlayer for why, and
        // dtsAwareDecoderInfos for the formats that stay. DTS passthrough
        // never consults this selector.
        private val dtsExcludingMediaCodecSelector =
            MediaCodecSelector { mimeType, requiresSecureDecoder, requiresTunnelingDecoder ->
                dtsAwareDecoderInfos(mimeType, FfmpegLibrary::supportsFormat) { mime ->
                    MediaCodecSelector.DEFAULT.getDecoderInfos(
                        mime,
                        requiresSecureDecoder,
                        requiresTunnelingDecoder,
                    )
                }
            }

        // Only steer DTS away from MediaCodec when the FFmpeg audio renderer
        // is in the binary — without it the DTS track would have no renderer
        // at all. Same class discovery DefaultRenderersFactory itself uses.
        private val hasFfmpegAudioRenderer: Boolean by lazy {
            runCatching {
                Class.forName("androidx.media3.decoder.ffmpeg.FfmpegAudioRenderer")
            }.isSuccess
        }

        // LoadControl: a BOUND byte pool. 2026-11-05, a ~100+ Mbps Dolby
        // Vision remux filled the 256 MB Java heap with the allocator's
        // 64 KiB segments — ~19 MB/s of live heap at playback start, 235 MB
        // of LOS freed on player release; the loader OOM'd into
        // ERROR_CODE_IO_UNSPECIFIED, and on another run an unrelated React
        // Native thread OOM'd inside WebView's cookie manager and killed the
        // process. Under the previous min == max = 10s with no byte target,
        // total allocator memory was ≈ bitrate × 20s — anything ≳100 Mbps
        // needs more heap than the box has. The pool must stay well under
        // the 256 MB heap: the allocator shares it with React Native. Full
        // recipe and history in
        // .claude/learned-facts/exoplayer-loadcontrol-time-not-bytes.md.
        //
        // ⚠ TWIN: modules/exoplayer-player/.../ExoPlayerView.kt carries the
        // same mapping for the JS-route view — these were duplicated, not
        // shared, because the Kotlin modules are independent. Keep them in
        // lockstep; this divergence is how the bug survived in one engine
        // after being fixed in the other.
        private const val MIN_BUFFER_MS = 5_000
        private const val MAX_BUFFER_MS = 30_000
        private const val BUFFER_FOR_PLAYBACK_MS = 2_500
        private const val BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS = 5_000
        // Back-buffer retention is time-gated only — the byte target does NOT
        // cap it — so on a fast file every retained back-second costs
        // bitrate/8 MB of heap: 10s held ~120-190 MB on the ~100-150 Mbps
        // remux above. 3s keeps the worst case ≈ 36-56 MB; longer backwards
        // seeks re-fetch over the LAN. Worst-case allocator memory is now
        // ≈ bitrate × (back + min) — ≈150 MB even at 150 Mbps, and under the
        // byte target for anything up to ~96 Mbps. The 50s an earlier
        // mapping used OOM'd the heap (~337 MB at 45 Mbps); the 10s that
        // replaced it still OOM'd at remux bitrates.
        private const val BACK_BUFFER_MS = 3_000
        // Binding byte pool: caps the allocator's total high-water. Loading
        // stops in the (min, max) band once reached; the forced below-min
        // load ignores it, which is what keeps starvation impossible.
        private const val TARGET_BUFFER_BYTES = 100663296

        // Stall watchdog (StallWatchdog): once media has flowed since the last
        // load or seek, buffering while playing with an (almost) empty forward
        // buffer for this long means the source stopped answering (dead
        // connection, wedged proxy path) — reload the same URL at the current
        // position with fresh connections. Converts a minutes-long spinner into
        // a same-spot hiccup. The cap is five recoveries per load: the
        // watchdog's own reloads spend the budget, and only a genuinely new load
        // (force == false) earns a fresh set — a STATE_READY does not re-arm it.
        private const val STALL_RELOAD_AFTER_MS = 10_000L
        private const val MAX_STALL_RELOADS_PER_EPISODE = 5

        // Off-main reader for local sidecar files added from the main thread.
        private val sidecarReadExecutor: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
            Thread(runnable, "ExoSidecarSubReader").apply { isDaemon = true }
        }
    }

    override var delegate: TransportEngine.Delegate? = null

    private val mainHandler = Handler(Looper.getMainLooper())

    /** Viewport size the session reports via [updateSurfaceSize]; drives the zoom layout. */
    private var viewportWidth = 0
    private var viewportHeight = 0

    /** The session's video surface; attached on player creation and surface (re)creation. */
    private var surfaceView: SurfaceView? = null

    private var player: ExoPlayer? = null

    /** Engine-owned subtitle layer stacked over the video surface, under the chrome. */
    override val subtitleOverlay: View = SubtitleView(context).apply {
        layoutParams = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT,
        )
    }

    // Ownership token from MpvOwnership.claim — serializes with the mpv
    // engines so a chrome and an embedded view can never run at once.
    @Volatile private var pendingOwnershipToken: Any? = null
    @Volatile private var activeOwnershipToken: Any? = null
    @Volatile private var isRunning = false

    /** Retained across player re-creation; see setMute. */
    private var isMuted = false
    private var volumeBoostPercent = 100

    /** Set by recovery callers so the post-reload state follows the play intent. */
    @Volatile override var playbackResumeIntent: Boolean = false

    private var currentUrl: String? = null
    // The item an audio renderer failure was already retried for.
    private var audioRecoveryAttemptedForUrl: String? = null
    private var currentHeaders: Map<String, String>? = null
    private var currentLoop: Boolean = false
    // The engine's own reloads rebuild the config from these.
    private var currentIsLive: Boolean = false
    private var currentExternalSubtitles: List<String> = emptyList()
    // The sidecars the last load was given, without the ones addSubtitleFile
    // added since: the same-stream guard compares a new load with these.
    private var suppliedExternalSubtitles: List<String> = emptyList()
    private var pendingConfig: VideoLoadConfig? = null
    private var tracksReadyFired: Boolean = false

    private val stallWatchdog = StallWatchdog(STALL_RELOAD_AFTER_MS, MAX_STALL_RELOADS_PER_EPISODE)

    /** Retained across player re-creation: a rebuilt ExoPlayer starts at 1x. */
    private var playbackSpeed = 1f

    // Resume position handed to setMediaSource() on load. seekTo() uses it to
    // drop the redundant re-seek the JS layer fires once tracks are ready.
    private var loadStartPositionMs: Long = 0L
    @Volatile private var seekReportGeneration = 0L
    private var seekReportRequestId: Long? = null

    // Side-loaded subtitle configurations supplied at load time.
    private var sideLoadedSubs: List<MediaItem.SubtitleConfiguration> = emptyList()

    // App-parsed sidecar tracks added mid-play via addSubtitleFile; rendered
    // through the engine's caption funnel without touching the media source.
    private val sidecarCallbackToken = Any()
    @Volatile private var sidecarLoadGeneration = 0L
    // Bumped when a selection call arrives, before its post runs, so a sidecar
    // still being read can tell a later pick from an earlier one.
    private val subtitleSelectionGeneration = AtomicLong()
    private val runtimeSidecarTracks = mutableListOf<SidecarTrack>()
    private var activeSidecarUrl: String? = null

    // 1-based track ID mappings (matching MPV's contract), rebuilt on
    // onTracksChanged. Also cached in bridge-map form for the module layer's
    // off-main reads.
    private var subtitleTrackList: List<TrackEntry> = emptyList()
    private var audioTrackList: List<TrackEntry> = emptyList()

    // Written on main (setters + Player.Listener); read off-main by the
    // module layer's getCurrent*Track from the props HandlerThread.
    @Volatile private var currentSubtitleId: Int = 0
    @Volatile private var currentAudioId: Int = 0

    @Volatile private var cachedSubtitleTracks: List<Map<String, Any>> = emptyList()
    @Volatile private var cachedAudioTracks: List<Map<String, Any>> = emptyList()

    // Subtitle styling state — applied to the engine-owned SubtitleView.
    private var subtitleScale: Float = 1f
    private var subtitleFontSizePct: Int? = null // 0-100
    private var subtitleBottomFraction: Float? = null
    private var subtitleAlignY: String = "bottom"
    private var subtitleBackgroundColor: Int = Color.argb(0, 0, 0, 0)
    private var currentSubtitleCues: List<Cue> = emptyList()
    private var subtitleForegroundColor: Int = Color.WHITE
    private var subtitleTypeface: Typeface = Typeface.SANS_SERIF
    private var subtitleBorderStyle: String = "outline-and-shadow"

    // What crossed into Media3's SubtitleView, so a test asserts the boundary
    // instead of the private state the style was parsed into.
    internal var appliedSubtitleStyle: CaptionStyleCompat? = null
        private set
    internal var appliedSubtitleCues: List<Cue> = emptyList()
        private set

    private var isZoomedToFill: Boolean = false
    private var currentVideoAspectRatio: Float? = null

    // Captured by analyticsListener; surfaced via getTechnicalInfo().
    private var videoDecoderName: String? = null
    private var audioDecoderName: String? = null
    private var cumulativeDroppedFrames: Int = 0

    // Selected video/audio codec at the last onTracksChanged; see the
    // decoder-name clearing in playerListener.onTracksChanged.
    private var lastVideoDecoderKey: String? = null
    private var lastAudioDecoderKey: String? = null

    // Main-thread snapshots for the engine getters (the module layer reads
    // them from the props HandlerThread).
    @Volatile private var cachedPositionSec: Double = 0.0
    @Volatile private var cachedDurationSec: Double = 0.0
    @Volatile private var cachedCacheSeconds: Double = 0.0
    @Volatile private var cachedPlayWhenReady: Boolean = false
    @Volatile private var cachedVideoWidth: Int = 0
    @Volatile private var cachedVideoHeight: Int = 0
    @Volatile private var latestTechnicalInfo: Map<String, Any> = emptyMap()

    override val isTv: Boolean = DeviceKind.isTelevision(context)

    // MARK: - Ownership / lifecycle

    override fun start(owner: PlayerEngine.Owner, onStarted: () -> Unit) {
        if (isRunning || pendingOwnershipToken != null) return
        val mpvOwner = when (owner) {
            PlayerEngine.Owner.EMBEDDED_VIEW -> MpvOwnership.Owner.EMBEDDED_VIEW
            PlayerEngine.Owner.NATIVE_SESSION -> MpvOwnership.Owner.NATIVE_SESSION
        }
        val ownershipToken = Any()
        pendingOwnershipToken = ownershipToken

        MpvOwnership.claim(mpvOwner, ownershipToken) {
            val startAction = Runnable {
                if (pendingOwnershipToken !== ownershipToken) {
                    MpvOwnership.release(ownershipToken)
                    return@Runnable
                }
                pendingOwnershipToken = null
                activeOwnershipToken = ownershipToken
                isRunning = true
                Log.i(TAG, "ExoPlayer engine started (owner=$owner)")
                onStarted()
            }
            if (Looper.myLooper() == Looper.getMainLooper()) {
                startAction.run()
            } else {
                mainHandler.post(startAction)
            }
        }
    }

    override fun stop() {
        invalidateSeekReports()
        sidecarLoadGeneration++
        mainHandler.removeCallbacksAndMessages(sidecarCallbackToken)
        stopSidecarCueClock()
        val pendingToken = pendingOwnershipToken
        val activeToken = activeOwnershipToken
        if (!isRunning && pendingToken == null && activeToken == null) return

        pendingOwnershipToken = null
        pendingToken?.let(MpvOwnership::cancel)
        activeOwnershipToken = null
        isRunning = false

        stopProgressLoop()
        mainHandler.post {
            clearSidecarTracks()
            releasePlayer()
            activeToken?.let(MpvOwnership::release)
        }
    }

    // MARK: - Surface

    override fun attachSurfaceView(surfaceView: SurfaceView) {
        this.surfaceView = surfaceView
        // Media3 attaches through setVideoSurfaceView; a player created later
        // picks the stored view up in ensurePlayer().
        player?.setVideoSurfaceView(surfaceView)
        updateVideoSurfaceLayout()
    }

    /**
     * Deliberately a no-op: with setVideoSurfaceView Media3 manages the
     * holder callback lifecycle itself (re-attaches on surfaceCreated), so
     * mpv's keep-the-VO-alive dance does not apply.
     */
    override fun detachSurface() {}

    override fun updateSurfaceSize(width: Int, height: Int) {
        viewportWidth = width
        viewportHeight = height
        updateVideoSurfaceLayout()
    }

    // MARK: - Loading

    override fun load(config: VideoLoadConfig) = load(config, force = false)

    /** [retry] is the stall watchdog's own reload; see [StallWatchdog.onReload]. */
    private fun load(config: VideoLoadConfig, force: Boolean, retry: Boolean = false) {
        // Same-URL guard, mirroring the JS-route view: a redundant load of the
        // running stream (e.g. a replayed startStream) is skipped. Quality and
        // track re-negotiations always change the URL. Recovery callers must
        // pass force=true — they reload the SAME url/loop on purpose, and the
        // guard would silently no-op them (the player is still non-null after
        // an error; STATE_IDLE just means the pipeline needs prepare() again).
        if (!force && isRunning(config)) return

        Log.i(
            TAG,
            "load: url=" + redactStreamUrls(config.url) +
                " startPosition=" + config.startPosition +
                " force=" + force +
                " priorState=" + player?.playbackState,
        )

        invalidateSeekReports()
        // A new load never prepares its source on the previous item's player
        // instance. The next-episode swap used to setMediaSource() on the
        // instance that had just played the outgoing stream to its end, and
        // that in-place handover stalled for minutes on this box before
        // restarting the stream from 0:00 — direct play, no error surfaced.
        // The JS-route view never sees this: it builds a fresh view (and
        // player) per episode. Rebuilding also drops state a source-replace
        // silently keeps — the previous item's track-selection overrides and
        // text-disable among them. mpv is unaffected: loadfile always builds
        // a fresh demuxer.
        releasePlayer()
        // releasePlayer removes the listener before media3's parting empty
        // cue group, so the outgoing item's cues would otherwise survive on
        // the subtitle view until the incoming player's text renderer resets.
        currentSubtitleCues = emptyList()
        applySubtitleCues()
        if (!force) {
            sidecarLoadGeneration++
            mainHandler.removeCallbacksAndMessages(sidecarCallbackToken)
            clearSidecarTracks()
        }
        currentUrl = config.url
        currentHeaders = config.headers
        currentLoop = config.loop
        currentIsLive = config.isLive
        currentExternalSubtitles = config.externalSubtitles ?: emptyList()
        if (!force) suppliedExternalSubtitles = currentExternalSubtitles
        pendingConfig = config
        // The chrome coordinator re-applies carried subtitle selections on
        // every onTracksReady (mpv fires per FILE_LOADED), so the flag must
        // reset per load — unlike the JS-route view, which fires once per view.
        tracksReadyFired = false
        // Only a genuinely new load (item switch, quality re-negotiation)
        // earns a fresh reload budget. The engine's own reloads pass force=true
        // and keep counting, or the per-episode cap never binds.
        if (force) stallWatchdog.onReload(retry) else stallWatchdog.onNewLoad()
        cachedVideoWidth = 0
        cachedVideoHeight = 0
        currentVideoAspectRatio = null

        delegate?.onLoadingChanged(true)

        ensurePlayer()
        loadInternal(config)
        if (force) {
            rebindSidecarTrackAfterReload()
        }
        // A fresh ExoPlayer starts paused — media3 initializes playWhenReady
        // to false — so an autoplay=false load never fires
        // onPlayWhenReadyChanged, and the outgoing player's last "playing"
        // would survive onto this load (chrome, PiP, JS state). Deliver the
        // fresh paused state; an autoplay=true load delivers its own
        // false→true transition when play() runs right after. Not for the
        // engine's own reloads: their caller restores the play state at once,
        // and a pause delivered for them reaches the server as a pause and a
        // resume.
        cachedPlayWhenReady = false
        if (force) return
        MpvPauseReport(
            paused = true,
            position = null,
            duration = cachedDurationSec,
            cacheSeconds = 0.0,
        ).deliver(
            onProgress = { position, duration, cache ->
                delegate?.onPositionChanged(position, duration, cache)
            },
            onPause = { isPaused -> delegate?.onPauseChanged(isPaused) },
        )
    }

    /**
     * Whether [config] is the load already running. The sidecars count: a
     * renegotiation that brings a left-out sidecar back keeps the URL of a
     * remote-path source (an IPTV or .strm item streams its Path on every
     * negotiation) and changes only them. They are the ones that load was
     * given, so a sidecar added since does not make a replayed load new.
     */
    private fun isRunning(config: VideoLoadConfig): Boolean =
        player != null &&
            currentUrl == config.url &&
            currentLoop == config.loop &&
            currentIsLive == config.isLive &&
            suppliedExternalSubtitles == (config.externalSubtitles ?: emptyList<String>())

    private fun releasePlayer() {
        stopSidecarCueClock()
        val p = player ?: return
        p.removeListener(playerListener)
        p.removeAnalyticsListener(analyticsListener)
        p.release()
        player = null
    }

    private fun buildLoadControl(): DefaultLoadControl {
        // The mpv cache settings (cacheConfig) are deliberately NOT consulted:
        // the settings UI hides them when ExoPlayer is the engine, so a stale
        // persisted value must not steer playback it cannot explain.
        //
        // setPrioritizeTimeOverSizeThresholds(true) is the fix that matters:
        // media3's default false lets a reached targetBufferBytes veto loading
        // even below minBufferMs — with a byte target and a long retained
        // back buffer counting against the same allocator, streams at ≳20
        // Mbps pinned cacheSeconds at ~0.x until a seek discarded back-buffer
        // bytes and lifted the veto (media3 logs "Target buffer size reached
        // with less than 500ms of buffered media data" in exactly that
        // state). Under true, loading below min never stops, so that state is
        // impossible. See the companion constants for the pool.
        return DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                /* minBufferMs = */ MIN_BUFFER_MS,
                /* maxBufferMs = */ MAX_BUFFER_MS,
                /* bufferForPlaybackMs = */ BUFFER_FOR_PLAYBACK_MS,
                /* bufferForPlaybackAfterRebufferMs = */ BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS,
            )
            .setTargetBufferBytes(TARGET_BUFFER_BYTES)
            .setPrioritizeTimeOverSizeThresholds(true)
            .setBackBuffer(BACK_BUFFER_MS, /* retainBackBufferFromKeyframe = */ true)
            .build()
    }

    private fun ensurePlayer() {
        if (player != null) return

        val loadControl = buildLoadControl()

        // Bitstream (passthrough) capable sinks change the renderer ordering:
        // on E-AC-3/JOC-capable output, MediaCodecAudioRenderer hands the
        // untouched bitstream to AudioTrack — the only path that preserves
        // Atmos. On PCM-only output, PREFER lets the FFmpeg decoder take over
        // formats MediaCodec has no hardware decoder for.
        val audioCaps = AudioCapabilities.getCapabilities(context)
        val bitstreamCapable =
            audioCaps.supportsEncoding(C.ENCODING_E_AC3_JOC) ||
                audioCaps.supportsEncoding(C.ENCODING_AC3) ||
                audioCaps.supportsEncoding(C.ENCODING_E_AC3)
        Log.i(
            TAG,
            "Audio output bitstream-capable=$bitstreamCapable " +
                "(JOC=${audioCaps.supportsEncoding(C.ENCODING_E_AC3_JOC)}, " +
                "EAC3=${audioCaps.supportsEncoding(C.ENCODING_E_AC3)}, " +
                "AC3=${audioCaps.supportsEncoding(C.ENCODING_AC3)}, " +
                "DTS=${audioCaps.supportsEncoding(C.ENCODING_DTS)}, " +
                "DTSHD=${audioCaps.supportsEncoding(C.ENCODING_DTS_HD)})",
        )
        val renderersFactory = DefaultRenderersFactory(context)
            .setExtensionRendererMode(
                if (bitstreamCapable) {
                    DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON
                } else {
                    DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER
                }
            )
            .setEnableDecoderFallback(true)
            // On bitstream-capable output MediaCodecAudioRenderer precedes
            // FfmpegAudioRenderer and wins every DTS track the platform claims
            // a decoder for. Vendor DTS decoders (Amlogic's
            // c2.amlogic.audio.decoder.dtshd among them) fail on DTS-HD
            // extension frames — "process Invalid dts frame" — and output
            // silence without throwing, so neither decoder fallback nor the
            // audio-renderer recovery retry ever fires. Excluding the platform
            // decoders hands DTS to FFmpeg. DTS passthrough is unaffected: a
            // sink that accepts the DTS bitstream gets the track directly
            // (MediaCodecAudioRenderer.supportsFormat in media3 1.11.1), with
            // no decoder asked of this selector unless the track has DRM.
            // PCM-only output keeps DEFAULT — PREFER already orders FFmpeg
            // ahead of MediaCodec there.
            .setMediaCodecSelector(
                if (bitstreamCapable && hasFfmpegAudioRenderer) {
                    dtsExcludingMediaCodecSelector
                } else {
                    MediaCodecSelector.DEFAULT
                }
            )

        val exo = ExoPlayer.Builder(context, renderersFactory)
            .setLoadControl(loadControl)
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(C.USAGE_MEDIA)
                    .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                    .build(),
                // MediaSessionController owns audio focus + ducking for the
                // chrome; a second owner here would double-pause on focus loss.
                /* handleAudioFocus = */ false,
            )
            .build()

        exo.addListener(playerListener)
        exo.addAnalyticsListener(analyticsListener)
        exo.repeatMode = Player.REPEAT_MODE_OFF
        exo.videoScalingMode = C.VIDEO_SCALING_MODE_SCALE_TO_FIT
        // Re-apply the retained mute flag: a fresh ExoPlayer always starts at
        // full volume, which would contradict the state the session still holds.
        exo.volume = effectiveVolume()
        // And the speed: the engine's own reloads (resume recovery, stall
        // watchdog) rebuild the player, and nothing re-sends it for them.
        exo.playbackParameters = PlaybackParameters(playbackSpeed)
        surfaceView?.let { exo.setVideoSurfaceView(it) }
        player = exo

        applySubtitleStyle()
    }

    private fun loadInternal(config: VideoLoadConfig) {
        val p = player ?: return

        // The headers go only to the stream's host and port; an http to https redirect is followed.
        val httpFactory = UpgradeRedirectDataSource.Factory(config.headers ?: emptyMap(), config.url)
        val dataSourceFactory = DefaultDataSource.Factory(context, httpFactory)

        val mediaItem = buildMediaItem(config)
        val sourceFactory = DefaultMediaSourceFactory(dataSourceFactory)
        val mediaSource = sourceFactory.createMediaSource(mediaItem)

        // Prepare from the resume position directly — calling prepare() first
        // and seeking afterwards replays the opening seconds (C.TIME_UNSET
        // falls back to the media's default start position). A live stream
        // has none: a channel renegotiated for another bitrate restarts its
        // transcode, and the position read so far is ahead of all of it.
        val startMs = if (config.isLive) C.TIME_UNSET else config.startPosition?.let { sp ->
            if (sp > 0) (sp * 1000).toLong() else C.TIME_UNSET
        } ?: C.TIME_UNSET
        loadStartPositionMs = if (startMs != C.TIME_UNSET) startMs else 0L

        p.setMediaSource(mediaSource, startMs)
        p.prepare()
        // Autoplay is driven by the session (it calls play() exactly like it
        // does for mpv), so the engine stays load-only here.

        startProgressLoop()
    }

    private fun buildMediaItem(config: VideoLoadConfig): MediaItem {
        val builder = MediaItem.Builder().setUri(config.url)

        // External subtitles: side-loaded SubtitleConfigurations, MIME sniffed
        // from the extension, URL stamped into the config id so it reaches
        // Format.id in the track list (the JS resolver matches by that URL).
        val subs = config.externalSubtitles
        if (!subs.isNullOrEmpty()) {
            val subtitleConfigs = subs.mapNotNull { subUrl ->
                val mime = mimeTypeForSubtitleUrl(subUrl) ?: return@mapNotNull null
                // No default flag: the player is rebuilt on every load, and a
                // fresh one would select a default-flagged sidecar on its own
                // and draw its cues, subtitles off included, until the
                // session's selection lands after onTracksReady.
                MediaItem.SubtitleConfiguration.Builder(Uri.parse(subUrl))
                    .setMimeType(mime)
                    .setId(SIDELOAD_ID_PREFIX + subUrl)
                    .build()
            }
            sideLoadedSubs = subtitleConfigs
            builder.setSubtitleConfigurations(subtitleConfigs)
        } else {
            sideLoadedSubs = emptyList()
        }

        return builder.build()
    }

    private fun mimeTypeForSubtitleUrl(url: String): String? {
        val lower = url.substringBeforeLast('?').lowercase()
        return when {
            lower.endsWith(".vtt") || lower.endsWith(".webvtt") -> "text/vtt"
            lower.endsWith(".srt") -> "application/x-subrip"
            lower.endsWith(".ssa") || lower.endsWith(".ass") -> "text/x-ssa"
            lower.endsWith(".ttml") || lower.endsWith(".xml") -> "application/ttml+xml"
            else -> null
        }
    }

    // MARK: - Transport

    override fun play() = post { player?.play() }

    override fun pause() = post { player?.pause() }

    override fun togglePause() = post {
        player?.let { it.playWhenReady = !it.playWhenReady }
    }

    override fun seekTo(seconds: Double) = post { seekToOnMain(seconds, null, exact = false) }

    override fun seekToTracked(seconds: Double, exact: Boolean, requestId: Long) {
        val generation = seekReportGeneration
        post {
            if (generation != seekReportGeneration) return@post
            seekToOnMain(seconds, requestId, exact)
        }
    }

    private fun seekToOnMain(seconds: Double, requestId: Long?, exact: Boolean) {
        val p = player ?: return
        seekReportRequestId = requestId
        val targetMs = (seconds * 1000).toLong()
        // Drop the redundant initial seek that mirrors the resume position we
        // already applied via setMediaSource(). Only the first seek after load
        // is eligible, so a genuine seek to ~the start later still works.
        if (!exact && loadStartPositionMs > 0 && Math.abs(targetMs - loadStartPositionMs) <= 100L) {
            loadStartPositionMs = 0L
            if (p.playbackState == Player.STATE_READY) reportSeekCompletion(p)
            return
        }
        loadStartPositionMs = 0L
        stallWatchdog.onSeek()
        p.seekTo(targetMs)
        // A buffered seek can stay READY without another state transition.
        // Read Media3's position even while paused; group readiness cannot
        // acknowledge a synthetic JS target or wait for playing-only ticks.
        if (p.playbackState == Player.STATE_READY) reportSeekCompletion(p)
    }

    private fun invalidateSeekReports() {
        seekReportGeneration++
        seekReportRequestId = null
    }

    override fun seekBy(seconds: Double) = post {
        val p = player ?: return@post
        val target = (p.currentPosition + seconds * 1000).coerceAtLeast(0.0)
        stallWatchdog.onSeek()
        p.seekTo(target.toLong())
    }

    override fun setSpeed(speed: Double) = post {
        playbackSpeed = speed.toFloat()
        player?.playbackParameters = PlaybackParameters(playbackSpeed)
        if (activeSidecarUrl != null) {
            updateSidecarCueClock()
        }
    }

    override fun getSpeed(): Double {
        // playbackParameters is not safe to read off-main; 1.0 is the only
        // value the chrome ever needs back (speed lives in the view model).
        return 1.0
    }

    /**
     * Engine mute; the device volume is left untouched. Retained across
     * player re-creation so the next stream comes back muted.
     */
    override fun setMute(muted: Boolean) {
        isMuted = muted
        post { player?.volume = effectiveVolume() }
    }

    /** Volume boost maps onto the player volume (mpv has volume-max; Media3 has 0..1). */
    override fun setVolumeBoost(percent: Int) {
        volumeBoostPercent = percent
        post { player?.volume = effectiveVolume() }
    }

    private fun effectiveVolume(): Float =
        if (isMuted) 0f else (volumeBoostPercent / 100f).coerceIn(0f, 1f)

    override fun getChapters(): List<Map<String, Any>> = emptyList()

    /**
     * Prepares the item again, once, after an audio renderer failed.
     *
     * A bitstream track (AC3, E-AC3) is mapped to the passthrough renderer
     * while the HDMI sink accepts it, and nothing maps it anew when the sink
     * stops doing so (the TV or receiver is switched off or to another
     * input, a Bluetooth headset connects): the renderer then fails on a
     * format it reports as unsupported. Preparing again maps the track with
     * the capabilities as they are now, which puts it on the software decoder.
     *
     * Once per item, so a track nothing can decode still ends in the error
     * it is. Inferred from REACT-NATIVE-8A; not reproduced on a device.
     */
    private fun recoverFromAudioRendererError(error: PlaybackException): Boolean {
        val p = player ?: return false
        val rendererError = error as? ExoPlaybackException ?: return false
        if (rendererError.type != ExoPlaybackException.TYPE_RENDERER) return false
        val mimeType = rendererError.rendererFormat?.sampleMimeType ?: return false
        if (!MimeTypes.isAudio(mimeType)) return false
        val url = currentUrl ?: return false
        if (audioRecoveryAttemptedForUrl == url) return false
        audioRecoveryAttemptedForUrl = url
        Log.w(TAG, "Audio renderer failed (${error.errorCodeName}), preparing again", error)
        p.prepare()
        return true
    }

    /**
     * The error as it is reported: Media3's message, the name of its error
     * code and the class of what caused it. The message alone reads the same
     * for a sink that went away and for a decoder that was never there.
     */
    private fun describePlaybackError(error: PlaybackException): String {
        val message = error.message ?: "Unknown playback error"
        val cause = error.cause?.javaClass?.simpleName
        return listOfNotNull(message, error.errorCodeName, cause).joinToString(" | ")
    }

    override fun reloadCurrentItem() = reloadCurrent(retry = false)

    private fun reloadCurrent(retry: Boolean) {
        val url = currentUrl ?: return
        load(
            VideoLoadConfig(
                url = url,
                headers = currentHeaders,
                startPosition = cachedPositionSec,
                initialAudioId = currentAudioId,
                // Active sidecars rebind directly in load(force = true); passing
                // the numeric id could select a Media3 track if track counts shift.
                initialSubtitleId = if (activeSidecarUrl != null) null else currentSubtitleId,
                loop = currentLoop,
                externalSubtitles = currentExternalSubtitles,
                isLive = currentIsLive,
            ),
            force = true,
            retry = retry,
        )
    }

    // MARK: - Resume recovery

    override fun isVideoOutputBroken(): Boolean {
        val p = player ?: return false
        return p.playbackState == Player.STATE_IDLE || p.playerError != null
    }

    override fun recoverVideoOutput(surface: Surface?) {
        val url = currentUrl ?: return
        Log.w(TAG, "recoverVideoOutput: reloading current item at " + cachedPositionSec + "s")
        // The forced load below rebuilds the player, and ensurePlayer()
        // re-attaches surfaceView to the fresh instance — no explicit rebind.
        load(
            VideoLoadConfig(
                url = url,
                headers = currentHeaders,
                startPosition = cachedPositionSec,
                initialAudioId = currentAudioId,
                initialSubtitleId = if (activeSidecarUrl != null) null else currentSubtitleId,
                loop = currentLoop,
                externalSubtitles = currentExternalSubtitles,
                isLive = currentIsLive,
            ),
            force = true,
        )
        if (playbackResumeIntent) play() else pause()
    }

    // MARK: - Tracks (bridge id scheme)

    private data class SidecarTrack(
        val url: String,
        val cueTrack: SidecarCueTrack,
    )

    private data class TrackEntry(
        val id: Int,          // 1-based JS-facing ID
        val trackGroupIndex: Int,
        val trackIndex: Int,
        val format: Format,
        val sidecar: SidecarTrack? = null,
    )

    override fun getSubtitleTracks(): List<Map<String, Any>> = cachedSubtitleTracks

    override fun setSubtitleTrack(trackId: Int) {
        subtitleSelectionGeneration.incrementAndGet()
        post { applySubtitleTrack(trackId) }
    }

    private fun applySubtitleTrack(trackId: Int) {
        val p = player ?: return
        val entry = subtitleTrackList.firstOrNull { it.id == trackId } ?: return
        val sidecar = entry.sidecar
        if (sidecar != null) {
            selectSidecarTrack(p, entry.id, sidecar)
            return
        }
        // trackGroupIndex is from the last onTracksChanged snapshot; a
        // MediaItem rebuild can shift/shrink the groups array before the next
        // onTracksChanged refreshes it — guard rather than crash.
        val matchedGroup =
            p.currentTracks.groups.getOrNull(entry.trackGroupIndex)?.mediaTrackGroup ?: return

        deactivateSidecarTrack()
        val params = p.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
            .setOverrideForType(TrackSelectionOverride(matchedGroup, entry.trackIndex))
            .build()
        p.trackSelectionParameters = params
        currentSubtitleId = trackId
    }

    override fun disableSubtitles() {
        subtitleSelectionGeneration.incrementAndGet()
        post {
            deactivateSidecarTrack()
            currentSubtitleId = 0
            val p = player ?: return@post
            val params = p.trackSelectionParameters.buildUpon()
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                .build()
            p.trackSelectionParameters = params
        }
    }

    override fun getCurrentSubtitleTrack(): Int = currentSubtitleId

    override fun addSubtitleFile(url: String, select: Boolean) {
        val mime = mimeTypeForSubtitleUrl(url) ?: return
        val file = localFileForUrl(url) ?: return
        val generation = sidecarLoadGeneration
        // A selecting add is itself a pick: it supersedes any sidecar still being read.
        val selection =
            if (select) subtitleSelectionGeneration.incrementAndGet() else subtitleSelectionGeneration.get()

        if (Looper.myLooper() != Looper.getMainLooper()) {
            val track = readAndParseSidecar(file, mime) ?: return
            postSidecarCallback { registerSidecarTrack(generation, selection, url, track, select) }
            return
        }

        if (player == null) return
        val existing = runtimeSidecarTracks.firstOrNull { it.url == url }
        if (existing != null) {
            if (select) {
                val entry = subtitleTrackList.firstOrNull { it.sidecar?.url == url }
                val p = player
                if (entry != null && p != null) {
                    selectSidecarTrack(p, entry.id, existing)
                }
            }
            return
        }

        val engineRef = WeakReference(this)
        sidecarReadExecutor.execute {
            val track = readAndParseSidecar(file, mime) ?: return@execute
            val engine = engineRef.get() ?: return@execute
            engine.postSidecarCallback {
                engine.registerSidecarTrack(generation, selection, url, track, select)
            }
        }
    }

    private fun localFileForUrl(url: String): File? {
        val uri = Uri.parse(url)
        val path = when (uri.scheme) {
            "file" -> uri.path
            null -> url.takeIf { it.startsWith("/") }
            else -> null
        } ?: return null
        return File(path).takeIf { path.isNotEmpty() }
    }

    private fun readAndParseSidecar(file: File, mime: String): SidecarCueTrack? {
        val bytes = try {
            file.readBytes()
        } catch (e: IOException) {
            Log.w(TAG, "Failed to read sidecar subtitle ${file.name}: ${e.message}")
            return null
        } catch (e: SecurityException) {
            Log.w(TAG, "Permission denied reading sidecar subtitle ${file.name}: ${e.message}")
            return null
        }
        return SidecarCueTrack.parse(bytes, mime)
    }

    private fun postSidecarCallback(block: () -> Unit) {
        val msg = Message.obtain(mainHandler, block)
        msg.obj = sidecarCallbackToken
        mainHandler.sendMessage(msg)
    }

    private fun registerSidecarTrack(
        generation: Long,
        selection: Long,
        url: String,
        cueTrack: SidecarCueTrack,
        select: Boolean,
    ) {
        if (generation != sidecarLoadGeneration) return
        val p = player ?: return

        val sidecar = SidecarTrack(url, cueTrack)
        val existingIndex = runtimeSidecarTracks.indexOfFirst { it.url == url }
        if (existingIndex >= 0) {
            runtimeSidecarTracks[existingIndex] = sidecar
        } else {
            runtimeSidecarTracks.add(sidecar)
        }

        rebuildTrackMaps(p.currentTracks)
        // A pick made while this file was being read wins over its select flag.
        val stillWanted = select && selection == subtitleSelectionGeneration.get()
        if (stillWanted || activeSidecarUrl == url) {
            val entry = subtitleTrackList.firstOrNull { it.sidecar?.url == url } ?: return
            selectSidecarTrack(p, entry.id, sidecar)
        }
    }

    private fun selectSidecarTrack(p: ExoPlayer, trackId: Int, sidecar: SidecarTrack) {
        activeSidecarUrl = sidecar.url
        currentSubtitleId = trackId
        val params = p.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
            .build()
        p.trackSelectionParameters = params
        updateSidecarCueClock()
    }

    private fun deactivateSidecarTrack() {
        val wasActive = activeSidecarUrl != null
        activeSidecarUrl = null
        stopSidecarCueClock()
        if (wasActive) {
            currentSubtitleCues = emptyList()
            applySubtitleCues()
        }
    }

    private fun clearSidecarTracks() {
        stopSidecarCueClock()
        runtimeSidecarTracks.clear()
        activeSidecarUrl = null
        currentSubtitleId = 0
        subtitleTrackList = emptyList()
        cachedSubtitleTracks = emptyList()
    }

    // The rebuilt player has no tracks until onTracksChanged, which rebuilds the
    // lists; until then the pre-reload lists stand, so only the selection is reapplied.
    private fun rebindSidecarTrackAfterReload() {
        val p = player ?: return
        val active = activeSidecarTrack() ?: return
        val entry = subtitleTrackList.firstOrNull { it.sidecar?.url == active.url } ?: return
        selectSidecarTrack(p, entry.id, active)
    }

    private fun activeSidecarTrack(): SidecarTrack? {
        val url = activeSidecarUrl ?: return null
        return runtimeSidecarTracks.firstOrNull { it.url == url }
    }

    private val sidecarCueRunnable = Runnable {
        updateSidecarCueClock()
    }

    private fun updateSidecarCueClock() {
        stopSidecarCueClock()
        val track = activeSidecarTrack() ?: return
        val p = player ?: return
        val positionUs = p.currentPosition.coerceAtLeast(0L) * 1000L
        currentSubtitleCues = track.cueTrack.cuesAt(positionUs)
        applySubtitleCues()
        if (!p.isPlaying) return
        val nextBoundaryUs = track.cueTrack.nextBoundaryAfter(positionUs) ?: return
        val speed = p.playbackParameters.speed.takeIf { it > 0f }
            ?: playbackSpeed.takeIf { it > 0f }
            ?: 1f
        // Round up and clamp to 1ms so sub-millisecond boundaries never spin
        // while Media3's millisecond currentPosition stays on the same ms.
        val delayMs = ceil((nextBoundaryUs - positionUs) / (speed * 1000.0))
            .toLong()
            .coerceAtLeast(1L)
        mainHandler.postDelayed(sidecarCueRunnable, delayMs)
    }

    private fun stopSidecarCueClock() {
        mainHandler.removeCallbacks(sidecarCueRunnable)
    }

    override fun getAudioTracks(): List<Map<String, Any>> = cachedAudioTracks

    override fun setAudioTrack(trackId: Int) = post {
        val p = player ?: return@post
        val entry = audioTrackList.firstOrNull { it.id == trackId } ?: return@post
        val matchedGroup =
            p.currentTracks.groups.getOrNull(entry.trackGroupIndex)?.mediaTrackGroup ?: return@post

        val params = p.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
            .setOverrideForType(TrackSelectionOverride(matchedGroup, entry.trackIndex))
            .build()
        p.trackSelectionParameters = params
        currentAudioId = trackId
    }

    override fun getCurrentAudioTrack(): Int = currentAudioId

    private fun rebuildTrackMaps(tracks: Tracks?) {
        if (tracks == null) return

        val subtitles = mutableListOf<TrackEntry>()
        val audios = mutableListOf<TrackEntry>()

        tracks.groups.forEachIndexed { groupIndex, group ->
            for (trackIdx in 0 until group.length) {
                if (!group.isTrackSupported(trackIdx)) continue
                val format = group.getTrackFormat(trackIdx)
                val entry = TrackEntry(
                    id = 0, // assigned per-list below
                    trackGroupIndex = groupIndex,
                    trackIndex = trackIdx,
                    format = format,
                )
                when (group.type) {
                    C.TRACK_TYPE_TEXT -> subtitles.add(entry)
                    C.TRACK_TYPE_AUDIO -> audios.add(entry)
                    else -> { /* video / metadata ignored */ }
                }
            }
        }

        for (sidecar in runtimeSidecarTracks) {
            subtitles.add(
                TrackEntry(
                    id = 0, // assigned per-list below
                    trackGroupIndex = -1,
                    trackIndex = -1,
                    format = Format.Builder().build(),
                    sidecar = sidecar,
                ),
            )
        }

        subtitles.forEachIndexed { i, e -> subtitles[i] = e.copy(id = i + 1) }
        audios.forEachIndexed { i, e -> audios[i] = e.copy(id = i + 1) }

        subtitleTrackList = subtitles
        audioTrackList = audios
        cachedSubtitleTracks = subtitles.map { entry ->
            val sidecar = entry.sidecar
            if (sidecar != null) {
                mapOf(
                    "id" to entry.id,
                    "title" to "",
                    "lang" to "",
                    "external" to true,
                    "externalFilename" to sidecar.url,
                )
            } else {
                val map = mutableMapOf<String, Any>(
                    "id" to entry.id,
                    "title" to (entry.format.label ?: ""),
                    "lang" to (entry.format.language ?: ""),
                    // Media3 turns every text and image track into cues and
                    // moves the MIME type of the track in the file to codecs.
                    "codec" to (entry.format.codecs ?: entry.format.sampleMimeType ?: ""),
                )
                // Mirror mpv's external / externalFilename fields for side-loaded
                // tracks. Media3's MergingMediaPeriod prefixes every merged
                // Format.id with its child source index — strip that first.
                val formatId = stripMergingSourcePrefix(entry.format.id)
                if (formatId?.startsWith(SIDELOAD_ID_PREFIX) == true) {
                    map["external"] = true
                    map["externalFilename"] = formatId.removePrefix(SIDELOAD_ID_PREFIX)
                }
                map
            }
        }
        cachedAudioTracks = audios.map { entry ->
            val channels = if (entry.format.channelCount == Format.NO_VALUE) 0
            else entry.format.channelCount
            mapOf(
                "id" to entry.id,
                "title" to (entry.format.label ?: ""),
                "lang" to (entry.format.language ?: ""),
                "codec" to (entry.format.sampleMimeType ?: ""),
                "channels" to channels,
            )
        }
    }

    private fun stripMergingSourcePrefix(id: String?): String? {
        if (id == null) return null
        val colon = id.indexOf(':')
        return if (colon > 0 && id.substring(0, colon).all { it.isDigit() }) {
            id.substring(colon + 1)
        } else {
            id
        }
    }

    private fun syncCurrentSubtitleIdFromSelection(tracks: Tracks) {
        val sidecarUrl = activeSidecarUrl
        if (sidecarUrl != null) {
            val sidecarEntry = subtitleTrackList.firstOrNull { it.sidecar?.url == sidecarUrl }
            if (sidecarEntry != null) {
                currentSubtitleId = sidecarEntry.id
                return
            }
        }
        val groups = tracks.groups
        val selected = subtitleTrackList.firstOrNull { entry ->
            entry.sidecar == null &&
                groups.getOrNull(entry.trackGroupIndex)?.isTrackSelected(entry.trackIndex) == true
        }
        currentSubtitleId = selected?.id ?: 0
    }

    private fun applyInitialTrackSelections() {
        val cfg = pendingConfig ?: return

        if (cfg.initialAudioId != null && cfg.initialAudioId > 0) {
            setAudioTrack(cfg.initialAudioId)
        }
        // Only disable text when JS asked for no subtitle (id 0) or passed an
        // explicit id. When absent, JS defers selection to onTracksReady and
        // resolves by URL identity via getSubtitleTracks().
        val initialSub = cfg.initialSubtitleId
        if (initialSub != null) {
            if (initialSub <= 0) disableSubtitles() else setSubtitleTrack(initialSub)
        }

        // Only apply once per source load.
        pendingConfig = null
    }

    // MARK: - Subtitle rendering (engine-owned SubtitleView)

    override fun setSubtitlePosition(position: Int) {
        // 0-100 (mpv convention: 100 = bottom). Map to the bottom-padding
        // fraction; reserve a small margin so 100 doesn't hug the edge.
        val clamped = position.coerceIn(0, 100)
        subtitleBottomFraction = 0.95f - (clamped / 100f) * 0.87f
        applySubtitleStyle()
    }

    override fun setSubtitleScale(scale: Double) {
        subtitleScale = scale.toFloat()
        applySubtitleStyle()
    }

    override fun setSubtitleMarginY(margin: Int) {
        // Margin in px; SubtitleView only accepts a single bottom-padding
        // fraction — heuristic conversion, last-write-wins vs position.
        val fraction = (margin / 1000f).coerceIn(0.02f, 0.95f)
        subtitleBottomFraction = fraction
        applySubtitleStyle()
    }

    override fun setSubtitleAlignX(alignment: String) {
        // Media3 cues follow their authored alignment; no override exists.
    }

    override fun setSubtitleAlignY(alignment: String) {
        subtitleAlignY = alignment
        if (alignment != "bottom") {
            subtitleBottomFraction = null
        }
        applySubtitleStyle()
    }

    override fun setSubtitleStyle(config: Map<String, Any>) {
        // The chrome sends the same map mpv's setSubtitleStyle gets:
        // { color?, font?, background?, backgroundPadding? }.
        (config["color"] as? String)?.let {
            subtitleForegroundColor = parseColor(it, subtitleForegroundColor)
        }
        (config["font"] as? String)?.let { font ->
            subtitleTypeface = when (font) {
                "System", "sans-serif" -> Typeface.SANS_SERIF
                "serif" -> Typeface.SERIF
                "monospace" -> Typeface.MONOSPACE
                "opendyslexic" -> loadOpenDyslexicTypeface()
                else -> Typeface.SANS_SERIF
            }
        }
        (config["background"] as? String)?.let { bg ->
            subtitleBackgroundColor = parseColor(bg, Color.argb(0, 0, 0, 0))
            // Mirror the JS wrapper: a visible background switches to the
            // padded box style, anything else back to outline-and-shadow.
            subtitleBorderStyle =
                if (Color.alpha(subtitleBackgroundColor) > 0) "background-box"
                else "outline-and-shadow"
        }
        // backgroundPadding has no SubtitleView equivalent (the window box has
        // no padding control) — accepted and ignored.
        applySubtitleStyle()
    }

    override fun setSubtitleFontSize(size: Int) {
        subtitleFontSizePct = size
        applySubtitleStyle()
    }

    override fun setSubtitleBorderStyle(style: String) {
        subtitleBorderStyle = style
        applySubtitleStyle()
    }

    override fun setSubtitleBackgroundColor(color: String) {
        subtitleBackgroundColor = parseColor(color, subtitleBackgroundColor)
        applySubtitleStyle()
    }

    override fun setSubtitleAssOverride(mode: String) {
        // libass-specific; Media3 has no equivalent (same no-op as the JS route).
    }

    override fun setSubtitleDelay(seconds: Double) {
        // mpv-only; Media3 subtitle offsets would need a custom TimeBar/
        // MediaPeriod shift — not wired for the chrome (JS route matches).
    }

    override fun setAudioDelay(seconds: Double) {
        // mpv-only.
    }

    override fun setDialogueBoost(enabled: Boolean) {
        // mpv-only (lavfi equalizer chain).
    }

    override fun setMonoDownmix(enabled: Boolean) {
        // mpv-only (audio-channels).
    }

    private fun loadOpenDyslexicTypeface(): Typeface {
        return try {
            Typeface.createFromAsset(context.assets, "fonts/OpenDyslexic-Regular.otf")
        } catch (error: Exception) {
            Log.w(TAG, "Failed to load OpenDyslexic font: ${error.message}")
            Typeface.SANS_SERIF
        }
    }

    /**
     * A colour as mpv reads it, #RRGGBB or #AARRGGBB: the chrome sends every
     * engine mpv's style (utils/subtitles/subtitleStyle.ts). Android's
     * parseColor takes the same two forms.
     */
    private fun parseColor(hex: String, fallback: Int): Int {
        return try {
            if (hex.startsWith("#") && (hex.length == 7 || hex.length == 9)) {
                Color.parseColor(hex)
            } else {
                fallback
            }
        } catch (_: Exception) {
            fallback
        }
    }

    private fun applySubtitleStyle() {
        val sv = subtitleOverlay as? SubtitleView ?: return

        // Text size: explicit % wins; otherwise scale the default. The base
        // matches MPV's look (mpv renders at sub-font-size 55 on libass's
        // 720-normalized canvas ≈ 7.6% of frame height vs Media3's 5.33%).
        val mpvMatchedBaseFraction = SubtitleView.DEFAULT_TEXT_SIZE_FRACTION * 1.5f
        val textSizeFraction = if (subtitleFontSizePct != null) {
            (subtitleFontSizePct!! / 100f) * mpvMatchedBaseFraction
        } else {
            mpvMatchedBaseFraction * subtitleScale
        }
        sv.setFractionalTextSize(textSizeFraction)

        // Vertical position: explicit fraction wins; otherwise alignY mapping.
        val alignYFraction = when (subtitleAlignY) {
            "top" -> 0.9f
            "center" -> 0.5f
            else -> 0.08f // bottom
        }
        val bottomFraction = subtitleBottomFraction ?: alignYFraction
        sv.setBottomPaddingFraction(bottomFraction.coerceIn(0.02f, 0.95f))

        val foreground = subtitleForegroundColor
        val edgeType: Int
        val backgroundColor: Int
        when (subtitleBorderStyle) {
            "background-box" -> {
                edgeType = CaptionStyleCompat.EDGE_TYPE_NONE
                backgroundColor = Color.TRANSPARENT
            }
            else -> {
                edgeType = if (subtitleAlignY == "center")
                    CaptionStyleCompat.EDGE_TYPE_DROP_SHADOW
                else
                    CaptionStyleCompat.EDGE_TYPE_OUTLINE
                backgroundColor = Color.TRANSPARENT
            }
        }

        val style = CaptionStyleCompat(
            foreground,
            backgroundColor,
            Color.TRANSPARENT,
            edgeType,
            Color.BLACK,
            subtitleTypeface,
        )
        sv.setApplyEmbeddedStyles(true)
        sv.setApplyEmbeddedFontSizes(false)
        sv.setStyle(style)
        appliedSubtitleStyle = style
        applySubtitleCues()
    }

    internal fun setSubtitleCuesForTest(cues: List<Cue>) {
        currentSubtitleCues = cues
        applySubtitleCues()
    }

    private fun applySubtitleCues() {
        val sv = subtitleOverlay as? SubtitleView ?: return
        val useBackground =
            subtitleBorderStyle == "background-box" && Color.alpha(subtitleBackgroundColor) > 0

        val windowColor = if (useBackground) subtitleBackgroundColor else Color.TRANSPARENT
        val styledCues = currentSubtitleCues.map { cue ->
            val cueText = cue.text ?: return@map cue
            cue.buildUpon()
                .setWindowColor(windowColor)
                .setText(cueText.toString())
                .build()
        }

        sv.setCues(styledCues)
        appliedSubtitleCues = styledCues
    }

    // MARK: - Video scaling

    override fun setZoomedToFill(zoomed: Boolean) {
        isZoomedToFill = zoomed
        updateVideoSurfaceLayout()
    }

    /** Sizes the session's SurfaceView for fit/zoom from the viewport dims. */
    private fun updateVideoSurfaceLayout() {
        val surface = surfaceView ?: return
        val aspectRatio = currentVideoAspectRatio ?: return
        val viewWidth = viewportWidth
        val viewHeight = viewportHeight
        if (viewWidth <= 0 || viewHeight <= 0 || !aspectRatio.isFinite()) return

        val viewAspectRatio = viewWidth.toFloat() / viewHeight

        val surfaceWidth: Int
        val surfaceHeight: Int
        if (isZoomedToFill) {
            // Zoom: fill the constraining dimension, crop the overflow.
            if (aspectRatio > viewAspectRatio) {
                surfaceHeight = viewHeight
                surfaceWidth = (viewHeight * aspectRatio).toInt()
            } else {
                surfaceWidth = viewWidth
                surfaceHeight = (viewWidth / aspectRatio).toInt()
            }
        } else {
            // Fit: match the constraining dimension, letterbox the rest.
            if (aspectRatio > viewAspectRatio) {
                surfaceWidth = viewWidth
                surfaceHeight = (viewWidth / aspectRatio).toInt()
            } else {
                surfaceHeight = viewHeight
                surfaceWidth = (viewHeight * aspectRatio).toInt()
            }
        }

        val lp = surface.layoutParams
        if (
            lp is FrameLayout.LayoutParams &&
            lp.width == surfaceWidth &&
            lp.height == surfaceHeight &&
            lp.gravity == Gravity.CENTER
        ) {
            return
        }
        surface.layoutParams = FrameLayout.LayoutParams(surfaceWidth, surfaceHeight).apply {
            gravity = Gravity.CENTER
        }
    }

    // MARK: - Technical info

    override fun getTechnicalInfo(): Map<String, Any> = latestTechnicalInfo

    private fun refreshTechnicalInfo() {
        val p = player ?: return
        val tracks = p.currentTracks

        // Prefer the currently-selected track within each renderer group;
        // fall back to the first supported track if none is selected yet.
        val videoFormat = pickFormat(tracks, C.TRACK_TYPE_VIDEO)
        val audioFormat = pickFormat(tracks, C.TRACK_TYPE_AUDIO)

        val cacheSec = if (p.bufferedPosition > p.currentPosition) {
            (p.bufferedPosition - p.currentPosition) / 1000.0
        } else 0.0

        val info = LinkedHashMap<String, Any>()
        info["cacheSeconds"] = cacheSec

        if (cumulativeDroppedFrames > 0) {
            info["droppedFrames"] = cumulativeDroppedFrames
        }

        // For ExoPlayer this replaces MPV's voDriver/hwdec pairing. The FFmpeg
        // extension reports names beginning with "FFmpeg" (software); anything
        // else is MediaCodec (hardware).
        videoDecoderName?.let { name ->
            info["decoderName"] = name
            info["decoderType"] = if (name.lowercase().startsWith("ffmpeg")) {
                "software"
            } else {
                "hardware"
            }
        }

        videoFormat?.let { f ->
            if (f.width != Format.NO_VALUE) info["videoWidth"] = f.width
            if (f.height != Format.NO_VALUE) info["videoHeight"] = f.height
            f.sampleMimeType?.let { info["videoCodec"] = it }
            if (f.frameRate > 0f) {
                info["fps"] = f.frameRate.toDouble()
            }
            val vBitrate = if (f.averageBitrate != Format.NO_VALUE) {
                f.averageBitrate
            } else {
                f.peakBitrate
            }
            if (vBitrate != Format.NO_VALUE && vBitrate > 0) {
                info["videoBitrate"] = vBitrate.toDouble()
            }
            f.codecs?.let { info["videoCodecs"] = it }

            f.colorInfo?.let { ci ->
                deriveHdrFormat(ci)?.let { info["hdrFormat"] = it }
                colorSpaceName(ci.colorSpace)?.let { info["colorSpace"] = it }
                colorRangeName(ci.colorRange)?.let { info["colorRange"] = it }
                colorTransferName(ci.colorTransfer)?.let { info["colorTransfer"] = it }
            }
            // SDR content usually declares no color metadata at all, which
            // would leave the page without any color line (mpv reads live
            // decoder properties and never goes quiet). State it explicitly.
            // NOTE: deliberately not polluting hdrFormat — the JS-route
            // overlay prints hdrFormat verbatim as an HDR label.
            if (f.colorInfo == null) {
                info["colorTransfer"] = "SDR"
            }
        }

        audioFormat?.let { f ->
            f.sampleMimeType?.let { info["audioCodec"] = it }
            val aBitrate = if (f.averageBitrate != Format.NO_VALUE) {
                f.averageBitrate
            } else {
                f.peakBitrate
            }
            if (aBitrate != Format.NO_VALUE && aBitrate > 0) {
                info["audioBitrate"] = aBitrate.toDouble()
            }
            if (f.channelCount > 0) info["audioChannels"] = f.channelCount
            if (f.sampleRate > 0) info["audioSampleRate"] = f.sampleRate
        }

        latestTechnicalInfo = info
    }

    private fun pickFormat(tracks: Tracks, type: Int): Format? {
        val group = tracks.groups.firstOrNull { it.type == type } ?: return null
        for (i in 0 until group.length) {
            if (group.isTrackSelected(i)) return group.getTrackFormat(i)
        }
        for (i in 0 until group.length) {
            if (group.isTrackSupported(i)) return group.getTrackFormat(i)
        }
        return null
    }

    /** Identity of what a decoder would be initialized for (mime + codec). */
    private fun decoderKey(format: Format?): String? =
        format?.let { "${it.sampleMimeType}/${it.codecs}" }

    /** HDR10 vs HDR10+ isn't distinguishable from Format alone; both report HDR10. */
    private fun deriveHdrFormat(ci: ColorInfo): String? {
        return when (ci.colorTransfer) {
            C.COLOR_TRANSFER_HLG -> "HLG"
            C.COLOR_TRANSFER_ST2084 -> "HDR10"
            else -> null
        }
    }

    private fun colorSpaceName(value: Int): String? = when (value) {
        Format.NO_VALUE -> null
        C.COLOR_SPACE_BT709 -> "BT.709"
        C.COLOR_SPACE_BT601 -> "BT.601"
        C.COLOR_SPACE_BT2020 -> "BT.2020"
        else -> "Unknown"
    }

    private fun colorRangeName(value: Int): String? = when (value) {
        Format.NO_VALUE -> null
        C.COLOR_RANGE_LIMITED -> "Limited"
        C.COLOR_RANGE_FULL -> "Full"
        else -> "Unknown"
    }

    private fun colorTransferName(value: Int): String? = when (value) {
        Format.NO_VALUE -> null
        C.COLOR_TRANSFER_SDR -> "SDR"
        C.COLOR_TRANSFER_ST2084 -> "ST2084 (PQ)"
        C.COLOR_TRANSFER_HLG -> "HLG"
        C.COLOR_TRANSFER_GAMMA_2_2 -> "Gamma 2.2"
        else -> "Unknown"
    }

    // MARK: - Listeners

    private val analyticsListener = object : AnalyticsListener {
        override fun onVideoDecoderInitialized(
            eventTime: AnalyticsListener.EventTime,
            decoderName: String,
            initializedTimestampMs: Long,
        ) {
            videoDecoderName = decoderName
        }

        override fun onAudioDecoderInitialized(
            eventTime: AnalyticsListener.EventTime,
            decoderName: String,
            initializedTimestampMs: Long,
        ) {
            audioDecoderName = decoderName
        }

        override fun onVideoInputFormatChanged(
            eventTime: AnalyticsListener.EventTime,
            format: Format,
            decoderReuseEvaluation: DecoderReuseEvaluation?,
        ) {
            // The rate the codec is being configured with; the vendor HDMI
            // frame-rate adaptation makes its one mode-switch decision from
            // this value, so a 30 here on content the server rates at 25 is
            // the whole 60 Hz story.
            Log.i(
                TAG,
                "Video input format: " + format.width + "x" + format.height +
                    " frameRate=" + format.frameRate,
            )
        }

        override fun onDroppedVideoFrames(
            eventTime: AnalyticsListener.EventTime,
            droppedFrames: Int,
            elapsedMs: Long,
        ) {
            // Accumulate for a cumulative total matching mpv's semantics.
            cumulativeDroppedFrames += droppedFrames
        }

        override fun onLoadError(
            eventTime: AnalyticsListener.EventTime,
            loadEventInfo: LoadEventInfo,
            mediaLoadData: MediaLoadData,
            error: IOException,
            wasCanceled: Boolean,
        ) {
            // Fires per failed load attempt, before the loader's retry/backoff
            // policy decides. A read timeout here is the dead-idle-connection
            // signature (pause with a full buffer, Wi-Fi roam); anything else
            // narrows the stall to the server or the network path.
            Log.w(
                TAG,
                "Load error (" + (if (wasCanceled) "canceled" else "retrying") + ")" +
                    " @ " + redactStreamUrls(loadEventInfo.uri.toString()) + ": " +
                        redactStreamUrls(error.message ?: "unknown"),
            )
        }
    }

    private val playerListener = object : Player.Listener {
        override fun onCues(cueGroup: CueGroup) {
            if (activeSidecarUrl != null) return
            currentSubtitleCues = cueGroup.cues
            applySubtitleCues()
        }

        override fun onVideoSizeChanged(videoSize: VideoSize) {
            if (videoSize.width <= 0 || videoSize.height <= 0) return
            // The width on screen: an anamorphic video stores fewer pixels across than it shows.
            val pixelRatio = videoSize.pixelWidthHeightRatio.takeIf { it > 0f } ?: 1f
            cachedVideoWidth = (videoSize.width * pixelRatio).roundToInt()
            cachedVideoHeight = videoSize.height
            currentVideoAspectRatio = cachedVideoWidth.toFloat() / videoSize.height
            delegate?.onVideoDimensionsChanged(cachedVideoWidth, cachedVideoHeight)
            updateVideoSurfaceLayout()
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            when (playbackState) {
                Player.STATE_BUFFERING -> {
                    // Rebuffer diagnosis: buffered≈0 means the source stopped
                    // delivering ahead of the playhead (network throughput
                    // dip, dead idle connection after a pause, speed >1x); a
                    // healthy buffered value points at decoder/track churn.
                    val p = player
                    if (p != null) {
                        val bufferedSec =
                            if (p.bufferedPosition > p.currentPosition) {
                                (p.bufferedPosition - p.currentPosition) / 1000.0
                            } else 0.0
                        Log.w(
                            TAG,
                            "Rebuffer: pos=" + (p.currentPosition / 1000) + "s" +
                                " buffered=" + bufferedSec + "s" +
                                " speed=" + p.playbackParameters.speed +
                                " playWhenReady=" + p.playWhenReady,
                        )
                    }
                    delegate?.onLoadingChanged(true)
                }
                Player.STATE_READY -> {
                    player?.let { reportSeekCompletion(it) }
                    delegate?.onLoadingChanged(false)
                    delegate?.onReadyToSeek()
                    // Media has flowed; a later stall may therefore be
                    // treated by the watchdog. The reload budget deliberately
                    // does NOT re-arm here: a stream that gets a few seconds
                    // of media and then wedges again is exactly the failure
                    // the watchdog exists for, and a reset on every READY
                    // would make the per-episode cap dead.
                    stallWatchdog.onReady()
                    if (!tracksReadyFired) {
                        tracksReadyFired = true
                        rebuildTrackMaps(player?.currentTracks)
                        delegate?.onTracksReady()
                    }
                }
                Player.STATE_ENDED -> delegate?.onPlaybackEnded()
                else -> {}
            }
        }

        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
            // Authoritative pause intent — fires on pause/resume even while
            // buffering. Mirrors mpv reporting the `pause` property.
            cachedPlayWhenReady = playWhenReady
            val paused = !playWhenReady
            val currentPlayer = player
            if (paused && currentPlayer != null) cachePosition(currentPlayer)
            // The paused callback immediately persists the last JS progress
            // tick. Capture Media3's physical clock first, not its 1Hz cache.
            MpvPauseReport(
                paused,
                if (paused && currentPlayer != null) cachedPositionSec else null,
                cachedDurationSec,
                cachedCacheSeconds,
            ).deliver(
                onProgress = { position, duration, cache ->
                    delegate?.onPositionChanged(position, duration, cache)
                },
                onPause = { isPaused -> delegate?.onPauseChanged(isPaused) },
            )
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            if (activeSidecarUrl != null) {
                updateSidecarCueClock()
            }
        }

        override fun onPlaybackParametersChanged(playbackParameters: PlaybackParameters) {
            if (activeSidecarUrl != null) {
                updateSidecarCueClock()
            }
        }

        override fun onPositionDiscontinuity(
            oldPosition: Player.PositionInfo,
            newPosition: Player.PositionInfo,
            reason: Int,
        ) {
            if (reason == Player.DISCONTINUITY_REASON_SEEK) {
                player?.takeIf { it.playbackState == Player.STATE_READY }?.let { reportSeekCompletion(it) }
            }
            if (activeSidecarUrl != null) {
                updateSidecarCueClock()
            }
        }

        override fun onPlayerErrorChanged(error: PlaybackException?) {
            // Null = a previous error was cleared (recovering), not a failure.
            if (error == null) return
            if (recoverFromAudioRendererError(error)) return
            val message = describePlaybackError(error)
            Log.e(TAG, "Player error: $message", error)
            delegate?.onError(message)
        }

        override fun onTracksChanged(tracks: Tracks) {
            rebuildTrackMaps(tracks)
            // currentSubtitleId is a hand-maintained cache; re-derive from the
            // actual selection before applying the initial selections so an
            // explicit initial selection still wins.
            syncCurrentSubtitleIdFromSelection(tracks)
            applyInitialTrackSelections()
            // A codec change re-initializes the decoder under a different
            // name; clear the stale one. But onTracksChanged also fires for
            // selection changes that keep the codecs (a text-track override,
            // say), and the decoder init callbacks only fire again on a real
            // re-init — clearing unconditionally would blank the technical
            // overlay until the next codec init. Only clear per codec, keyed
            // on what actually picks the decoder.
            val videoKey = decoderKey(pickFormat(tracks, C.TRACK_TYPE_VIDEO))
            if (videoKey != lastVideoDecoderKey) {
                lastVideoDecoderKey = videoKey
                videoDecoderName = null
            }
            val audioKey = decoderKey(pickFormat(tracks, C.TRACK_TYPE_AUDIO))
            if (audioKey != lastAudioDecoderKey) {
                lastAudioDecoderKey = audioKey
                audioDecoderName = null
            }
        }
    }

    // MARK: - Progress loop

    private val progressRunnable = object : Runnable {
        override fun run() {
            val p = player ?: return
            refreshTechnicalInfo()

            // mpv goes silent while paused — the chrome's Choreographer clock
            // interpolates instead. Match that: no ticks while paused.
            if (p.playWhenReady) {
                reportPosition(p)
            } else {
                cachePosition(p)
            }

            // Scheduled before the watchdog: a stall reload runs
            // startProgressLoop, whose stopProgressLoop must catch THIS
            // posting, or the old runnable keeps a second loop alive.
            mainHandler.postDelayed(this, PROGRESS_INTERVAL_MS)

            checkStallWatchdog(p)
        }
    }

    /**
     * Reload the current URL at the cached position when playing playback has
     * been buffering against an empty forward buffer for too long: the source
     * stopped answering this connection (observed on a remote reverse-proxy
     * path right after a next-episode swap — the video and a side-loaded
     * subtitle both wedged for ~50s, spinner until an eventual error). A
     * rebuild means fresh sockets; the position survives, so the stall reads
     * as a hiccup instead of a restart from 0:00.
     *
     * Gated in [StallWatchdog] on media having flowed since the last load or
     * seek: an initial load that never got media is a dead server, not a
     * stall, and stays with the normal error path.
     */
    private fun checkStallWatchdog(p: ExoPlayer) {
        val buffering = p.playbackState == Player.STATE_BUFFERING
        val bufferedSec =
            if (p.bufferedPosition > p.currentPosition) {
                (p.bufferedPosition - p.currentPosition) / 1000.0
            } else 0.0
        val starved = buffering && p.playWhenReady && bufferedSec < 0.5
        if (!stallWatchdog.shouldReload(starved, SystemClock.elapsedRealtime())) return

        Log.w(
            TAG,
            "Stall watchdog: buffering with an empty buffer while playing for " +
                (STALL_RELOAD_AFTER_MS / 1000) + "s — reloading at " +
                cachedPositionSec + "s (attempt " + stallWatchdog.reloads + "/" +
                MAX_STALL_RELOADS_PER_EPISODE + ")",
        )
        playbackResumeIntent = true
        reloadCurrent(retry = true)
        play()
    }

    private fun cachePosition(p: ExoPlayer) {
        val positionMs = p.currentPosition
        val durationMs = p.duration
        val bufferedMs = p.bufferedPosition
        cachedPositionSec = positionMs / 1000.0
        cachedDurationSec = if (durationMs > 0) durationMs / 1000.0 else 0.0
        cachedCacheSeconds =
            if (bufferedMs > positionMs) (bufferedMs - positionMs) / 1000.0 else 0.0
    }

    private fun reportPosition(p: ExoPlayer) {
        cachePosition(p)
        delegate?.onPositionChanged(cachedPositionSec, cachedDurationSec, cachedCacheSeconds)
    }

    private fun reportSeekCompletion(p: ExoPlayer) {
        cachePosition(p)
        val requestId = seekReportRequestId
        seekReportRequestId = null
        val position = cachedPositionSec
        val duration = cachedDurationSec
        val cache = cachedCacheSeconds
        if (requestId != null) delegate?.onSeekCompleted(requestId, position, duration, cache)
        else delegate?.onPositionChanged(position, duration, cache)
    }

    private fun startProgressLoop() {
        stopProgressLoop()
        mainHandler.postDelayed(progressRunnable, PROGRESS_INTERVAL_MS)
    }

    private fun stopProgressLoop() {
        mainHandler.removeCallbacks(progressRunnable)
    }

    // MARK: - State snapshots

    override val videoWidth: Int get() = cachedVideoWidth
    override val videoHeight: Int get() = cachedVideoHeight
    override val isPausedState: Boolean get() = !cachedPlayWhenReady
    override val currentPosition: Double get() = cachedPositionSec
    override val duration: Double get() = cachedDurationSec

    /** Post to main if not already there — media3 Player access is main-only. */
    private fun post(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            block()
        } else {
            mainHandler.post(block)
        }
    }
}
