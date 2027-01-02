package expo.modules.mpvplayer

import android.content.Context
import android.content.res.AssetManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.system.Os
import android.util.Log
import android.view.Surface
import android.view.SurfaceView
import android.view.View
import androidx.annotation.RequiresApi
import androidx.annotation.VisibleForTesting
import expo.modules.mpvplayer.nativeplayer.MpvOwnership
import expo.modules.mpvplayer.nativeplayer.engine.PlayerEngine
import expo.modules.mpvplayer.nativeplayer.engine.TransportEngine
import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig
import java.io.File
import java.io.FileOutputStream
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference
import org.json.JSONArray
import org.json.JSONException

internal fun normalizeVideoDimensions(width: Int, height: Int, rotation: Int): Pair<Int, Int> {
    val normalizedRotation = ((rotation % 360) + 360) % 360
    return if (normalizedRotation == 90 || normalizedRotation == 270) {
        height to width
    } else {
        width to height
    }
}

/**
 * mpv `sub-font` for a subtitle font setting. "System" names mpv's own default
 * rather than writing an empty family: an empty `sub-font` drops the default
 * and leaves libass to pick a face glyph by glyph.
 */
internal fun mpvSubtitleFont(font: String): String = when (font) {
    "System" -> "sans-serif"
    "sans-serif" -> "Roboto"
    "serif" -> "Noto Serif"
    "monospace" -> "Droid Sans Mono"
    "opendyslexic" -> "OpenDyslexic"
    else -> font
}

/**
 * MPV renderer that wraps libmpv for video playback.
 * This mirrors the iOS MPVLayerRenderer implementation.
 */
class MPVLayerRenderer(
    private val context: Context,
    private val voDriver: String = "gpu-next",
) : PlayerEngine, MPVLib.EventObserver {
    
    companion object {
        private const val TAG = "MPVLayerRenderer"

        // Shown under the player's own "Playback error" title, like ExoPlayer's messages.
        internal const val LOAD_FAILED_ERROR = "mpv could not load the media"
        internal const val START_FAILED_ERROR = "Failed to start renderer"

        // Property observation format types
        const val MPV_FORMAT_NONE = 0
        const val MPV_FORMAT_STRING = 1
        const val MPV_FORMAT_OSD_STRING = 2
        const val MPV_FORMAT_FLAG = 3
        const val MPV_FORMAT_INT64 = 4
        const val MPV_FORMAT_DOUBLE = 5
        const val MPV_FORMAT_NODE = 6

        // How long the UI thread waits for mpv, to take or let go of a surface
        // or to read a value. Well under the 5 s after which Android reports an ANR.
        private const val UI_TIMEOUT_MS = 2000L

        // The same for any other thread. A TV bringing up a decoder can take
        // seconds, and a track list given up on reads as a file without tracks.
        private const val BACKGROUND_TIMEOUT_MS = 15_000L

        // A teardown takes hundreds of ms on a slow TV. Past this, mpv hangs.
        private const val TEARDOWN_TIMEOUT_MS = 5000L

        // Where the embedded view reads from; see readOffMain().
        private val readExecutor = Executors.newSingleThreadExecutor { task ->
            Thread(task, "mpv-view-reads").apply { isDaemon = true }
        }

        // How long the surface must stay gone before video decoding stops. A
        // PiP transition destroys and recreates the surface within a second,
        // and each track switch costs a seek: only a real lock or background
        // gets there.
        const val AUDIO_ONLY_DELAY_MS = 3_000L

        // One writer for the CA file, off the main thread; see start().
        private val caFileExecutor = Executors.newSingleThreadExecutor { task ->
            Thread(task, "mpv-ca-file").apply { isDaemon = true }
        }
    }

    private fun isTvDevice(): Boolean {
        return DeviceKind.isTelevision(context)
    }

    /**
     * True only on the Android emulator. Its goldfish/ranchu MediaCodec can't bind a
     * decode output surface (decode opens with surface 0x0): HEVC then fails cleanly and
     * mpv auto-falls-back to software, but H.264 "opens" deceptively and wedges the core
     * (no fallback) — black video, then any command (seek/pause) deadlocks the UI thread
     * → ANR. We force software decoding here.
     *
     * Only QEMU/SDK-exclusive signals are checked so a real device can never match — a
     * false positive would needlessly drop shipping hardware to software decoding. The
     * emulator reports ro.hardware=goldfish|ranchu, an sdk_* product, or a generic/
     * emulator build fingerprint, none of which appear on real devices.
     */
    private fun isEmulator(): Boolean {
        val hardware = Build.HARDWARE.lowercase()
        if (hardware == "goldfish" || hardware == "ranchu") return true

        val product = Build.PRODUCT
        if (product == "sdk" || product.startsWith("sdk_")) return true

        val fingerprint = Build.FINGERPRINT
        return fingerprint.startsWith("generic") ||
            fingerprint.contains("emulator", ignoreCase = true)
    }

    override var delegate: TransportEngine.Delegate? = null
    
    private val mainHandler = Handler(Looper.getMainLooper())

    // The latest surface size not yet handed to mpv; see updateSurfaceSize.
    private val pendingSurfaceSize = AtomicReference<String?>(null)
    
    private var surface: Surface? = null
    @Volatile private var isRunning = false
    @Volatile private var pendingOwnershipToken: Any? = null
    @Volatile private var activeOwnershipToken: Any? = null

    /**
     * Set by a preview's embedded view: how it gives mpv up when a player
     * wants it (it stops this renderer, which hands the token over).
     * Null for the player screen, whose film is never asked. Read at claim time.
     */
    var onPreempted: (() -> Unit)? = null

    /**
     * mpv plays as soon as it starts: set before [start] for a file that opens
     * paused, or a "playing" goes out before the pause, and the media session
     * takes the audio focus from another app on it.
     */
    var startPaused: Boolean = false

    // This renderer's own mpv handle. Per-instance (not singleton) — each
    // player screen gets a fresh mpv handle, which stop() hands to the
    // teardown thread to stop and destroy (tearDownMpv). Only one player
    // renders at a time; the next one can start while the last handle is
    // still being destroyed on its own thread.
    @Volatile private var mpv: MPVLib? = null

    /** Retained across mpv re-creation; see setMute. */
    private var isMuted = false
    // Replaced with every mpv instance, see start().
    @Volatile private var controls = MpvControlQueue()

    // Cached state
    private var cachedPosition: Double = 0.0
    private var cachedDuration: Double = 0.0
    private var cachedCacheSeconds: Double = 0.0
    private var _isPaused: Boolean = true
    @Volatile private var _isLoading: Boolean = false
    // Whether playback was intended to be running when recovery kicked in.
    // Set by recoverVideoOutput's caller so the post-reload state follows the
    // user's intent (resume) instead of assuming paused.
    override var playbackResumeIntent: Boolean = false
    private var _playbackSpeed: Double = 1.0
    @Volatile private var isReadyToSeek: Boolean = false

    // Progress update throttling - CRITICAL for performance!
    // DO NOT REMOVE THIS THROTTLE - it is essential for battery life and CPU efficiency.
    //
    // Without throttling, time-pos fires every video frame (24+ times/sec at 24fps).
    // Each update crosses the React Native JS bridge, which is expensive on mobile.
    // Even if the JS side does nothing, 24+ bridge calls/sec wastes CPU and battery.
    //
    // Throttling to 1 update/sec during normal playback is sufficient for:
    // - Progress bar updates (users can't perceive 1-second granularity)
    // - Playback position tracking
    // - Any JS-side logic that needs current position
    //
    // During seeking, we bypass the throttle for responsive scrubbing.
    // This optimization reduced CPU usage by ~50% for downloaded file playback.
    private var lastProgressUpdateTime: Long = 0
    @Volatile private var _isSeeking: Boolean = false
    @Volatile private var seekReportGeneration = 0L
    @Volatile private var seekReportRequestId: Long? = null
    // The id of the last seek mpv was sent; the one above may still wait in the queue.
    @Volatile private var sentSeekReportRequestId: Long? = null
    @Volatile private var activeSeekReportRequestId: Long? = null
    // Which file the position values belong to; see MpvLoadGenerations.
    private val loadGenerations = MpvLoadGenerations()
    // A play or pause asked for before the first load; see MpvStartupPause.
    private val startupPause = MpvStartupPause()

    /** Whether the last play or pause sent to mpv was a pause; [isPausedState] follows mpv's events, later. */
    val lastRequestPaused: Boolean
        get() = startupPause.lastRequestPaused == true
    internal val startFallback = MpvStartFallback(
        schedule = { task, delayMs -> mainHandler.postDelayed(task, delayMs) },
        unschedule = mainHandler::removeCallbacks,
        seekToKeyframe = { seconds ->
            Log.i(TAG, "No image yet from the exact start at $seconds: starting on the keyframe before it")
            seekInFile(seekReportRequestId) { it.command(mpvSeekTo(seconds, exact = false)) }
        },
    )
    // Event thread: position updates dropped while a load waited for its file.
    private var skippedReplacedFileUpdates = 0
    // libmpv can announce one EOF through both the property and END_FILE.
    private var didNotifyPlaybackEnd: Boolean = false
    
    // Video dimensions
    private var _videoWidth: Int = 0
    private var _videoHeight: Int = 0
    private var _videoRotation: Int = 0
    
    override val videoWidth: Int
        get() = _videoWidth

    override val videoHeight: Int
        get() = _videoHeight

    /** mpv renders subtitles into the video surface — no separate overlay view. */
    override val subtitleOverlay: View? = null
    
    // Current video config
    private var currentUrl: String? = null
    private var currentHeaders: Map<String, String>? = null
    // How mpv reaches the file it was told to open last. Set on the control queue, and like that
    // queue replaced with every mpv instance: one that hung must not close the next one's.
    @Volatile private var streamAccess = MpvStreamAccessSlot()
    // With the load they belong to, so that no other file takes them.
    private val pendingExternalSubtitles = AtomicReference<Pair<Long, List<String>>?>()
    // Persistent record of the external subtitle URLs attached to the
    // current item. pendingExternalSubtitles above is a one-shot staging
    // list: load() fills it and the FILE_LOADED handler drains it via
    // sub-add, so it is always empty by the time a resume-recovery reload
    // runs. This copy survives that drain so recoverVideoOutput() can hand
    // the same sidecar URLs back to load() and the tracks re-attach after
    // the decoder reset.
    private var activeExternalSubtitles: List<String> = emptyList()
    @Volatile private var initialSubtitleId: Int? = null
    @Volatile private var initialAudioId: Int? = null

    // Whether mpv's aid and sid are those of the file opened last: from its
    // MPV_EVENT_FILE_LOADED on. Until then the two above say what it will play.
    @Volatile private var tracksSelected = false
    private var currentLoop: Boolean = false
    // The reloads below rebuild the config: a channel stays one (start=none).
    private var currentIsLive: Boolean = false
    
    override val isPausedState: Boolean
        get() = _isPaused

    override val currentPosition: Double
        get() = cachedPosition

    override val duration: Double
        get() = cachedDuration
    
    /** True on Android TV form-factor devices. Drives both the hwdec selection
     *  in [start] and the TV-only resume-recovery gating. Computed once from
     *  the system UI mode. */
    override val isTv: Boolean = isTvDevice()

    private val gpuPadding = MpvGpuPadding(
        voDriver = voDriver,
        directDecoding = isTv && !isEmulator(),
        warn = { Log.w(TAG, it) },
    )

    override fun start(
        owner: PlayerEngine.Owner,
        onStarted: () -> Unit,
    ) {
        if (isRunning || pendingOwnershipToken != null) return
        startupPause.started()
        controls = MpvControlQueue()
        videoTrack = videoTrackOn(controls)
        streamAccess = MpvStreamAccessSlot()
        val mpvOwner = when (owner) {
            PlayerEngine.Owner.EMBEDDED_VIEW -> MpvOwnership.Owner.EMBEDDED_VIEW
            PlayerEngine.Owner.NATIVE_SESSION -> MpvOwnership.Owner.NATIVE_SESSION
        }
        val ownershipToken = Any()
        pendingOwnershipToken = ownershipToken

        MpvOwnership.claim(mpvOwner, ownershipToken, onPreempted = onPreempted) {
            // Reading the CA store parses every certificate, so it runs off
            // the main thread, and before mpv exists: no https open beats it.
            caFileExecutor.execute {
                MpvTrustAnchors.exportThen({
                    val startedAt = SystemClock.elapsedRealtime()
                    MpvTrustAnchors.write(
                        context.noBackupFilesDir,
                        MpvTrustAnchors::androidCertificates,
                    ) { Log.w(TAG, it) }.also { file ->
                        val state = if (file != null) "ready" else "missing"
                        Log.i(TAG, "CA file for mpv $state in ${SystemClock.elapsedRealtime() - startedAt} ms")
                    }
                }, { Log.w(TAG, it) }) { caFile ->
                    val startAction = Runnable {
                        if (pendingOwnershipToken !== ownershipToken) {
                            MpvOwnership.release(ownershipToken)
                            return@Runnable
                        }
                        pendingOwnershipToken = null
                        activeOwnershipToken = ownershipToken
                        startOwned(mpvOwner, caFile?.path, onStarted)
                    }
                    mainHandler.post(startAction)
                }
            }
        }
    }

    private fun startOwned(
        owner: MpvOwnership.Owner,
        caFile: String?,
        onStarted: () -> Unit,
    ) {
        try {
            // Per-instance handle — see class-level comment. Each player gets
            // its own mpv; stop() destroys it.
            val mpv = MPVLib.create(context)
            this.mpv = mpv
            mpv.addObserver(this)

            // mpv config directory — used by the config-dir option below and
            // as XDG_CONFIG_HOME for fontconfig.
            val mpvDir = File(context.getExternalFilesDir(null) ?: context.filesDir, "mpv")
            if (!mpvDir.exists()) mpvDir.mkdirs()

            // Point fontconfig (new in libmpv 1.0) at writable app dirs so it
            // persists its font index across runs instead of re-walking
            // /system/fonts on every subtitle/seek event. Each rebuild costs
            // ~1-2 s and ~10-30 MB of scudo:primary memory that scudo then
            // holds onto. Without this we see "No usable fontconfig
            // configuration file found, using fallback" on every re-init.
            try {
                val cacheDir = context.cacheDir.absolutePath
                val configDir = (context.getExternalFilesDir(null) ?: context.filesDir).absolutePath
                Os.setenv("XDG_CACHE_HOME", cacheDir, true)
                Os.setenv("XDG_CONFIG_HOME", configDir, true)
                Os.setenv("HOME", configDir, true)
            } catch (e: Exception) {
                Log.w(TAG, "Could not set XDG/HOME env for fontconfig: ${e.message}")
            }

            copyFontsToConfigDir(mpvDir)

            mpv?.setOptionString("config", "yes")
            mpv?.setOptionString("config-dir", mpvDir.path)

            applyMpvTlsOptions(caFile, mpv::setOptionString) { Log.w(TAG, it) }
            
            // Configure mpv options before initialization (based on Findroid)
            if (startPaused) mpv.setOptionString("pause", "yes")
            mpv?.setOptionString("vo", voDriver)
            mpv?.setOptionString("gpu-context", "android")
            mpv?.setOptionString("opengl-es", "yes")
            
            // Hardware decoder codecs (shared)
            mpv?.setOptionString("hwdec-codecs", "h264,hevc,mpeg4,mpeg2video,vp8,vp9,av1")

            // Pause on initial cache fill (shared default). The actual
            // cache mode, cache-secs, and demuxer cache sizes come from
            // user preferences and are applied per-load in load().
            mpv?.setOptionString("cache-pause-initial", "yes")

            // Hardware decode path + TV-only memory options. Demuxer cache
            // sizes and cache-secs are NOT set here — they come from user
            // preferences via load().
            //  - Emulator: software decode. Its MediaCodec can't bind an
            //    output surface (surface 0x0); HEVC then fails cleanly and
            //    mpv auto-falls-back to software, but H.264 "opens"
            //    deceptively and wedges the core with no fallback (black
            //    video, then any command — seek/pause — deadlocks the UI
            //    thread → ANR). hwdec=no makes every codec render via the
            //    gpu-next VO. Real devices unaffected.
            //  - Real TV hardware: zero-copy `mediacodec` (fastest on
            //    low-power devices) + fast profile.
            //  - Real phone: `mediacodec-copy` (broadest compatibility).
            when {
                isEmulator() -> mpv?.setOptionString("hwdec", "no")
                isTv -> {
                    mpv?.setOptionString("hwdec", "mediacodec")
                    mpv?.setOptionString("profile", "fast")
                    // Don't retain already-played content for backward
                    // seeking over a network source — Jellyfin can re-fetch
                    // on demand. Saves up to ~30 MiB on long seeks and
                    // reduces swap pressure.
                    mpv?.setOptionString("demuxer-seekable-cache", "no")
                    // Larger audio buffer to absorb page-fault stalls
                    // (default ~0.2s). Cheap insurance against the audio
                    // underruns that happen when the kernel is swap-thrashing.
                    mpv?.setOptionString("audio-buffer", "0.5")
                }
                else -> mpv?.setOptionString("hwdec", "mediacodec-copy")
            }
            
            applyMpvSeekPrecision(mpv::setOptionString) { Log.w(TAG, it) }
            // Drop the frames before an exact seek's target, for a faster response
            mpv?.setOptionString("hr-seek-framedrop", "yes")
            
            // Subtitle settings. Keep libass anchored to the viewport's fit
            // rectangle regardless of orientation, PiP, or panscan. Plain
            // text and ASS with override=force use sub-use-margins; regular
            // ASS has a separate force-margins option.
            mpv?.setOptionString("sub-scale-with-window", "no")
            mpv?.setOptionString("sub-use-margins", "yes")
            mpv?.setOptionString("sub-ass-force-margins", "yes")
            // The app applies its configured scale and fit boost explicitly;
            // avoid a second window-relative transform for ASS styles.
            mpv?.setOptionString("sub-ass-scale-with-window", "no")
            mpv?.setOptionString("subs-match-os-language", "yes")
            mpv?.setOptionString("subs-fallback", "yes")
            mpv?.setOptionString("sub-vsfilter-bidi-compat", "yes")
            
            // Important: Start with force-window=no, will be set to yes when surface is attached
            mpv?.setOptionString("force-window", "no")
            mpv?.setOptionString("keep-open", "always")

            mpv.initialize()

            // Re-apply the retained mute flag: a fresh instance always starts
            // audible, which would contradict the state JS still holds.
            if (isMuted) mpv.setPropertyBoolean("mute", true)

            // Observe properties
            observeProperties()

            isRunning = true
            Log.i(TAG, "MPV renderer started (owner=$owner)")
            onStarted()
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start MPV renderer: ${e.message}")
            delegate?.onError("$START_FAILED_ERROR: ${e.message}")
            if (mpv != null) {
                isRunning = true
                stop()
            } else {
                activeOwnershipToken?.let(MpvOwnership::release)
                activeOwnershipToken = null
            }
        }
    }
    
    /**
     * Copies bundled custom fonts to the MPV config directory.
     * libmpv/libass can access Android system fonts directly, but still cannot
     * read bundled React Native assets without copying them to a filesystem path.
     */
    private fun copyFontsToConfigDir(mpvDir: File) {
        val fontsDir = File(mpvDir, "fonts")
        if (!fontsDir.exists()) fontsDir.mkdirs()

        val customFonts = arrayOf(
            "OpenDyslexic-Regular.otf",
            "OpenDyslexic-Bold.otf",
            "OpenDyslexic-Italic.otf",
            "OpenDyslexic-BoldItalic.otf"
        )
        customFonts.forEach { fileName ->
            val file = File(fontsDir, fileName)
            if (file.exists() && file.length() > 0) return@forEach

            val tempFile = File(fontsDir, "$fileName.tmp")
            try {
                if (file.exists()) file.delete()
                if (tempFile.exists()) tempFile.delete()

                context.assets.open("fonts/$fileName", AssetManager.ACCESS_STREAMING).use { input ->
                    FileOutputStream(tempFile).use { output ->
                        input.copyTo(output)
                    }
                }

                if (!tempFile.renameTo(file)) {
                    throw IllegalStateException("Failed to rename ${tempFile.name} to ${file.name}")
                }
            } catch (e: Exception) {
                tempFile.delete()
                Log.w(TAG, "Failed to copy custom font $fileName: ${e.message}")
            }
        }
    }

    override fun stop() {
        invalidateSeekReports()
        mainHandler.removeCallbacks(enterAudioOnlyRunnable)
        videoTrack.endForNextFile(null)
        startFallback.cancel()
        startupPause.clear()
        // Not one control more after this; the teardown below goes last.
        val controls = this.controls
        val streamAccess = this.streamAccess
        // Released by the teardown below, once mpv no longer renders into it.
        val sink = offscreenSink
        offscreenSink = null
        // A failed sink is retried by the next session, not by every detach.
        offscreenSinkUnavailable = false
        val pendingToken = pendingOwnershipToken
        val activeToken = activeOwnershipToken
        if (!isRunning && pendingToken == null && activeToken == null) {
            controls.close()
            return
        }

        pendingOwnershipToken = null
        pendingToken?.let(MpvOwnership::cancel)
        activeOwnershipToken = null

        val m = mpv
        mpv = null
        isRunning = false

        // Clear cached media state on the main thread so the next player
        // screen doesn't observe stale position/duration values during the
        // (async) teardown below.
        currentUrl = null
        currentHeaders = null
        pendingExternalSubtitles.set(null)
        activeExternalSubtitles = emptyList()
        initialSubtitleId = null
        initialAudioId = null
        cachedPosition = 0.0
        cachedDuration = 0.0
        cachedCacheSeconds = 0.0
        // The next mpv handle starts at 1x.
        _playbackSpeed = 1.0
        loadGenerations.reset()

        if (m == null) {
            controls.close()
            sink?.release()
            activeToken?.let(MpvOwnership::release)
            return
        }

        // Teardown runs on the control queue's thread, after the call mpv may
        // still be busy with: a surface that arrives late is attached before the
        // teardown takes it away, not after. mpv's "stop" command
        // flushes the demuxer queue and releases the MediaCodec hardware
        // decoder — synchronous JNI work that can block for hundreds of ms
        // on TV hardware. Running it on the main thread produced a visible
        // delay/stutter between pressing "exit" and the confirm alert
        // appearing. The task owns `m` from here: `mpv` is already null, so
        // nothing on the main thread reaches the handle it destroys.
        //
        // A hung mpv never gets through it, and the next player would wait for
        // the ownership for good: it is handed on after a while regardless. The
        // sink stays, as the hung mpv may still hold it.
        val handOver = Runnable {
            Log.w(TAG, "mpv does not answer its teardown: the next player starts without waiting for it")
            streamAccess.close()
            // Should it answer later, its events are not the next file's.
            m.removeObserver(this)
            activeToken?.let(MpvOwnership::release)
        }
        mainHandler.postDelayed(handOver, TEARDOWN_TIMEOUT_MS)
        controls.close {
            val startedAt = System.nanoTime()
            // Here, after a load that was still under way.
            streamAccess.close()
            tearDownMpv(
                handle = m,
                observer = this,
                release = {
                    mainHandler.removeCallbacks(handOver)
                    sink?.release()
                    activeToken?.let(MpvOwnership::release)
                },
                logError = { Log.e(TAG, it) },
            )
            Log.i(TAG, "mpv torn down and destroyed in ${(System.nanoTime() - startedAt) / 1_000_000} ms")
        }
    }
    
    override fun attachSurfaceView(surfaceView: SurfaceView) {
        attachSurface(surfaceView.holder.surface)
    }

    /**
     * Attach surface and ensure video output is active.
     *
     * During PiP transitions, the surface is destroyed and recreated by Android.
     * We keep the VO pipeline alive (not killed with vo=null) so that rendering
     * resumes immediately when the new surface is attached — avoiding the black
     * screen that occurs when the VO is fully re-initialized via setOptionString.
     */
    fun attachSurface(surface: Surface) {
        this.surface = surface
        Log.i(TAG, "[PiP] attachSurface — isRunning=$isRunning, vo=$voDriver, surface=${surface.hashCode()}")
        if (isRunning) {
            surfaceCall("attachSurface") {
                // Gone again before a slow mpv got here: a dead surface costs it the video track.
                if (!surface.isValid) return@surfaceCall
                it.attachSurface(surface)
                it.setOptionString("force-window", "yes")
                // Read back vo to confirm it's still active
                Log.i(TAG, "[PiP] attachSurface — attached, activeVo=${it.getPropertyString("vo")}")
            }
        }
        restoreVideoTrack()
    }

    // Audio only while hidden: with the surface gone the video is decoded only
    // to be thrown away, so past AUDIO_ONLY_DELAY_MS the track is switched off
    // (vid=no) and restored when a surface comes back. Off by load() unless the
    // source asks for it.
    private var audioOnlyWhenHidden = false
    // Replaced with every mpv instance, like the queue its switches go through:
    // what stop() drops there must not be left suspended for the next one.
    @Volatile private var videoTrack = videoTrackOn(controls)

    private fun videoTrackOn(controls: MpvControlQueue) = VideoTrackSuspension(
        { task -> controls.post(task::run) },
        log = { Log.i(TAG, "[Background] $it") },
        warn = { Log.w(TAG, "[Background] $it") },
    )
    private val enterAudioOnlyRunnable = Runnable { enterAudioOnly() }

    private fun MPVLib.trackProperties() = object : TrackProperties {
        override fun get(name: String): String? = getPropertyString(name)
        override fun set(name: String, value: String) = setPropertyString(name, value)
    }

    private fun enterAudioOnly() {
        if (!audioOnlyWhenHidden || !isRunning || surface != null) return
        val m = mpv ?: return
        // A file still opening schedules its own switch once loaded (FILE_LOADED).
        videoTrack.suspend(m.trackProperties()) { tracksSelected }
    }

    /** Switches to audio only after AUDIO_ONLY_DELAY_MS if still hidden then. */
    private fun scheduleAudioOnly() {
        // Audio only rides the offscreen sink, which needs Android 10; below
        // it the settings row is hidden, so the default must not apply.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
        if (!audioOnlyWhenHidden || surface != null) return
        mainHandler.removeCallbacks(enterAudioOnlyRunnable)
        mainHandler.postDelayed(enterAudioOnlyRunnable, AUDIO_ONLY_DELAY_MS)
    }

    /** True while a switch to audio only is waiting to run. */
    @VisibleForTesting
    @RequiresApi(Build.VERSION_CODES.Q)
    internal fun isAudioOnlyScheduled(): Boolean = mainHandler.hasCallbacks(enterAudioOnlyRunnable)

    /**
     * The audio only option for the file already playing: load() reads it
     * from the config, but a source that keeps its URL is not loaded again.
     * Turned off, it cancels a switch still waiting and brings back a track
     * already off; turned on, it applies from the next time the surface goes.
     */
    fun setAudioOnlyWhenHidden(enabled: Boolean) {
        if (audioOnlyWhenHidden == enabled) return
        audioOnlyWhenHidden = enabled
        if (!enabled) restoreVideoTrack()
    }

    private fun restoreVideoTrack() {
        mainHandler.removeCallbacks(enterAudioOnlyRunnable)
        val m = mpv ?: return
        videoTrack.restore(m.trackProperties())
    }

    // Stands in for the surface while there is none; see OffscreenSurfaceSink.
    // Kept, not released, when the real surface comes back: mpv switches
    // surfaces on its core thread, and a sink closed under a frame in flight
    // would fail the VO this exists to keep alive. Three 64x36 buffers; the
    // next lock reuses it and stop() releases it.
    private var offscreenSink: OffscreenSurfaceSink? = null
    // A device that cannot make one is not asked again on every detach.
    private var offscreenSinkUnavailable = false

    /**
     * Detach surface without killing the VO pipeline.
     *
     * The previous approach (vo=null / force-window=no) destroyed the entire video
     * output pipeline on every surface transition. During PiP mode, the rapid
     * destroy/recreate cycle caused a black screen because setOptionString("vo", ...)
     * did not properly re-initialize rendering into the new PiP surface.
     *
     * By keeping the VO alive, frames are simply dropped while no surface is
     * attached, and rendering resumes immediately when the new surface arrives.
     */
    override fun detachSurface() {
        this.surface = null
        Log.i(TAG, "[PiP] detachSurface — isRunning=$isRunning, vo=$voDriver")
        if (isRunning) {
            // Hand mpv a surface nobody sees instead of none: without one the
            // VO fails, the video track is dropped and the refresh seek that
            // follows can take tens of seconds (OffscreenSurfaceSink).
            val sink = offscreenSink ?: if (offscreenSinkUnavailable) null else {
                OffscreenSurfaceSink.create().also {
                    offscreenSink = it
                    offscreenSinkUnavailable = it == null
                }
            }
            if (sink != null) {
                surfaceCall("attachSurface(offscreen)") { it.attachSurface(sink.surface) }
                updateSurfaceSize(OffscreenSurfaceSink.WIDTH, OffscreenSurfaceSink.HEIGHT)
                Log.i(TAG, "[PiP] detachSurface — rendering into the offscreen sink")
                scheduleAudioOnly()
                return
            }
            surfaceCall("detachSurface") {
                it.detachSurface()
                Log.i(TAG, "[PiP] detachSurface — detached, activeVo=${it.getPropertyString("vo")} (should still be $voDriver)")
            }
        }
    }

    /**
     * The surface must be mpv's, or no longer be, when the callback that asks
     * returns, so the UI thread waits. Not for good: a hung mpv never answers,
     * and leaving its player then ended in an ANR. A hung core draws nothing
     * into the surface it kept; one that is only slow may lose its picture.
     */
    private fun surfaceCall(name: String, call: (MPVLib) -> Unit) {
        val target = mpv ?: return
        if (!controls.postAndWait(UI_TIMEOUT_MS) { call(target) }) {
            Log.w(TAG, "$name: mpv does not answer, going on without it")
        }
    }
    
    /**
     * Updates the surface size. Called from surfaceChanged.
     * Based on Findroid's implementation.
     */
    override fun updateSurfaceSize(width: Int, height: Int) {
        if (!isRunning) {
            Log.w(TAG, "[PiP] updateSurfaceSize — called but renderer not running")
            return
        }
        // Setting an mpv property waits for the player core, and the core can
        // be busy for seconds (opening a stream, bringing up a decoder). This
        // is called from layout on the UI thread, where that wait is an ANR
        // (seen under onSurfaceTextureSizeChanged). The size is a hint for
        // the VO and only the latest one matters, so it is handed to a worker.
        pendingSurfaceSize.set("${width}x$height")
        control {
            val size = pendingSurfaceSize.getAndSet(null) ?: return@control
            it.setPropertyString("android-surface-size", size)
            Log.i(TAG, "[PiP] updateSurfaceSize — $size")
        }
    }

    /**
     * Restore video after a system-initiated surface loss (Android TV
     * screensaver / app background while paused). Triggered from the host
     * activity's onResume via [MpvPlayerView.runResumeRecovery].
     *
     * On TV, `hwdec=mediacodec` (zero-copy) binds MediaCodec directly to the
     * display surface. When the screensaver invalidates that surface, the
     * decoder is left bound to dead buffers and mpv auto-disables the video
     * track (vid=no). Re-attaching the surface + cycling hwdec + re-selecting
     * vid + seeking rebuilds the pipeline but leaves the video chain at EOF
     * ("video=eof" in playback-restart) — the recreated MediaCodec produces no
     * frames. Only a fresh `loadfile` deterministically recreates the decoder
     * against the live surface, so we reload at the cached position.
     *
     * This is the Android counterpart to iOS's `performDecoderReset()`, which
     * can get away with a `hwdec` cycle because VideoToolbox reinitializes
     * cleanly; zero-copy MediaCodec bound to a lost surface does not.
     */
    override fun recoverVideoOutput(surface: Surface?) {
        if (!isRunning) {
            Log.w(TAG, "[Recover] recoverVideoOutput — renderer not running, skipping")
            return
        }
        val url = currentUrl ?: run {
            Log.w(TAG, "[Recover] recoverVideoOutput — no URL loaded, skipping")
            return
        }

        // Re-attach the surface first (covers the case where the surface
        // survived and surfaceCreated never fired). The reload below fully
        // rebuilds the pipeline anyway, but this keeps the VO target current
        // while the load is in flight.
        surface?.let { target -> control { if (target.isValid) it.attachSurface(target) } }

        // Preserve the user's current audio/subtitle selection across the
        // reload — pass them INTO load() (not via the field: load() overwrites
        // the initial IDs from its parameters). They're re-applied when
        // FILE_LOADED fires. (0 / "no" means "off", which setSubtitleTrack /
        // setAudioTrack handle correctly.)
        //
        // Read on the control queue, right before the reload: the UI thread
        // that brings the player back must not wait for a slow mpv here.
        val withCurrentTracks = { player: MPVLib, config: VideoLoadConfig ->
            val kept = if (tracksSelected) {
                config.copy(
                    initialAudioId = player.getPropertyInt("aid") ?: 0,
                    initialSubtitleId = player.getPropertyInt("sid") ?: 0,
                )
            } else {
                config.copy(initialAudioId = initialAudioId, initialSubtitleId = initialSubtitleId)
            }
            Log.i(TAG, "[Recover] reload recovery — pos=${kept.startPosition}, aid=${kept.initialAudioId}, sid=${kept.initialSubtitleId}")
            kept
        }

        // Full reload at the cached position. With keep-open=always +
        // cache-pause-initial=yes, mpv seeks to the position and holds on the
        // first decoded frame, so a paused frame reappears.
        load(
            VideoLoadConfig(
                url = url,
                headers = currentHeaders,
                startPosition = cachedPosition,
                loop = currentLoop,
                externalSubtitles = activeExternalSubtitles,
                audioOnlyWhenHidden = audioOnlyWhenHidden,
                isLive = currentIsLive,
            ),
            // A track picked just now, or the file itself, may still wait for mpv.
            reopen = true,
            withCurrentTracks,
        )

        // Hold the intended state explicitly — load() doesn't touch the pause
        // property. Recovery can now run while playing (screensaver during
        // playback with FLAG_KEEP_SCREEN_ON released, or a decoder that died
        // mid-play), in which case playback resumes rather than staying paused.
        if (playbackResumeIntent) play() else pause()
    }

    /**
     * Whether the video output is actually rendering. mpv auto-disables the
     * video track (vid=no) when the decoder dies against a lost surface (TV
     * zero-copy mediacodec) or when the VO never re-initialized after a
     * surface transition — audio keeps playing either way. Used to decide
     * whether resume-recovery needs to rebuild the pipeline.
     */
    override fun isVideoOutputBroken(): Boolean =
        // No answer counts as broken. Reloading a file that was fine costs a
        // short pause; taking a slow TV for healthy leaves sound without a picture.
        // A track switched off on purpose is not, and needs no answer: it is
        // on its way back, behind whatever keeps mpv busy.
        isRunning && !videoTrack.isSuspended && ask(true, ::readVideoOutputBroken)

    private fun readVideoOutputBroken(player: MPVLib): Boolean {
        return try {
            // Audio-only media legitimately has vid=no — only declare broken
            // when the file actually has a video track that isn't rendering.
            val hasVideoTrack = run {
                val trackCount = player.getPropertyInt("track-list/count") ?: 0
                (0 until trackCount).any {
                    player.getPropertyString("track-list/$it/type") == "video"
                }
            }
            if (!hasVideoTrack) {
                Log.i(TAG, "[Recover] isVideoOutputBroken — no video track (audio-only), healthy")
                return false
            }
            // A track switched off on purpose while hidden is coming back,
            // and one being switched while this reads is not broken either.
            val broken = videoTrack.isOutputBroken {
                val vid = player.getPropertyString("vid")
                val voConfigured = player.getPropertyBoolean("vo-configured") ?: false
                Log.i(TAG, "[Recover] isVideoOutputBroken — vid=$vid, vo-configured=$voConfigured")
                vid == "no" || !voConfigured
            }
            Log.i(TAG, "[Recover] isVideoOutputBroken — broken=$broken, suspended=${videoTrack.isSuspended}")
            broken
        } catch (e: Exception) {
            // Property read failed — assume healthy rather than forcing a
            // reload on every resume.
            Log.w(TAG, "[Recover] isVideoOutputBroken — property read failed", e)
            false
        }
    }
    
    override fun load(config: VideoLoadConfig) = load(config, reopen = false) { _, asked -> asked }

    /** [complete] runs on the control queue, as mpv is about to drop the file it plays. */
    private fun load(
        config: VideoLoadConfig,
        reopen: Boolean,
        complete: (MPVLib, VideoLoadConfig) -> VideoLoadConfig,
    ) {
        invalidateSeekReports()
        val generation = loadGenerations.begin()
        currentUrl = config.url
        currentHeaders = config.headers
        activeExternalSubtitles = config.externalSubtitles ?: emptyList()
        this.currentLoop = config.loop
        audioOnlyWhenHidden = config.audioOnlyWhenHidden
        // A switch still waiting was for the file being replaced. Left queued,
        // it would take this one's video away even with the setting now off;
        // this file schedules its own once loaded (FILE_LOADED).
        mainHandler.removeCallbacks(enterAudioOnlyRunnable)
        this.currentIsLive = config.isLive
        _videoWidth = 0
        _videoHeight = 0
        _videoRotation = 0

        _isLoading = true
        isReadyToSeek = false
        mainHandler.post { delegate?.onLoadingChanged(true) }

        val startPosition = config.startPosition
        // Until the first time-pos arrives the file is where it was told to
        // start. The duration event below emits this cache as the position,
        // and left at 0 (or at the previous file's position) it told the
        // delegate a resumed file was at 0:00, which was then reported to the
        // server and cleared the item's resume point.
        cachedPosition = if (startPosition != null && startPosition > 0) startPosition else 0.0
        startFallback.arm(startPosition.takeUnless { config.isLive })

        // Dropped if a newer load comes before mpv gets to it.
        val target = mpv
        // With the mpv it belongs to: once a hung one lets open() go on, the
        // field can already hold the next player's.
        val track = videoTrack
        if (target != null) {
            val openIt = { open(target, track, complete(target, config), generation) }
            if (reopen) controls.reopenFile(openIt) else controls.replaceFile(openIt)
        } else {
            loadGenerations.open(generation)
        }

        // The caller autoplays right after this returns, in the same turn; at the front of the
        // queue, the held call runs next, before any newer call queued meanwhile.
        startupPause.loaded(mainHandler::postAtFrontOfQueue) { paused ->
            Log.i(TAG, "Applying the ${if (paused) "pause" else "play"} asked for before the first load")
            control { it.setPropertyBoolean("pause", paused) }
        }
    }

    /** The mpv side of [load], on the control queue. */
    private fun open(player: MPVLib, track: VideoTrackSuspension, config: VideoLoadConfig, generation: Long) {
        // Read before the check, so that it is this player's.
        val streamAccess = this.streamAccess
        // Held up by a hung mpv until after stop(): what follows is the next film's by now.
        if (mpv !== player) return
        // Read at MPV_EVENT_FILE_LOADED. Set here and not in load(), so that the
        // file being replaced does not take them while this waits its turn.
        val externalSubtitles = config.externalSubtitles ?: emptyList()
        pendingExternalSubtitles.set(generation to externalSubtitles)
        initialSubtitleId = config.initialSubtitleId
        initialAudioId = config.initialAudioId
        tracksSelected = false
        // A seek in the replaced file is not this one's: its id would keep the
        // new file's first restart from ending the loading.
        sentSeekReportRequestId = null
        activeSeekReportRequestId = null
        _isSeeking = false
        loadGenerations.open(generation)

        // Stop previous playback
        player.command(arrayOf("stop"))

        // mpv properties survive a loadfile, so headers set for a previous
        // item would otherwise be sent to the next one (possibly a remote
        // stream that must not see the proxy credentials).
        val access = MpvStreamAccess.forVideo(config.url, config.headers)
        // Before any call to mpv: one that hangs must not leave it open.
        val replaced = streamAccess.set(access)
        replaceMpvHttpHeaders(access.headers, player::command)

        // Set looping
        player.setPropertyString("loop-file", if (config.loop) "inf" else "no")

        // Apply cache/buffer settings from user preferences (mirrors iOS).
        // These override the conservative defaults applied in start() so the
        // TV/mobile settings screen actually takes effect on Android.
        config.cacheEnabled?.let { player.setOptionString("cache", it) }
        config.cacheSeconds?.let { player.setOptionString("cache-secs", it.toString()) }
        config.demuxerMaxBytes?.let { player.setOptionString("demuxer-max-bytes", "${it}MiB") }
        config.demuxerMaxBackBytes?.let { player.setOptionString("demuxer-max-back-bytes", "${it}MiB") }

        gpuPadding.loading(player::setOptionString)

        player.setPropertyString("start", mpvStartOption(config.startPosition, config.isLive))

        // Set initial audio track if specified
        config.initialAudioId?.let { if (it > 0) selectAudioTrack(player, it) }

        // Set initial subtitle track if no external subs
        val subtitleId = config.initialSubtitleId
        if (externalSubtitles.isEmpty() && subtitleId != null) {
            selectSubtitleTrack(player, subtitleId)
        } else {
            deselectSubtitles(player)
        }

        // A switch made for the previous file would leave its track selection
        // to this one.
        track.endForNextFile(player.trackProperties())
        // Load the file
        player.command(arrayOf("loadfile", access.address(config.url), "replace"))
        replaced?.let(streamAccess::drop)
        // loadfile left this file as the playlist's only entry; its
        // MPV_EVENT_START_FILE is matched by that entry's id.
        val entryId = player.getPropertyInt("playlist/0/id")?.toLong()
        if (entryId == null) Log.w(TAG, "No playlist entry id after loadfile; its start is matched by order")
        loadGenerations.queue(generation, entryId)
    }

    /**
     * The playlist entry mpv is playing, or null once a newer load took it out of the playlist
     * or mpv already dropped the file (see MpvLoadGenerations.onStartFile).
     *
     * Read when the start event is handled, because this binding passes no event data. If the
     * event thread is held up until mpv has already started a replacement, the read names the
     * replacement, and the first positions of the file it replaced then count for it. Closing
     * that needs the binding to pass the event's playlist_entry_id.
     */
    private fun playingEntryId(player: MPVLib): Long? {
        val playlist = player.getPropertyString("playlist") ?: return null
        return try {
            val entries = JSONArray(playlist)
            (0 until entries.length())
                .map { entries.getJSONObject(it) }
                .firstOrNull { it.optBoolean("playing") }
                ?.optLong("id")
        } catch (e: JSONException) {
            Log.w(TAG, "Unreadable playlist at start of file: ${e.message}")
            null
        }
    }

    override fun reloadCurrentItem() {
        currentUrl?.let { url ->
            load(
                VideoLoadConfig(
                    url = url,
                    headers = currentHeaders,
                    loop = currentLoop,
                    audioOnlyWhenHidden = audioOnlyWhenHidden,
                    isLive = currentIsLive,
                ),
            )
        }
    }
    
    private fun observeProperties() {
        mpv?.observeProperty("duration", MPV_FORMAT_DOUBLE)
        mpv?.observeProperty("time-pos", MPV_FORMAT_DOUBLE)
        mpv?.observeProperty("pause", MPV_FORMAT_FLAG)
        mpv?.observeProperty("track-list/count", MPV_FORMAT_INT64)
        mpv?.observeProperty("chapter-list/count", MPV_FORMAT_INT64)
        mpv?.observeProperty("paused-for-cache", MPV_FORMAT_FLAG)
        mpv?.observeProperty("demuxer-cache-duration", MPV_FORMAT_DOUBLE)
        mpv?.observeProperty("eof-reached", MPV_FORMAT_FLAG)
        // The size on screen, pixel aspect applied (dw, dh), for the PiP window and the subtitle
        // scale: an anamorphic video stores fewer pixels across (w, h) than it shows.
        mpv?.observeProperty("video-params/dw", MPV_FORMAT_INT64)
        mpv?.observeProperty("video-params/dh", MPV_FORMAT_INT64)
        mpv?.observeProperty("video-params/rotate", MPV_FORMAT_INT64)
    }

    // MARK: - Playback Controls

    // Everything from here on is called on the UI thread, where waiting for a
    // busy or hung mpv core is an ANR. So what is set goes to mpv through one
    // queue, load() included, and arrives in the order it was asked for; what
    // is read is waited for, but not for good. See MpvControlQueue.
    private fun control(send: (MPVLib) -> Unit) {
        val target = mpv ?: return
        controls.post { send(target) }
    }

    private fun seekInFile(requestId: Long? = null, send: (MPVLib) -> Unit) {
        val target = mpv ?: return
        seekReportRequestId = requestId
        controls.postForFile {
            sentSeekReportRequestId = requestId
            send(target)
        }
    }

    /** As [control], for what belongs to the current file: dropped if a load comes first. */
    private fun controlForFile(send: (MPVLib) -> Unit) {
        val target = mpv ?: return
        controls.postForFile { send(target) }
    }

    /**
     * Hands [deliver] what [read] returns, off the main thread. Expo runs a view's functions on
     * the main one, which gives a slow mpv too little time to list its tracks. A read of the same
     * [name] that still waits its turn answers this call too, or they would pile up on a hung mpv.
     */
    fun <T> readOffMain(name: String, read: MPVLayerRenderer.() -> T, deliver: (T) -> Unit) {
        synchronized(waitingReads) {
            @Suppress("UNCHECKED_CAST")
            val waiting = waitingReads[name] as MutableList<(T) -> Unit>?
            if (waiting != null) {
                waiting += deliver
                return
            }
            val callers = mutableListOf(deliver)
            waitingReads[name] = callers
            readExecutor.execute {
                // Under way, it may miss what changes from here on: later calls get their own.
                synchronized(waitingReads) { waitingReads.remove(name) }
                val answer = read()
                callers.forEach { it(answer) }
            }
        }
    }

    private val waitingReads = HashMap<String, Any>()

    /** What [read] says, or [unanswered] when mpv does not answer in time. */
    private fun <T> ask(unanswered: T, read: (MPVLib) -> T): T {
        // The queue first: off the main thread a stop() and a start() may come in between, and a
        // read of the old mpv must not hold up the new one's queue. The old queue is closed by then.
        val controls = this.controls
        val target = mpv ?: return unanswered
        return if (Looper.myLooper() == Looper.getMainLooper()) {
            controls.ask(UI_TIMEOUT_MS, unanswered) { read(target) }
        } else {
            controls.ask(BACKGROUND_TIMEOUT_MS, unanswered, patient = true) { read(target) }
        }
    }

    override fun play() {
        if (holdBeforeFirstLoad(paused = false)) return
        control { it.setPropertyBoolean("pause", false) }
    }
    
    override fun pause() {
        if (holdBeforeFirstLoad(paused = true)) return
        control { it.setPropertyBoolean("pause", true) }
    }

    // Until the first load there is no file for the call to act on; see MpvStartupPause.
    private fun holdBeforeFirstLoad(paused: Boolean): Boolean {
        if (!startupPause.hold(paused)) return false
        Log.i(TAG, "${if (paused) "Pause" else "Play"} asked for before the first load: held")
        return true
    }
    
    override fun togglePause() {
        if (_isPaused) play() else pause()
    }
    
    override fun seekTo(seconds: Double) {
        seekToInternal(seconds, exact = false)
    }

    private fun seekToInternal(seconds: Double, exact: Boolean, requestId: Long? = null) {
        startFallback.cancel()
        val clamped = maxOf(0.0, seconds)
        cachedPosition = clamped
        seekInFile(requestId) { it.command(mpvSeekTo(clamped, exact)) }
    }

    override fun seekToExact(seconds: Double) {
        seekToInternal(seconds, exact = true)
    }

    override fun seekToTracked(seconds: Double, exact: Boolean, requestId: Long) {
        seekToInternal(seconds, exact, requestId)
    }

    private fun invalidateSeekReports() {
        seekReportGeneration++
        seekReportRequestId = null
        activeSeekReportRequestId = null
        _isSeeking = false
    }
    
    override fun seekBy(seconds: Double) {
        startFallback.cancel()
        val newPosition = maxOf(0.0, cachedPosition + seconds)
        cachedPosition = newPosition
        seekInFile { it.command(mpvSeekBy(seconds)) }
    }
    
    override fun setSpeed(speed: Double) {
        _playbackSpeed = speed
        control { it.setPropertyDouble("speed", speed) }
    }

    /**
     * Mute the player itself; the device output volume is left untouched.
     *
     * The flag is retained so it survives mpv re-creation (next episode,
     * bitrate change, track re-negotiation). Without it the new instance would
     * come back audible while JS still believes playback is muted.
     */
    override fun setMute(muted: Boolean) {
        isMuted = muted
        control { it.setPropertyBoolean("mute", muted) }
    }
    
    override fun getSpeed(): Double {
        return _playbackSpeed
    }

    override fun getChapters(): List<Map<String, Any>> = ask(emptyList(), ::readChapters)

    private fun readChapters(player: MPVLib): List<Map<String, Any>> {
        val chapters = mutableListOf<Map<String, Any>>()
        val count = player.getPropertyInt("chapter-list/count") ?: 0
        for (i in 0 until count) {
            val title = player.getPropertyString("chapter-list/$i/title") ?: ""
            val time = player.getPropertyDouble("chapter-list/$i/time") ?: 0.0
            chapters.add(mapOf("name" to title, "startSec" to time))
        }
        return chapters
    }
    
    // MARK: - Subtitle Controls
    
    override fun getSubtitleTracks(): List<Map<String, Any>> = ask(emptyList(), ::readSubtitleTracks)

    private fun readSubtitleTracks(player: MPVLib): List<Map<String, Any>> {
        val tracks = mutableListOf<Map<String, Any>>()
        
        val trackCount = player.getPropertyInt("track-list/count") ?: 0
        
        for (i in 0 until trackCount) {
            val trackType = player.getPropertyString("track-list/$i/type") ?: continue
            if (trackType != "sub") continue
            
            val trackId = player.getPropertyInt("track-list/$i/id") ?: continue
            val track = mutableMapOf<String, Any>("id" to trackId)

            player.getPropertyString("track-list/$i/title")?.let { track["title"] = it }
            player.getPropertyString("track-list/$i/lang")?.let { track["lang"] = it }
            player.getPropertyString("track-list/$i/codec")?.let { track["codec"] = it }

            // Identity fields used to map a Jellyfin subtitle to the real track
            // (instead of fragile positional counting). `external` + `external-filename`
            // uniquely identify a sub-added sidecar. `ff-index` is exposed for
            // diagnostics / potential future exact-index matching; the current
            // resolver matches embedded tracks by language/title, not ff-index.
            val external = player.getPropertyBoolean("track-list/$i/external") ?: false
            track["external"] = external
            player.getPropertyString("track-list/$i/external-filename")?.let {
                track["externalFilename"] = streamAccess.get()?.original(it) ?: it
            }
            player.getPropertyInt("track-list/$i/ff-index")?.let { track["ffIndex"] = it }

            val selected = player.getPropertyBoolean("track-list/$i/selected") ?: false
            track["selected"] = selected

            tracks.add(track)
        }

        return tracks
    }
    
    override fun setSubtitleTrack(trackId: Int) {
        controlForFile { selectSubtitleTrack(it, trackId) }
    }

    private fun selectSubtitleTrack(player: MPVLib, trackId: Int) {
        Log.i(TAG, "setSubtitleTrack: setting sid to $trackId")
        if (trackId < 0) {
            player.setPropertyString("sid", "no")
        } else {
            player.setPropertyInt("sid", trackId)
        }
        applyTrackCodec(player, trackId)
    }

    private fun applyTrackCodec(player: MPVLib, trackId: Int) {
        val codec = if (trackId >= 0) subtitleCodecFor(player, trackId) else null
        val isAss = codec == "ass" || codec == "ssa"
        player.setPropertyString("sub-ass-style-overrides", if (isAss) "Encoding=-1" else "")
        player.subtitleScale.trackChanged(codec)
    }

    private fun subtitleCodecFor(player: MPVLib, trackId: Int): String? {
        val trackCount = player.getPropertyInt("track-list/count") ?: 0
        for (i in 0 until trackCount) {
            if (player.getPropertyString("track-list/$i/type") != "sub") continue
            if (player.getPropertyInt("track-list/$i/id") != trackId) continue
            return player.getPropertyString("track-list/$i/codec")
        }
        return null
    }
    
    override fun disableSubtitles() {
        controlForFile(::deselectSubtitles)
    }

    private fun deselectSubtitles(player: MPVLib) {
        player.setPropertyString("sid", "no")
        applyTrackCodec(player, -1)
    }
    
    override fun getCurrentSubtitleTrack(): Int {
        return ask(0) { it.getPropertyInt("sid") ?: 0 }
    }
    
    /** What mpv opens for [url], next to the file it plays. */
    private fun mpvAddress(url: String): String = streamAccess.get()?.address(url) ?: url

    override fun addSubtitleFile(url: String, select: Boolean) {
        val flag = if (select) "select" else "cached"
        controlForFile {
            it.command(arrayOf("sub-add", mpvAddress(url), flag))
            if (select) applyTrackCodec(it, it.getPropertyInt("sid") ?: -1)
        }
        // Track runtime side-loads too, so they survive a resume-recovery
        // reload just like external subs passed to load().
        if (url.isNotEmpty() && url !in activeExternalSubtitles) {
            activeExternalSubtitles = activeExternalSubtitles + url
        }
    }
    
    // MARK: - Subtitle Positioning
    
    override fun setSubtitlePosition(position: Int) {
        control { it.setPropertyInt("sub-pos", position) }
    }
    
    override fun setSubtitleScale(scale: Double) {
        control { it.subtitleScale.set(scale) }
    }

    override fun setSubtitleDelay(seconds: Double) {
        control { it.setPropertyDouble("sub-delay", seconds) }
    }
    
    override fun setSubtitleMarginY(margin: Int) {
        control { it.setPropertyInt("sub-margin-y", margin) }
    }

    override fun setSubtitleAlignX(alignment: String) {
        control { it.setPropertyString("sub-align-x", alignment) }
    }
    
    override fun setSubtitleAlignY(alignment: String) {
        control { it.setPropertyString("sub-align-y", alignment) }
    }

    override fun setSubtitleStyle(config: Map<String, Any>) {
        control { applySubtitleStyle(it, config) }
    }

    private fun applySubtitleStyle(player: MPVLib, config: Map<String, Any>) {
        val isDyslexic = (config["font"] as? String) == "opendyslexic"

        (config["fontSize"] as? Number)?.let {
            val size = if (isDyslexic) it.toInt() + 20 else it.toInt()
            player.setPropertyInt("sub-font-size", size)
        }

        (config["color"] as? String)?.let {
            player.setPropertyString("sub-color", it)
        }

        (config["font"] as? String)?.let { font ->
            player.setPropertyString("sub-font", mpvSubtitleFont(font))
        }

        (config["background"] as? String)?.let { background ->
            if (background.isEmpty()) {
                player.setPropertyString("sub-border-style", "outline-and-shadow")
                player.setPropertyString("sub-shadow-offset", "1")
                player.setPropertyString("sub-border-size", "3")
            } else {
                player.setPropertyString("sub-back-color", background)
                player.setPropertyString("sub-border-style", "background-box")
                val padding = (config["backgroundPadding"] as? Number)?.toInt() ?: 12
                val finalPadding = if (isDyslexic) padding / 2 else padding
                player.setPropertyString("sub-shadow-offset", finalPadding.toString())
                player.setPropertyString("sub-border-size", "0")
            }
        }
    }

    override fun setSubtitleFontSize(size: Int) {
        control { it.setPropertyInt("sub-font-size", size) }
    }

    override fun setSubtitleBorderStyle(style: String) {
        control { it.setPropertyString("sub-border-style", style) }
    }

    override fun setSubtitleBackgroundColor(color: String) {
        control { it.setPropertyString("sub-back-color", color) }
    }

    override fun setSubtitleAssOverride(mode: String) {
        control { it.setPropertyString("sub-ass-override", if (mode == "no") "scale" else mode) }
    }

    // MARK: - Audio Track Controls
    
    override fun getAudioTracks(): List<Map<String, Any>> = ask(emptyList(), ::readAudioTracks)

    private fun readAudioTracks(player: MPVLib): List<Map<String, Any>> {
        val tracks = mutableListOf<Map<String, Any>>()
        
        val trackCount = player.getPropertyInt("track-list/count") ?: 0
        
        for (i in 0 until trackCount) {
            val trackType = player.getPropertyString("track-list/$i/type") ?: continue
            if (trackType != "audio") continue
            
            val trackId = player.getPropertyInt("track-list/$i/id") ?: continue
            val track = mutableMapOf<String, Any>("id" to trackId)
            
            player.getPropertyString("track-list/$i/title")?.let { track["title"] = it }
            player.getPropertyString("track-list/$i/lang")?.let { track["lang"] = it }
            player.getPropertyString("track-list/$i/codec")?.let { track["codec"] = it }
            
            val channels = player.getPropertyInt("track-list/$i/audio-channels")
            if (channels != null && channels > 0) {
                track["channels"] = channels
            }
            
            val selected = player.getPropertyBoolean("track-list/$i/selected") ?: false
            track["selected"] = selected
            
            tracks.add(track)
        }
        
        return tracks
    }
    
    override fun setAudioTrack(trackId: Int) {
        controlForFile { selectAudioTrack(it, trackId) }
    }

    private fun selectAudioTrack(player: MPVLib, trackId: Int) {
        Log.i(TAG, "setAudioTrack: setting aid to $trackId")
        player.setPropertyInt("aid", trackId)
    }

    override fun setAudioDelay(seconds: Double) {
        control { it.setPropertyDouble("audio-delay", seconds) }
    }

    override fun setVolumeBoost(percent: Int) {
        control { it.setPropertyInt("volume-max", 200) }
        control { it.setPropertyInt("volume", percent) }
    }

    override fun setDialogueBoost(enabled: Boolean) {
        if (enabled) {
            control {
                it.setPropertyString(
                    "af",
                    "lavfi=[equalizer=f=100:t=q:w=1.2:g=-6,equalizer=f=2800:t=q:w=1.2:g=5]"
                )
            }
        } else {
            control { it.setPropertyString("af", "") }
        }
    }

    override fun setMonoDownmix(enabled: Boolean) {
        control { it.setPropertyString("audio-channels", if (enabled) "mono" else "auto-safe") }
    }
    
    override fun getCurrentAudioTrack(): Int {
        return ask(0) { it.getPropertyInt("aid") ?: 0 }
    }

    // MARK: - Video Scaling

    override fun setZoomedToFill(zoomed: Boolean) {
        // panscan: 0.0 = fit (letterbox), 1.0 = fill (crop)
        val panscanValue = if (zoomed) 1.0 else 0.0
        Log.i(TAG, "setZoomedToFill: setting panscan to $panscanValue")
        control { it.setPropertyDouble("panscan", panscanValue) }
    }

    // MARK: - Technical Info

    override fun getTechnicalInfo(): Map<String, Any> = ask(emptyMap(), ::readTechnicalInfo)

    private fun readTechnicalInfo(player: MPVLib): Map<String, Any> {
        val info = mutableMapOf<String, Any>()

        // Video dimensions
        player.getPropertyInt("video-params/w")?.takeIf { it > 0 }?.let {
            info["videoWidth"] = it
        }
        player.getPropertyInt("video-params/h")?.takeIf { it > 0 }?.let {
            info["videoHeight"] = it
        }

        // Video codec
        player.getPropertyString("video-format")?.let {
            info["videoCodec"] = it
        }

        // Audio codec
        player.getPropertyString("audio-codec-name")?.let {
            info["audioCodec"] = it
        }

        // FPS (container fps)
        player.getPropertyDouble("container-fps")?.takeIf { it > 0 }?.let {
            info["fps"] = it
        }

        // Video bitrate (bits per second)
        player.getPropertyInt("video-bitrate")?.takeIf { it > 0 }?.let {
            info["videoBitrate"] = it
        }

        // Audio bitrate (bits per second)
        player.getPropertyInt("audio-bitrate")?.takeIf { it > 0 }?.let {
            info["audioBitrate"] = it
        }

        // Demuxer cache duration (seconds of video buffered)
        player.getPropertyDouble("demuxer-cache-duration")?.let {
            info["cacheSeconds"] = it
        }

        // Configured cache limits — read back from mpv to confirm user
        // settings actually took effect. mpv stores byte sizes as int64
        // (bytes); convert to MiB for display.
        player.getPropertyInt("demuxer-max-bytes")?.let { bytes ->
            info["demuxerMaxBytes"] = bytes / (1024 * 1024)
        }
        player.getPropertyInt("demuxer-max-back-bytes")?.let { bytes ->
            info["demuxerMaxBackBytes"] = bytes / (1024 * 1024)
        }
        player.getPropertyDouble("cache-secs")?.let { secs ->
            info["cacheSecsLimit"] = secs
        }

        // Dropped frames
        player.getPropertyInt("frame-drop-count")?.let {
            info["droppedFrames"] = it
        }

        // Active video output driver (read from MPV to confirm what's actually applied)
        player.getPropertyString("vo")?.let {
            info["voDriver"] = it
        }

        // Active hardware decoder.
        // hwdec-current yields e.g. "mediacodec",
        // "mediacodec-copy", "auto-copy" or empty when SW decoding.
        player.getPropertyString("hwdec-current")?.let {
            info["hwdec"] = it
        }

        // Estimated video output fps (renderer-side, after filtering).
        // Useful for diagnosing display/pipeline drops vs container fps.
        player.getPropertyDouble("estimated-vf-fps")?.takeIf { it > 0 }?.let {
            info["estimatedVfFps"] = it
        }

        // Color metadata / HDR detection properties
        player.getPropertyString("video-params/gamma")?.let { info["gamma"] = it }
        player.getPropertyString("video-params/primaries")?.let { info["primaries"] = it }
        player.getPropertyString("video-params/colormatrix")?.let { info["colormatrix"] = it }
        player.getPropertyString("video-params/colorlevels")?.let { info["colorlevels"] = it }
        player.getPropertyString("video-params/pixelformat")?.let { info["pixelformat"] = it }

        return info
    }

    // MARK: - MPVLib.EventObserver
    
    override fun eventProperty(property: String) {
        // Property changed but no value provided
    }
    
    override fun eventProperty(property: String, value: Long) {
        when (property) {
            "track-list/count" -> {
                if (value > 0) {
                    Log.i(TAG, "Track list updated: $value tracks available")
                    // The file being replaced plays on until mpv gets to the next one, whose
                    // selection must not be made from this list.
                    val listed = loadGenerations.current ?: return
                    mainHandler.post { if (loadGenerations.isLatest(listed)) delegate?.onTracksReady() }
                }
            }
            "chapter-list/count" -> {
                // On mpv's own thread, so read here: the list comes once per file.
                val player = mpv ?: return
                val listed = loadGenerations.current ?: return
                val chapters = readChapters(player)
                mainHandler.post {
                    if (mpv === player && loadGenerations.isLatest(listed)) delegate?.onChaptersChanged(chapters)
                }
            }
            "video-params/dw" -> {
                val width = value.toInt()
                if (width > 0 && width != _videoWidth) {
                    _videoWidth = width
                    notifyVideoDimensionsIfReady()
                }
            }
            "video-params/dh" -> {
                val height = value.toInt()
                if (height > 0 && height != _videoHeight) {
                    _videoHeight = height
                    notifyVideoDimensionsIfReady()
                }
            }
            "video-params/rotate" -> {
                val rotation = value.toInt()
                if (rotation != _videoRotation) {
                    _videoRotation = rotation
                    notifyVideoDimensionsIfReady()
                }
            }
        }
    }
    
    private fun notifyVideoDimensionsIfReady() {
        if (_videoWidth <= 0 || _videoHeight <= 0) return
        val (width, height) = normalizeVideoDimensions(_videoWidth, _videoHeight, _videoRotation)
        Log.i(TAG, "Video dimensions: ${width}x${height} (rotation=$_videoRotation)")
        mainHandler.post { delegate?.onVideoDimensionsChanged(width, height) }
    }
    
    override fun eventProperty(property: String, value: Boolean) {
        when (property) {
            "pause" -> {
                if (value != _isPaused) {
                    _isPaused = value
                    // The first time-pos after an unpause is where mpv really
                    // restarted: let it through the throttle at once.
                    if (!value) lastProgressUpdateTime = 0L
                    // time-pos notifications are throttled while playing, and
                    // seekTo's cache is optimistic. Read the physical clock so
                    // an immediate pause report includes the stopped frame.
                    val generation = loadGenerations.current
                    val player = mpv
                    val report = MpvPauseReport(
                        paused = value,
                        position = if (value && generation != null) player?.getPropertyDouble("time-pos") else null,
                        duration = cachedDuration,
                        cacheSeconds = cachedCacheSeconds,
                    )
                    mainHandler.post {
                        // Another mpv plays by now, and this one was late to answer. In the same mpv a
                        // pause outlasts the file, so it counts for the next one too.
                        if (mpv != null && mpv !== player) return@post
                        report.deliver(
                            onProgress = { position, duration, cache ->
                                if (generation != null && loadGenerations.isLatest(generation)) {
                                    delegate?.onPositionChanged(position, duration, cache)
                                }
                            },
                            onPause = { paused -> delegate?.onPauseChanged(paused) },
                        )
                    }
                }
            }
            "paused-for-cache" -> {
                if (value) {
                    if (_isLoading) return
                    _isLoading = true
                    mainHandler.post { delegate?.onLoadingChanged(true) }
                    return
                }
                // The file being replaced does not end the loading of the next one.
                val opened = loadGenerations.current ?: return
                var ended = false
                loadGenerations.ifStillCurrent(opened) {
                    // Not waiting for the cache is no image yet: a seek still decodes to its target,
                    // and its restart ends the loading.
                    ended = _isLoading && !_isSeeking
                    if (ended) {
                        _isLoading = false
                        // Playback goes on after a stall: its first time-pos skips the throttle.
                        lastProgressUpdateTime = 0L
                    }
                }
                if (ended) mainHandler.post { if (loadGenerations.isLatest(opened)) delegate?.onLoadingChanged(false) }
            }
            "eof-reached" -> {
                if (value) {
                    Log.i(TAG, "EOF reached (property)")
                    notifyPlaybackEnd(loadGenerations.current)
                } else {
                    didNotifyPlaybackEnd = false
                }
            }
        }
    }
    
    override fun eventProperty(property: String, value: String) {
        // Handle string properties if needed
    }
    
    override fun eventProperty(property: String, value: Double) {
        when (property) {
            "duration" -> {
                val generation = loadGenerations.ifCurrent { cachedDuration = value }
                if (generation == null) {
                    skippedReplacedFileUpdates++
                    return
                }
                // A live stream's duration is how far mpv has read, and it moves
                // many times a second: posting each one sent JS a full tick for
                // nothing. Its position still ticks with time-pos.
                if (currentIsLive) return
                postPosition(generation)
            }
            "time-pos" -> {
                val generation = loadGenerations.ifCurrent { cachedPosition = value }
                if (generation == null) {
                    skippedReplacedFileUpdates++
                    return
                }
                // Always update immediately when seeking, otherwise throttle to once per second
                val now = System.currentTimeMillis()
                val shouldUpdate = _isSeeking || (now - lastProgressUpdateTime >= 1000)
                if (shouldUpdate) {
                    lastProgressUpdateTime = now
                    postPosition(generation)
                }
            }
            "demuxer-cache-duration" -> {
                cachedCacheSeconds = value
            }
        }
    }
    
    /** Reports the cached position, unless a load() landed since [generation] was current. */
    private fun postPosition(generation: Long) {
        mainHandler.post {
            if (loadGenerations.isLatest(generation)) {
                delegate?.onPositionChanged(cachedPosition, cachedDuration, cachedCacheSeconds)
            }
        }
    }

    override fun event(eventId: Int) {
        when (eventId) {
            MPVLib.MPV_EVENT_START_FILE -> {
                val player = mpv
                val entryId = player?.let(::playingEntryId)
                // Each mpv counts its entries from 1: a late answer could name another one's file.
                if (mpv !== player) return
                if (!loadGenerations.onStartFile(entryId) && loadGenerations.current == null) {
                    Log.i(TAG, "A file started that no pending load names")
                }
                if (loadGenerations.current != null && skippedReplacedFileUpdates > 0) {
                    Log.i(TAG, "Skipped $skippedReplacedFileUpdates position update(s) from the file being replaced")
                    skippedReplacedFileUpdates = 0
                }
            }
            MPVLib.MPV_EVENT_FILE_LOADED -> {
                didNotifyPlaybackEnd = false
                // What follows is the next file's, if this one is being replaced.
                val opened = loadGenerations.current ?: return
                val player = mpv ?: return
                val isReplaced = { mpv !== player || loadGenerations.current != opened }
                // No frame is decoded yet, so video-params is still empty: the size is the container's.
                val width = player.getPropertyInt("current-tracks/video/demux-w")
                val height = player.getPropertyInt("current-tracks/video/demux-h")
                val fps = player.getPropertyDouble("container-fps")
                // The next file's choice is its own.
                if (!isReplaced()) gpuPadding.opened(width, height, fps, player::setOptionString)
                // Add external subtitles now that file is loaded
                val pending = pendingExternalSubtitles.get()?.takeIf { it.first == opened }
                val externalSubtitles = pending?.second.orEmpty()
                // Unless the next file's are here by now.
                pendingExternalSubtitles.compareAndSet(pending, null)
                if (externalSubtitles.isNotEmpty()) {
                    externalSubtitles.forEachIndexed { index, subUrl ->
                        if (isReplaced()) return
                        android.util.Log.d("MPVRenderer", "Adding external subtitle [$index]: ${redactCredentials(subUrl)}")
                        // "auto" flag = add without auto-selecting (order preserved, MPVLib.command is sync)
                        player.command(arrayOf("sub-add", mpvAddress(subUrl), "auto"))
                    }
                }
                // The next file selects its own tracks once it is open.
                if (isReplaced()) return

                // Apply the initial audio/subtitle selection now that the file's
                // tracks are enumerated. Setting sid/aid before `loadfile` does not
                // reliably stick for embedded tracks (the selection is silently
                // dropped), so we (re)apply here for embedded and external alike.
                // This is what makes a carried-over subtitle show up on the next
                // episode without a manual re-selection.
                initialAudioId?.let { if (it > 0) selectAudioTrack(player, it) }
                initialSubtitleId?.let { selectSubtitleTrack(player, it) } ?: deselectSubtitles(player)
                // Nor is the next file ready before it is open. Under the lock begin() takes, so a
                // load cannot start between the check and what is noted here, and looked at again
                // on delivery, as one may have started since.
                val isStillWanted = { mpv === player && loadGenerations.isLatest(opened) }
                loadGenerations.ifCurrent {
                    // Another file may be current by now, in an mpv started since.
                    if (isReplaced()) return@ifCurrent
                    tracksSelected = true
                    // The disable above can race a JS-side identity selection that
                    // landed before FILE_LOADED (JS no longer passes an initial sid).
                    // Re-emit tracksReady so the idempotent JS re-apply always runs
                    // after it — for embedded-only files this is the only
                    // post-FILE_LOADED fire.
                    mainHandler.post { if (isStillWanted()) delegate?.onTracksReady() }
                    // A file loaded while hidden (the next episode with the screen
                    // off) has its video back on: the file change reset the track
                    // selection. Its own suspension waits for its tracks, here.
                    mainHandler.post { if (isStillWanted()) scheduleAudioOnly() }
                    if (!isReadyToSeek) {
                        isReadyToSeek = true
                        mainHandler.post { if (isStillWanted()) delegate?.onReadyToSeek() }
                    }
                }
                // The loading goes on: an open file has no image yet. Auto quality counts a load that
                // ended and came back as a stall. The first restart ends it.
            }
            MPVLib.MPV_EVENT_SEEK -> {
                // None while the next file's load waits for mpv: the seek is of the one it replaces.
                val opened = loadGenerations.current ?: return
                var started = false
                // Under the lock begin() takes, so that a load cannot start between the check and
                // what is noted here, nor arm a start of its own that this seek would answer.
                loadGenerations.ifStillCurrent(opened) {
                    // Seek started - show loading indicator and enable immediate progress updates
                    _isSeeking = true
                    activeSeekReportRequestId = sentSeekReportRequestId
                    startFallback.onSeekStarted()
                    started = !_isLoading
                    _isLoading = true
                }
                if (started) mainHandler.post { delegate?.onLoadingChanged(true) }
            }
            MPVLib.MPV_EVENT_PLAYBACK_RESTART -> {
                // As above: the next file is still loading.
                val opened = loadGenerations.current ?: return
                // Video playback has started/restarted (including after seek)
                loadGenerations.ifStillCurrent(opened) { startFallback.cancel() }
                val generation = seekReportGeneration
                val requestId = if (_isSeeking) activeSeekReportRequestId else null
                val currentRequestId = seekReportRequestId
                val clock = mpv?.getPropertyDouble("time-pos")?.takeIf { it.isFinite() && it >= 0 }
                var duration = 0.0
                var cache = 0.0
                var wasLoading = false
                // mpv may have taken its time over the clock. A restart of a file replaced since,
                // or stopped, neither gives the next one its clock nor ends its loading.
                val isStillPlaying = loadGenerations.ifStillCurrent(opened) {
                    if (clock != null) cachedPosition = clock
                    duration = cachedDuration
                    cache = cachedCacheSeconds
                    wasLoading = _isLoading
                    _isSeeking = false
                    // The first time-pos after a start or a seek skips the throttle.
                    lastProgressUpdateTime = 0L
                    activeSeekReportRequestId = null
                    _isLoading = false
                }
                if (!isStillPlaying) return
                // Paused seeks may have no further time-pos notification.
                // Persist the decoder's final clock before releasing readiness.
                mainHandler.post {
                    if (generation != seekReportGeneration || !isRunning) return@post
                    if (!loadGenerations.isLatest(opened)) return@post
                    if (currentRequestId != seekReportRequestId) return@post
                    // An older seek cannot release the new seek's readiness.
                    if (requestId != null && requestId != currentRequestId) return@post
                    if (clock != null) {
                        if (requestId != null && requestId == seekReportRequestId) {
                            delegate?.onSeekCompleted(requestId, clock, duration, cache)
                        } else if (requestId == null) {
                            delegate?.onPositionChanged(clock, duration, cache)
                        }
                    }
                    if (wasLoading) delegate?.onLoadingChanged(false)
                }
            }
            MPVLib.MPV_EVENT_END_FILE -> {
                Log.i(TAG, "File ended, stopped or failed (MPV_EVENT_END_FILE)")
                // Before the read: by the time mpv answers, another film may play.
                val ending = loadGenerations.current
                val eof = mpv?.getPropertyBoolean("eof-reached") ?: false
                if (eof) {
                    notifyPlaybackEnd(ending)
                }
            }
            MPVLib.MPV_EVENT_IDLE -> {
                // A failed load (401, 404, server gone) otherwise left the
                // spinner up with no error; see MpvLoadGenerations.onIdle.
                val generation = loadGenerations.onIdle() ?: return
                if (!isRunning) return
                Log.w(TAG, "mpv dropped the file it was loading")
                mainHandler.post {
                    // On the main thread, so a load() landing in between keeps its own loading state.
                    if (!isRunning || !loadGenerations.isLatest(generation)) return@post
                    _isLoading = false
                    delegate?.onLoadingChanged(false)
                    delegate?.onError(LOAD_FAILED_ERROR)
                }
            }
            MPVLib.MPV_EVENT_SHUTDOWN -> {
                Log.w(TAG, "MPV shutdown")
            }
        }
    }

    /** [generation] is the file that ended, or null for one being replaced. */
    private fun notifyPlaybackEnd(generation: Long?) {
        // Nor may the late end of a replaced film use up the one report of the next.
        if (generation == null || loadGenerations.current != generation) {
            Log.i(TAG, "Ignored the end of the file being replaced")
            return
        }
        if (didNotifyPlaybackEnd) return
        didNotifyPlaybackEnd = true
        // The next episode is asked for as this one ends, so its load() can land before this end
        // reaches the main thread: counted for the next episode, it would skip it or close the player.
        mainHandler.post {
            if (loadGenerations.isLatest(generation)) {
                delegate?.onPlaybackEnded()
            } else {
                Log.i(TAG, "Ignored the end of the file being replaced")
            }
        }
    }
}

/**
 * mpv's start for a load: the resume point, or the file's start. mpv's time
 * parser requires '.' as the decimal separator; Locale.US keeps devices with
 * another default (',') from breaking resume-from-position. A live stream gets
 * none: start=0 is a seek to its first timestamp, which it cannot do.
 */
internal fun mpvStartOption(startPosition: Double?, isLive: Boolean): String =
    if (isLive) {
        "none"
    } else if (startPosition != null && startPosition > 0) {
        String.format(Locale.US, "%.2f", startPosition)
    } else {
        "0"
    }
