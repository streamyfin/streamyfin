@file:OptIn(androidx.media3.common.util.UnstableApi::class)

package expo.modules.exoplayerplayer

import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Gravity
import android.view.LayoutInflater
import android.view.SurfaceView
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.ColorInfo
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.text.Cue
import androidx.media3.common.text.CueGroup
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.decoder.ffmpeg.FfmpegLibrary
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.ExoPlaybackException
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.analytics.AnalyticsListener
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.LoadEventInfo
import androidx.media3.exoplayer.source.MediaLoadData
import androidx.media3.datasource.DefaultDataSource
import java.io.IOException
import kotlin.math.roundToInt
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.PlayerView
import androidx.media3.ui.SubtitleView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

/**
 * Configuration for loading a video. Mirrors MpvPlayerView.VideoLoadConfig —
 * MPV-only fields are accepted and ignored. The cacheConfig fields
 * (cacheEnabled/cacheSeconds/demuxerMaxBytes/demuxerMaxBackBytes) are MPV's
 * demuxer-cache knobs: ExoPlayer derives its LoadControl internally (see
 * buildLoadControl) and the settings UI hides them when this engine is
 * selected, so a stale persisted value must not steer Exo playback.
 */
data class VideoLoadConfig(
    val url: String,
    val headers: Map<String, String>? = null,
    val externalSubtitles: List<String>? = null,
    val startPosition: Double? = null,
    val autoplay: Boolean = true,
    val initialSubtitleId: Int? = null,
    val initialAudioId: Int? = null,
    val loop: Boolean = false,
    val cacheEnabled: String? = null,
    val cacheSeconds: Int? = null,
    val demuxerMaxBytes: Int? = null,
    val demuxerMaxBackBytes: Int? = null,
)

/**
 * ExoPlayerView — ExpoView that hosts a Media3 ExoPlayer instance.
 *
 * Implements the same JS contract (events, ref methods, 1-based track IDs)
 * as MpvPlayerView so the React layer can swap between the two without
 * changes. Subtitle styling is mapped to androidx.media3.ui.SubtitleView +
 * CaptionStyleCompat. PiP methods are no-ops (TV doesn't use PiP).
 */
class ExoPlayerView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
    // React Native does not lay out a native view again when one of its children
    // calls requestLayout(). Without this, the size updateVideoSurfaceLayout()
    // sets once the video size is known is never applied: the surface keeps the
    // full view size and wide films are stretched to it.
    // A getter, not a stored value: requestLayout() already runs while the
    // superclass constructor does, before this class's fields are initialised.
    override val shouldUseAndroidLayout: Boolean get() = true

    companion object {
        private const val TAG = "ExoPlayerView"
        private const val PROGRESS_INTERVAL_MS = 1000L
        // Prefix stamped into Format.id of side-loaded subtitle tracks so
        // getSubtitleTracks() can tell them from in-container tracks and
        // report the source URL the JS resolver matches against (mirrors
        // mpv's external / external-filename track-list fields). A bare URL
        // isn't a safe discriminator: some extractors set their own
        // Format.id on embedded tracks. Format.id is the only field that
        // survives from SubtitleConfiguration into the track list.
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
        // ⚠ TWIN: modules/mpv-player/.../nativeplayer/engine/ExoPlayerEngine.kt
        // carries the same mapping for the native chrome's engine — these
        // were duplicated, not shared, because the Kotlin modules are
        // independent. Keep them in lockstep; the original bug survived in
        // one copy after being fixed in the other.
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
    }

    // Event dispatchers — names must match the Events() declaration in the module.
    val onLoad by EventDispatcher()
    val onPlaybackStateChange by EventDispatcher()
    val onProgress by EventDispatcher()
    val onError by EventDispatcher()
    val onTracksReady by EventDispatcher()
    val onPictureInPictureChange by EventDispatcher()

    private val mainHandler = Handler(Looper.getMainLooper())

    private var player: ExoPlayer? = null

    /** Retained across player re-creation; see setMute. */
    private var isMuted = false
    private val playerView: PlayerView
    private val subtitleView: SubtitleView?

    private var currentUrl: String? = null
    // The item an audio renderer failure was already retried for.
    private var audioRecoveryAttemptedForUrl: String? = null
    private var currentLoop: Boolean = false
    private var pendingConfig: VideoLoadConfig? = null
    private var tracksReadyFired: Boolean = false

    // Resume position handed to setMediaSource() on load. seekTo() uses it to
    // drop the redundant re-seek the JS layer fires once tracks are ready
    // (direct-player seeks to the same resume position). ExoPlayer re-buffers
    // on every seek — even a no-op to the current position — so without this
    // the start stutters.
    private var loadStartPositionMs: Long = 0L

    // Side-loaded subtitle configurations accumulated across loadVideo and
    // addSubtitleFile. Media3 doesn't expose the live SubtitleConfiguration
    // list on a playing MediaItem, so we shadow it here to preserve prior
    // side-loaded subs when addSubtitleFile rebuilds the MediaItem.
    private var sideLoadedSubs: List<MediaItem.SubtitleConfiguration> = emptyList()

    // The loaded stream's media source factory, for addSubtitleFile: the player's default one
    // would reload the stream with neither its headers nor the http to https redirect.
    private var mediaSourceFactory: DefaultMediaSourceFactory? = null

    // 1-based track ID mappings (matching MPV's contract).
    // Each list is rebuilt on Tracks changed.
    private var subtitleTrackList: List<TrackEntry> = emptyList()
    private var audioTrackList: List<TrackEntry> = emptyList()
    private var currentSubtitleId: Int = 0
    private var currentAudioId: Int = 0

    // Subtitle styling state — applied to the embedded SubtitleView.
    private var subtitleScale: Float = 1f
    private var subtitleFontSizePct: Int? = null // 0-100
    // Last-write-wins override of the vertical position fraction
    // (null = fall back to subtitleAlignY). Both setSubtitlePosition
    // (0-100, MPV convention where 100 = bottom) and setSubtitleMarginY
    // (px) funnel into this single SubtitleView API.
    private var subtitleBottomFraction: Float? = null
    private var subtitleAlignY: String = "bottom"
    // Background color carries its own alpha (parsed from #RRGGBBAA in
    // setSubtitleBackgroundColor) so no separate enabled/opacity flags.
    private var subtitleBackgroundColor: Int = Color.argb(0, 0, 0, 0)
    private var currentSubtitleCues: List<Cue> = emptyList()
    private var subtitleForegroundColor: Int = Color.WHITE
    private var subtitleTypeface: Typeface = Typeface.SANS_SERIF
    private var subtitleBorderStyle: String = "outline-and-shadow"

    private var isZoomedToFill: Boolean = false
    private var currentVideoAspectRatio: Float? = null

    // Captured by analyticsListener; surfaced via getTechnicalInfo().
    // Reset on destroy() and (for decoder names) on track changes.
    private var videoDecoderName: String? = null
    private var audioDecoderName: String? = null
    private var cumulativeDroppedFrames: Int = 0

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

        override fun onDroppedVideoFrames(
            eventTime: AnalyticsListener.EventTime,
            droppedFrames: Int,
            elapsedMs: Long,
        ) {
            // Incremental count since last call; accumulate for a cumulative
            // total that matches MPV's droppedFrames semantics.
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
            currentSubtitleCues = cueGroup.cues
            // PlayerView also receives this callback. Post our styled cues so
            // they are applied after PlayerView forwards the unmodified cues.
            subtitleView?.post { applySubtitleCues() }
        }

        override fun onVideoSizeChanged(videoSize: VideoSize) {
            if (videoSize.width <= 0 || videoSize.height <= 0) return

            currentVideoAspectRatio =
                videoSize.width * videoSize.pixelWidthHeightRatio / videoSize.height
            playerView.post { updateVideoSurfaceLayout() }
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            when (playbackState) {
                Player.STATE_BUFFERING -> {
                    // Rebuffer diagnosis: buffered≈0 means the source stopped
                    // delivering ahead of the playhead (network throughput
                    // dip, dead idle connection after a pause, speed >1x); a
                    // healthy buffered value points at decoder/track churn.
                    // Every entry lands in logcat under ExoPlayerView.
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
                    onPlaybackStateChange(mapOf("isLoading" to true))
                }
                Player.STATE_READY -> {
                    onPlaybackStateChange(mapOf(
                        "isLoading" to false,
                        "isReadyToSeek" to true
                    ))
                    if (!tracksReadyFired) {
                        tracksReadyFired = true
                        rebuildTrackMaps(player?.currentTracks)
                        onTracksReady(emptyMap<String, Any>())
                    }
                }
                Player.STATE_ENDED -> {
                    onPlaybackStateChange(mapOf(
                        "isPlaying" to false,
                        "isPaused" to true
                    ))
                }
                Player.STATE_IDLE -> {
                    // no-op
                }
            }
        }

        override fun onIsPlayingChanged(isPlaying: Boolean) {
            // isPlaying is false during STATE_BUFFERING even when the user
            // hasn't paused, so derive isPaused from playWhenReady (the intent
            // flag, which mirrors MPV's `pause` property) rather than from
            // isPlaying — otherwise every rebuffer reports "paused".
            onPlaybackStateChange(mapOf(
                "isPlaying" to isPlaying,
                "isPaused" to (player?.playWhenReady == false)
            ))
        }

        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
            // Authoritative source for pause intent: fires on pause/resume
            // even while buffering, where onIsPlayingChanged does not (isPlaying
            // stays false through a buffer stall). Mirrors MPV reporting the
            // `pause` property.
            onPlaybackStateChange(mapOf("isPaused" to !playWhenReady))
        }

        override fun onPlayerErrorChanged(error: PlaybackException?) {
            // Fires with null when a previous error is cleared (e.g. a new
            // prepare() from addSubtitleFile or a retry) — not an actual
            // error. Sending "Unknown playback error" in that window would
            // report a failure to JS while playback is recovering.
            if (error == null) return
            if (recoverFromAudioRendererError(error)) return
            val message = describePlaybackError(error)
            Log.e(TAG, "Player error: $message", error)
            onError(mapOf("error" to message))
        }

        override fun onTracksChanged(tracks: Tracks) {
            rebuildTrackMaps(tracks)
            // currentSubtitleId is a hand-maintained cache (ExoPlayer has no
            // mpv-style "sid" property to read live), so re-derive it from the
            // actual selection on every track change. Without this, any path
            // that selects a track without going through setSubtitleTrack —
            // notably addSubtitleFile(select=true), which clears the text
            // override and lets the new SELECTION_FLAG_DEFAULT sub render —
            // leaves the cache stale and getCurrentSubtitleTrack() reporting
            // the old id. Run before applyInitialTrackSelections() so an
            // explicit initial selection still wins.
            syncCurrentSubtitleIdFromSelection(tracks)
            applyInitialTrackSelections()
            // A track change can re-initialize the codec under a different
            // name (e.g. adaptive switch from HEVC to AV1). Clear stale
            // decoder names so getTechnicalInfo() doesn't report the
            // previous codec until the next onVideoDecoderInitialized fires.
            videoDecoderName = null
            audioDecoderName = null
        }
    }

    private val progressRunnable = object : Runnable {
        override fun run() {
            val p = player ?: return
            val positionMs = p.currentPosition
            val durationMs = p.duration
            val bufferedMs = p.bufferedPosition

            val positionSec = positionMs / 1000.0
            val durationSec = if (durationMs > 0) durationMs / 1000.0 else 0.0
            val cacheSec = if (bufferedMs > positionMs) (bufferedMs - positionMs) / 1000.0 else 0.0

            onProgress(mapOf(
                "position" to positionSec,
                "duration" to durationSec,
                "progress" to if (durationSec > 0) positionSec / durationSec else 0.0,
                "cacheSeconds" to cacheSec
            ))

            mainHandler.postDelayed(this, PROGRESS_INTERVAL_MS)
        }
    }

    init {
        setBackgroundColor(Color.BLACK)

        // SurfaceView (not TextureView): frames composite straight from the
        // decoder via SurfaceFlinger, so the codec's native video scaler
        // applies the crop rectangle — decoder block padding (the green bar
        // some files showed) never reaches the display, and the HDR/DV path
        // stays available (TextureView pulls frames through the app's GPU,
        // which forces SDR). Aspect is handled by sizing the surface with
        // explicit pixel dimensions in updateVideoSurfaceLayout() — never
        // MATCH_PARENT — so neither Yoga nor the platform compositor (the
        // failure that originally pushed this view onto TextureView) has
        // anything to override.
        playerView = LayoutInflater.from(context).inflate(
            R.layout.exoplayer_player_view,
            this,
            false,
        ) as PlayerView
        playerView.layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        )
        // Zoom-to-fill sizes the surface beyond the parent's bounds; let the
        // overflow render instead of clipping to the content frame.
        (playerView as? ViewGroup)?.clipChildren = false
        (playerView.videoSurfaceView?.parent as? ViewGroup)?.clipChildren = false
        subtitleView = playerView.subtitleView
        addView(playerView)
        playerView.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
            updateVideoSurfaceLayout()
        }
    }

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

    // MARK: - Video Loading

    fun loadVideo(config: VideoLoadConfig) {
        if (currentUrl == config.url && currentLoop == config.loop) return
        // NOTE: unlike the chrome engine (ExoPlayerEngine.load), this view
        // keeps one player instance across in-mount URL swaps. Episodes get a
        // fresh mount here, and onTracksReady is once-per-view by contract
        // (the subtitle resolver relies on it), so a rebuild-per-load would
        // change that. Revisit together if the in-place handover ever shows
        // the next-episode swap stall the chrome saw.
        currentUrl = config.url
        currentLoop = config.loop
        pendingConfig = config
        ensurePlayer()
        loadInternal(config)
    }

    private fun ensurePlayer() {
        if (player != null) return

        val loadControl = buildLoadControl()

        // Bitstream (passthrough) capable sinks change the renderer ordering:
        // when the HDMI sink (or on-device decoder) accepts E-AC-3 / E-AC-3 JOC
        // (Dolby Atmos), MediaCodecAudioRenderer + DefaultAudioSink hand the
        // untouched bitstream to AudioTrack and the audio hardware decodes it —
        // the only path that preserves Atmos. FFmpeg cannot do this; it decodes
        // to PCM, which silently strips Atmos metadata. So on passthrough-capable
        // output, extensions go AFTER the platform renderers (ON, not PREFER) so
        // AC3/EAC3 reach MediaCodec first. On PCM-only output we keep PREFER so
        // the FFmpeg decoder (DTS / TrueHD / AC-4 / WMA / etc.) still takes over
        // when MediaCodec doesn't ship a hardware decoder for the format.
        // Either way, formats only the extension supports still fall through to
        // FFmpeg via supportsFormat() — the ordering only decides the formats
        // both claim.
        val audioCaps =
            androidx.media3.exoplayer.audio.AudioCapabilities.getCapabilities(context)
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
                "DTSHD=${audioCaps.supportsEncoding(C.ENCODING_DTS_HD)})"
        )
        val renderersFactory = androidx.media3.exoplayer.DefaultRenderersFactory(context)
            .setExtensionRendererMode(
                if (bitstreamCapable) {
                    androidx.media3.exoplayer.DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON
                } else {
                    androidx.media3.exoplayer.DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER
                }
            )
            .setEnableDecoderFallback(true)
            // On bitstream-capable output MediaCodecAudioRenderer precedes
            // FfmpegAudioRenderer and wins every DTS track the platform claims
            // a decoder for. Vendor DTS decoders (Amlogic's
            // c2.amlogic.audio.decoder.dtshd among them) fail on DTS-HD
            // extension frames — "process Invalid dts frame" — and output
            // silence without throwing, so neither decoder fallback nor
            // recoverFromAudioRendererError ever fires. Excluding the platform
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
                /* handleAudioFocus = */ true
            )
            .build()

        exo.addListener(playerListener)
        exo.addAnalyticsListener(analyticsListener)
        exo.repeatMode = Player.REPEAT_MODE_OFF
        exo.videoScalingMode = C.VIDEO_SCALING_MODE_SCALE_TO_FIT
        // Re-apply the retained mute flag: a fresh ExoPlayer always starts at
        // full volume, which would contradict the state JS still holds.
        exo.volume = if (isMuted) 0f else 1f
        player = exo
        playerView.player = exo

        applySubtitleStyle()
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

    private fun loadInternal(config: VideoLoadConfig) {
        val p = player ?: return
        p.repeatMode = if (config.loop) Player.REPEAT_MODE_ONE else Player.REPEAT_MODE_OFF

        // The headers go only to the stream's host and port; an http to https redirect is followed.
        val httpFactory = UpgradeRedirectDataSource.Factory(config.headers ?: emptyMap(), config.url)
        val dataSourceFactory = DefaultDataSource.Factory(context, httpFactory)

        val mediaItem = buildMediaItem(config)

        val sourceFactory = DefaultMediaSourceFactory(dataSourceFactory)
        mediaSourceFactory = sourceFactory
        val mediaSource = sourceFactory.createMediaSource(mediaItem)

        // Resolve the resume position once and hand it to setMediaSource() so
        // ExoPlayer prepares from that position directly. Calling prepare()
        // first (which buffers from 0) and seekTo() afterwards makes the
        // opening seconds replay from the start before jumping to the resume
        // point — the "repeats the first few seconds" symptom. C.TIME_UNSET
        // falls back to the media's default start position (0).
        val startMs = config.startPosition?.let { sp ->
            if (sp > 0) (sp * 1000).toLong() else C.TIME_UNSET
        } ?: C.TIME_UNSET

        loadStartPositionMs = if (startMs != C.TIME_UNSET) startMs else 0L

        p.setMediaSource(mediaSource, startMs)
        p.prepare()

        if (config.autoplay) {
            p.play()
        }

        onLoad(mapOf("url" to config.url))
        startProgressLoop()
    }

    private fun buildMediaItem(config: VideoLoadConfig): MediaItem {
        val builder = MediaItem.Builder().setUri(config.url)

        // External subtitles: add as side-loaded SubtitleConfigurations.
        // MIME-type sniffed from the file extension. The URL is stamped into
        // the config's id so it reaches Format.id in the track list — the
        // JS resolver matches external subs by that URL (mpv's
        // external-filename equivalent).
        val subs = config.externalSubtitles
        if (!subs.isNullOrEmpty()) {
            val subtitleConfigs = subs.mapNotNull { subUrl ->
                val mime = mimeTypeForSubtitleUrl(subUrl) ?: return@mapNotNull null
                MediaItem.SubtitleConfiguration.Builder(Uri.parse(subUrl))
                    .setMimeType(mime)
                    .setId(SIDELOAD_ID_PREFIX + subUrl)
                    .setSelectionFlags(C.SELECTION_FLAG_DEFAULT)
                    .build()
            }
            if (subtitleConfigs.isNotEmpty()) {
                sideLoadedSubs = subtitleConfigs
                builder.setSubtitleConfigurations(subtitleConfigs)
            } else {
                sideLoadedSubs = emptyList()
            }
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

    // MARK: - Playback Controls

    fun play() {
        player?.play()
    }

    fun pause() {
        player?.pause()
    }

    fun destroy() {
        stopProgressLoop()
        player?.release()
        player = null
        playerView.player = null
        tracksReadyFired = false
        currentUrl = null
        currentLoop = false
        loadStartPositionMs = 0L
        sideLoadedSubs = emptyList()
        subtitleTrackList = emptyList()
        audioTrackList = emptyList()
        currentSubtitleId = 0
        currentAudioId = 0
        videoDecoderName = null
        audioDecoderName = null
        cumulativeDroppedFrames = 0
    }

    fun seekTo(positionSec: Double) {
        val targetMs = (positionSec * 1000).toLong()
        // Drop the redundant initial seek that mirrors the resume position we
        // already applied via setMediaSource() — see loadInternal. Only the
        // first seek after load is eligible, so a genuine seek to ~the start
        // later on still works.
        if (loadStartPositionMs > 0 && Math.abs(targetMs - loadStartPositionMs) < 1000L) {
            loadStartPositionMs = 0L
            return
        }
        loadStartPositionMs = 0L
        player?.seekTo(targetMs)
    }

    fun seekBy(offsetSec: Double) {
        val p = player ?: return
        val target = (p.currentPosition + offsetSec * 1000).coerceAtLeast(0.0)
        p.seekTo(target.toLong())
    }

    fun setSpeed(speed: Double) {
        player?.playbackParameters = PlaybackParameters(speed.toFloat())
    }

    /**
     * Mute the player itself; the device volume is left untouched.
     *
     * The flag is retained so it survives player re-creation (next episode,
     * bitrate change, track re-negotiation). Without it the new ExoPlayer would
     * come back at full volume while JS still believes playback is muted.
     */
    fun setMute(muted: Boolean) {
        isMuted = muted
        player?.volume = if (muted) 0f else 1f
    }

    fun getSpeed(): Float {
        return player?.playbackParameters?.speed ?: 1f
    }

    fun isPaused(): Boolean {
        // Mirror MPV's intent-based `pause` property: playWhenReady is the
        // "should be playing" flag and is unaffected by buffering, unlike
        // isPlaying which is false during STATE_BUFFERING. Using isPlaying here
        // reported paused during every rebuffer even though the user hadn't
        // paused.
        return player?.playWhenReady == false
    }

    fun getCurrentPosition(): Double {
        return (player?.currentPosition ?: 0L) / 1000.0
    }

    fun getDuration(): Double {
        val d = player?.duration ?: 0L
        return if (d > 0) d / 1000.0 else 0.0
    }

    // MARK: - Track Mapping (1-based IDs to match MPV's contract)

    data class TrackEntry(
        val id: Int,          // 1-based JS-facing ID
        val trackGroupIndex: Int,
        val trackIndex: Int,
        val format: Format,
        val externalFilename: String? = null,
    )

    private fun rebuildTrackMaps(tracks: Tracks?) {
        if (tracks == null) return

        val subtitles = mutableListOf<TrackEntry>()
        val audios = mutableListOf<TrackEntry>()

        tracks.groups.forEachIndexed { groupIndex, group ->
            val rendererType = group.type
            // Skip groups that have no tracks the player supports
            for (trackIdx in 0 until group.length) {
                if (!group.isTrackSupported(trackIdx)) continue
                val format = group.getTrackFormat(trackIdx)
                val entry = TrackEntry(
                    id = 0, // assigned per-list below
                    trackGroupIndex = groupIndex,
                    trackIndex = trackIdx,
                    format = format
                )
                when (rendererType) {
                    C.TRACK_TYPE_TEXT -> subtitles.add(
                        entry.copy(
                            externalFilename = sideLoadedSubs
                                .firstOrNull { it.id == format.id }
                                ?.uri
                                ?.toString(),
                        ),
                    )
                    C.TRACK_TYPE_AUDIO -> audios.add(entry)
                    else -> { /* video / metadata ignored */ }
                }
            }
        }

        // Assign 1-based IDs per track kind.
        subtitles.forEachIndexed { i, e -> subtitles[i] = e.copy(id = i + 1) }
        audios.forEachIndexed { i, e -> audios[i] = e.copy(id = i + 1) }

        subtitleTrackList = subtitles
        audioTrackList = audios
    }

    /**
     * Mirror the player's actually-selected text track into [currentSubtitleId].
     * Must run after [rebuildTrackMaps] so the 1-based IDs in [subtitleTrackList]
     * are current for this [tracks] snapshot. Falls back to 0 (subs off) when no
     * text track is selected.
     */
    private fun syncCurrentSubtitleIdFromSelection(tracks: Tracks) {
        val groups = tracks.groups
        val selected = subtitleTrackList.firstOrNull { entry ->
            groups[entry.trackGroupIndex].isTrackSelected(entry.trackIndex)
        }
        currentSubtitleId = selected?.id ?: 0
    }

    private fun applyInitialTrackSelections() {
        val p = player ?: return
        val cfg = pendingConfig ?: return

        // Initial subtitle/audio selection by 1-based ID.
        if (cfg.initialAudioId != null && cfg.initialAudioId > 0) {
            setAudioTrack(cfg.initialAudioId)
        }
        // Only disable text when JS asked for no subtitle (id 0) or passed an
        // explicit id. When initialSubtitleId is absent the JS layer defers
        // selection to onTracksReady (it resolves by URL identity via
        // getSubtitleTracks) — disabling here would kill Media3's auto-pick of
        // the SELECTION_FLAG_DEFAULT sidecar before that resolves, and the
        // notFound fallback would leave subtitles off entirely.
        if (cfg.initialSubtitleId != null) {
            if (cfg.initialSubtitleId <= 0) {
                disableSubtitles()
            } else {
                setSubtitleTrack(cfg.initialSubtitleId)
            }
        }

        // Only apply once per source load.
        pendingConfig = null
    }

    // MARK: - Subtitle Controls

    fun getSubtitleTracks(): List<Map<String, Any>> {
        return subtitleTrackList.map { entry ->
            val map = mutableMapOf<String, Any>(
                "id" to entry.id,
                "title" to (entry.format.label ?: ""),
                "lang" to (entry.format.language ?: "")
            )
            // Mirror mpv's external / external-filename fields for side-loaded
            // tracks (stamped into Format.id at build time — see
            // SIDELOAD_ID_PREFIX). The JS resolver matches a Jellyfin External
            // sub to a player track by that URL; without these fields every
            // external sub resolves notFound and never renders.
            //
            // Media3's MergingMediaPeriod prefixes every merged Format.id with
            // its child source index (e.g. "1:sideload:<url>"), so strip that
            // before matching the application prefix.
            val formatId = stripMergingSourcePrefix(entry.format.id)
            if (formatId?.startsWith(SIDELOAD_ID_PREFIX) == true) {
                map["external"] = true
                map["externalFilename"] = formatId.removePrefix(SIDELOAD_ID_PREFIX)
            }
            map
        }
    }

    /**
     * Media3's MergingMediaPeriod prefixes every merged Format.id with the
     * child source index (e.g. "1:sideload:<url>"). Strip a leading numeric
     * source index so the application's SIDELOAD_ID_PREFIX matches. Returns
     * null for a null id and the id unchanged when there is no such prefix.
     */
    private fun stripMergingSourcePrefix(id: String?): String? {
        if (id == null) return null
        val colon = id.indexOf(':')
        return if (colon > 0 && id.substring(0, colon).all { it.isDigit() }) {
            id.substring(colon + 1)
        } else {
            id
        }
    }

    fun setSubtitleTrack(trackId: Int) {
        val p = player ?: return
        val entry = subtitleTrackList.firstOrNull { it.id == trackId } ?: return
        // entry.trackGroupIndex is from the last onTracksChanged snapshot;
        // a MediaItem rebuild (e.g. addSubtitleFile) can shift/shrink the
        // groups array before the next onTracksChanged refreshes it, so guard
        // against an out-of-bounds index rather than crashing.
        val matchedGroup = p.currentTracks.groups.getOrNull(entry.trackGroupIndex)?.mediaTrackGroup ?: return

        // setOverrideForType replaces any existing override of the same
        // track type — exactly what we want for single-track subtitle pickers.
        val params = p.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
            .setOverrideForType(TrackSelectionOverride(matchedGroup, entry.trackIndex))
            .build()
        p.trackSelectionParameters = params
        currentSubtitleId = trackId
    }

    fun disableSubtitles() {
        val p = player ?: return
        val params = p.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
            .build()
        p.trackSelectionParameters = params
        currentSubtitleId = 0
    }

    fun getCurrentSubtitleTrack(): Int = currentSubtitleId

    fun addSubtitleFile(url: String, select: Boolean) {
        val p = player ?: return
        val sourceFactory = mediaSourceFactory ?: return
        val mime = mimeTypeForSubtitleUrl(url) ?: return
        val currentMediaItem = p.currentMediaItem ?: return
        val newSubConfig = MediaItem.SubtitleConfiguration.Builder(Uri.parse(url))
            .setMimeType(mime)
            .setId(SIDELOAD_ID_PREFIX + url)
            .setSelectionFlags(if (select) C.SELECTION_FLAG_DEFAULT else 0)
            .build()

        // Rebuild with the full accumulated list so previously loaded
        // side-loaded subs (from VideoLoadConfig.externalSubtitles or
        // earlier addSubtitleFile calls) survive.
        val combined = sideLoadedSubs + newSubConfig
        sideLoadedSubs = combined

        val rebuilt = currentMediaItem.buildUpon()
            .setSubtitleConfigurations(combined)
            .build()

        val wasPlaying = p.isPlaying
        val pos = p.currentPosition
        p.setMediaSource(sourceFactory.createMediaSource(rebuilt), pos)
        p.prepare()
        if (wasPlaying) p.play()

        // Re-enabling text tracks alone isn't enough: a prior text override
        // (e.g. left in place by disableSubtitles, or set by setSubtitleTrack
        // before this add) survives the MediaItem rebuild and, since embedded
        // subtitle groups persist across it, would win over the new sub's
        // SELECTION_FLAG_DEFAULT. Clear any text override so the new default
        // sub is the one that renders.
        if (select) {
            val params = p.trackSelectionParameters.buildUpon()
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                .build()
            p.trackSelectionParameters = params
        }
    }

    // MARK: - Subtitle Positioning / Styling

    fun setSubtitlePosition(position: Int) {
        // position is 0-100 (MPV convention: 100 = bottom, 0 = top).
        // Map to SubtitleView's bottom-padding fraction. Reserve a small
        // margin so 100 doesn't hug the very bottom edge.
        val clamped = position.coerceIn(0, 100)
        subtitleBottomFraction = 0.95f - (clamped / 100f) * 0.87f
        applySubtitleStyle()
    }

    fun setSubtitleScale(scale: Double) {
        subtitleScale = scale.toFloat()
        applySubtitleStyle()
    }

    fun setSubtitleMarginY(margin: Int) {
        // Margin in px (approximate). SubtitleView only accepts a single
        // bottom-padding fraction, so convert via a heuristic (1px ≈ 0.1%
        // of view height, capped). Last-write-wins vs. setSubtitlePosition.
        val fraction = (margin / 1000f).coerceIn(0.02f, 0.95f)
        subtitleBottomFraction = fraction
        applySubtitleStyle()
    }

    fun setSubtitleAlignY(alignment: String) {
        subtitleAlignY = alignment
        if (alignment != "bottom") {
            subtitleBottomFraction = null
        }
        applySubtitleStyle()
    }

    fun setSubtitleFontSize(size: Int) {
        subtitleFontSizePct = size
        applySubtitleStyle()
    }

    fun setSubtitleColor(colorHex: String) {
        subtitleForegroundColor = parseColor(colorHex, subtitleForegroundColor)
        applySubtitleStyle()
    }

    fun setSubtitleFont(font: String) {
        subtitleTypeface = when (font) {
            "serif" -> Typeface.SERIF
            "monospace" -> Typeface.MONOSPACE
            "opendyslexic" -> loadOpenDyslexicTypeface()
            else -> Typeface.SANS_SERIF
        }
        applySubtitleStyle()
    }

    fun setSubtitleBackgroundColor(colorHex: String) {
        subtitleBackgroundColor = parseColor(colorHex, subtitleBackgroundColor)
        applySubtitleStyle()
    }

    fun setSubtitleBorderStyle(style: String) {
        subtitleBorderStyle = style
        applySubtitleStyle()
    }

    private fun loadOpenDyslexicTypeface(): Typeface {
        return try {
            Typeface.createFromAsset(context.assets, "fonts/OpenDyslexic-Regular.otf")
        } catch (error: Exception) {
            Log.w(TAG, "Failed to load OpenDyslexic font: ${error.message}")
            Typeface.SANS_SERIF
        }
    }

    private fun parseColor(hex: String, fallback: Int): Int {
        return try {
            when {
                hex.startsWith("#") && hex.length == 9 -> {
                    // #RRGGBBAA
                    val r = hex.substring(1, 3).toInt(16)
                    val g = hex.substring(3, 5).toInt(16)
                    val b = hex.substring(5, 7).toInt(16)
                    val a = hex.substring(7, 9).toInt(16)
                    Color.argb(a, r, g, b)
                }
                hex.startsWith("#") && hex.length == 7 -> Color.parseColor(hex)
                else -> fallback
            }
        } catch (_: Exception) {
            fallback
        }
    }

    private fun applySubtitleStyle() {
        val sv = subtitleView ?: return

        // Text size: explicit % wins; otherwise scale the default. The base
        // is calibrated to match MPV's look — MPV is the app's default
        // player, so its size is the established baseline users compare
        // against. MPV renders at sub-font-size 55 on libass's 720-normalized
        // canvas (~7.6% of frame height); Media3's DEFAULT_TEXT_SIZE_FRACTION
        // is 5.33% of view height. The 1.43 multiplier closes that gap
        // geometrically; on-device eyeballing may want a small tweak since
        // libass and Android font metrics differ slightly.
        val mpvMatchedBaseFraction = SubtitleView.DEFAULT_TEXT_SIZE_FRACTION * 1.5f
        val textSizeFraction = if (subtitleFontSizePct != null) {
            (subtitleFontSizePct!! / 100f) * mpvMatchedBaseFraction
        } else {
            mpvMatchedBaseFraction * subtitleScale
        }
        sv.setFractionalTextSize(textSizeFraction)

        // Vertical position: explicit fraction (from setSubtitlePosition /
        // setSubtitleMarginY) wins; otherwise fall back to alignY mapping.
        val alignYFraction = when (subtitleAlignY) {
            "top" -> 0.9f
            "center" -> 0.5f
            else -> 0.08f // bottom
        }
        val bottomFraction = subtitleBottomFraction ?: alignYFraction
        sv.setBottomPaddingFraction(bottomFraction.coerceIn(0.02f, 0.95f))

        // Edge / background style.
        val foreground = subtitleForegroundColor
        val edgeType: Int
        val backgroundColor: Int
        when (subtitleBorderStyle) {
            "background-box" -> {
                edgeType = CaptionStyleCompat.EDGE_TYPE_NONE
                // The padded span draws the background. Leaving CaptionStyle's
                // background transparent avoids a second box tight to glyphs.
                backgroundColor = Color.TRANSPARENT
            }
            else -> {
                // "outline-and-shadow"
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
            subtitleTypeface
        )
        // applySubtitleCues converts authored text spans to plain text before
        // setting the app-controlled cue window color. Embedded styles must
        // remain enabled or Media3 also strips that window color.
        sv.setApplyEmbeddedStyles(true)
        sv.setApplyEmbeddedFontSizes(false)
        sv.setStyle(style)
        applySubtitleCues()
    }

    private fun applySubtitleCues() {
        val sv = subtitleView ?: return
        val useBackground =
            subtitleBorderStyle == "background-box" && Color.alpha(subtitleBackgroundColor) > 0

        val windowColor = if (useBackground) {
            subtitleBackgroundColor
        } else {
            Color.TRANSPARENT
        }
        val styledCues = currentSubtitleCues.map { cue ->
            val cueText = cue.text ?: return@map cue
            // Media3's cue window is one box around the complete multiline cue.
            // Unlike per-line spans, translucent padding cannot overlap and
            // compound its opacity between adjacent lines.
            cue.buildUpon()
                .setWindowColor(windowColor)
                .setText(cueText.toString())
                .build()
        }

        sv.setCues(styledCues)
    }

    // MARK: - Audio Track Controls

    fun getAudioTracks(): List<Map<String, Any>> {
        return audioTrackList.map { entry ->
            // channelCount is Format.NO_VALUE (-1) when unknown — report 0.
            val channels = if (entry.format.channelCount == Format.NO_VALUE) 0
                else entry.format.channelCount
            mapOf(
                "id" to entry.id,
                "title" to (entry.format.label ?: ""),
                "lang" to (entry.format.language ?: ""),
                "codec" to (entry.format.sampleMimeType ?: ""),
                "channels" to channels
            )
        }
    }

    fun setAudioTrack(trackId: Int) {
        val p = player ?: return
        val entry = audioTrackList.firstOrNull { it.id == trackId } ?: return
        // entry.trackGroupIndex is from the last onTracksChanged snapshot;
        // a MediaItem rebuild (e.g. addSubtitleFile) can shift/shrink the
        // groups array before the next onTracksChanged refreshes it, so guard
        // against an out-of-bounds index rather than crashing.
        val matchedGroup = p.currentTracks.groups.getOrNull(entry.trackGroupIndex)?.mediaTrackGroup ?: return

        val params = p.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
            .setOverrideForType(TrackSelectionOverride(matchedGroup, entry.trackIndex))
            .build()
        p.trackSelectionParameters = params
        currentAudioId = trackId
    }

    fun getCurrentAudioTrack(): Int = currentAudioId

    // MARK: - Video Scaling

    private fun updateVideoSurfaceLayout() {
        val aspectRatio = currentVideoAspectRatio ?: return
        val surface = playerView.videoSurfaceView as? SurfaceView ?: return
        val viewWidth = playerView.width
        val viewHeight = playerView.height
        if (viewWidth <= 0 || viewHeight <= 0 || !aspectRatio.isFinite()) return

        val viewAspectRatio = viewWidth.toFloat() / viewHeight

        // Explicit pixel dimensions (never MATCH_PARENT) so neither Yoga nor
        // the platform compositor has anything to override — the failure that
        // originally pushed this view onto TextureView. CENTER gravity keeps
        // letterbox/pillarbox bands showing this view's black background.
        // Rounded, not truncated: 1920 / 2.4f is 799.99994, and a 799 px surface
        // makes the scaler resample all 800 lines of the film.
        val surfaceWidth: Int
        val surfaceHeight: Int

        if (isZoomedToFill) {
            // Zoom: fill the constraining dimension, crop the overflow.
            if (aspectRatio > viewAspectRatio) {
                surfaceHeight = viewHeight
                surfaceWidth = (viewHeight * aspectRatio).roundToInt()
            } else {
                surfaceWidth = viewWidth
                surfaceHeight = (viewWidth / aspectRatio).roundToInt()
            }
        } else {
            // Fit: match the constraining dimension, letterbox the rest.
            if (aspectRatio > viewAspectRatio) {
                surfaceWidth = viewWidth
                surfaceHeight = (viewWidth / aspectRatio).roundToInt()
            } else {
                surfaceHeight = viewHeight
                surfaceWidth = (viewHeight * aspectRatio).roundToInt()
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

    fun setZoomedToFill(zoomed: Boolean) {
        isZoomedToFill = zoomed
        updateVideoSurfaceLayout()
    }

    fun isZoomedToFill(): Boolean = isZoomedToFill

    // MARK: - Technical Info

    fun getTechnicalInfo(): Map<String, Any> {
        val p = player ?: return emptyMap()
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

        // Dropped frames — populated by analyticsListener.onDroppedVideoFrames.
        if (cumulativeDroppedFrames > 0) {
            info["droppedFrames"] = cumulativeDroppedFrames
        }

        // Decoder info — populated by analyticsListener.onVideo/AudioDecoderInitialized.
        // For ExoPlayer this replaces MPV's voDriver/hwdec pairing. The
        // FFmpeg extension reports names beginning with "FFmpeg", which we
        // classify as software; everything else is MediaCodec (hardware).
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
            // FPS: Format.NO_VALUE (-1f) means unknown — omit so the
            // overlay skips the row instead of showing "-1".
            if (f.frameRate > 0f) {
                info["fps"] = f.frameRate.toDouble()
            }
            // Bitrate: prefer average, fall back to peak. Both can be
            // NO_VALUE for adaptive HLS renditions — omit when unknown
            // rather than reporting 0 Kbps.
            val vBitrate = if (f.averageBitrate != Format.NO_VALUE) {
                f.averageBitrate
            } else {
                f.peakBitrate
            }
            if (vBitrate != Format.NO_VALUE && vBitrate > 0) {
                info["videoBitrate"] = vBitrate.toDouble()
            }

            // Raw codec tag from the container (e.g. "hev1.2.4.L153.B0").
            // Carries profile / tier / level / constraint bytes — power
            // users can decode it manually to see why a stream hit our
            // HEVC level cap.
            f.codecs?.let { info["videoCodecs"] = it }

            // HDR / color metadata. Format.colorInfo is the authoritative
            // source — the file/Jellyfin may claim HDR but the player is
            // what decides whether the decoder+surface path is HDR-capable.
            f.colorInfo?.let { ci ->
                val hdr = deriveHdrFormat(ci)
                if (hdr != null) info["hdrFormat"] = hdr
                colorSpaceName(ci.colorSpace)?.let { info["colorSpace"] = it }
                colorRangeName(ci.colorRange)?.let { info["colorRange"] = it }
                colorTransferName(ci.colorTransfer)?.let { info["colorTransfer"] = it }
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

        return info
    }

    /**
     * Map the active color transfer to a human-readable HDR format string.
     * Returns null for SDR / unknown so the overlay can skip the row.
     *
     * HDR10 vs HDR10+ distinction isn't possible from Format alone in
     * Media3 — HDR10+ is signaled via ST2094-40 SEI metadata which isn't
     * exposed on Format. Both report as "HDR10" here; that matches what
     * Media3 actually decodes (no HDR10+ tone-mapping).
     */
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

    private fun pickFormat(tracks: Tracks, type: Int): Format? {
        val group = tracks.groups.firstOrNull { it.type == type } ?: return null
        // Selected track wins.
        for (i in 0 until group.length) {
            if (group.isTrackSelected(i)) return group.getTrackFormat(i)
        }
        // Otherwise the first supported track.
        for (i in 0 until group.length) {
            if (group.isTrackSupported(i)) return group.getTrackFormat(i)
        }
        return null
    }

    // MARK: - Progress Loop

    private fun startProgressLoop() {
        stopProgressLoop()
        mainHandler.postDelayed(progressRunnable, PROGRESS_INTERVAL_MS)
    }

    private fun stopProgressLoop() {
        mainHandler.removeCallbacks(progressRunnable)
    }

    // MARK: - Cleanup

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        destroy()
    }
}
