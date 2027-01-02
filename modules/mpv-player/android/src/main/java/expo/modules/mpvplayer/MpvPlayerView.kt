package expo.modules.mpvplayer

import expo.modules.mpvplayer.playback.shouldPauseOnPictureInPictureEnd
import expo.modules.mpvplayer.playback.shouldPauseOnActivityStop
import expo.modules.mpvplayer.playback.shouldPlayAfterResumeRecovery
import android.os.PowerManager
import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.ContextWrapper
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.ViewGroup
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import expo.modules.mpvplayer.nativeplayer.engine.PlayerEngine
import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig
import expo.modules.mpvplayer.playback.MediaPlaybackController
import expo.modules.mpvplayer.playback.MediaPlaybackTarget
import expo.modules.mpvplayer.playback.NowPlayingInfo

internal class PendingSourceLoad(private val load: (VideoLoadConfig) -> Unit) {
    private var pendingSource: VideoLoadConfig? = null

    fun stage(config: VideoLoadConfig) {
        pendingSource = config
    }

    fun flush() {
        val config = pendingSource ?: return
        pendingSource = null
        load(config)
    }
}

/**
 * MpvPlayerView - ExpoView that hosts the MPV player.
 *
 * Uses SurfaceView (not TextureView) so the surface routes directly to
 * SurfaceFlinger (the OS compositor) rather than compositing into the
 * app's window surface. This matches mpv-android's architecture and
 * gives mpv a standalone surface.
 *
 * PiP black-screen mitigation: SurfaceView's surface is destroyed and
 * recreated on PiP entry/exit, and the new surface's initial dimensions
 * can be stale until the next layout pass. We push dimension updates to
 * mpv via both SurfaceHolder.Callback.surfaceChanged AND an
 * OnLayoutChangeListener, so the PiP transition (which fires layout
 * passes on the view itself) reaches mpv promptly.
 */
class MpvPlayerView(context: Context, appContext: AppContext) : ExpoView(context, appContext),
    PlayerEngine.Delegate, SurfaceHolder.Callback {

    companion object {
        private const val TAG = "MpvPlayerView"

        // Grace window after onActivityResumed before running the resume
        // recovery, so surfaceCreated (surface-destroyed case) has fired and
        // the holder has a valid surface. If the surface survived the
        // screensaver and surfaceCreated never fires, this still runs.
        private const val RESUME_RECOVERY_DELAY_MS = 300L
    }

    // Event dispatchers
    val onLoad by EventDispatcher()
    val onPlaybackStateChange by EventDispatcher()
    val onProgress by EventDispatcher()
    val onError by EventDispatcher()
    val onTracksReady by EventDispatcher()
    val onPictureInPictureChange by EventDispatcher()

    private var surfaceView: SurfaceView
    private var renderer: MPVLayerRenderer? = null
    private var rendererVoDriver: String? = null
    private var pipController: PiPController? = null

    private val currentUrl: String? get() = loadedConfig?.url
    private var cachedPosition: Double = 0.0
    private var cachedDuration: Double = 0.0
    private var intendedPlayState: Boolean = false
    // What the resume recovery, the ready and the pause events follow: a pause held through
    // startup reaches mpv after the autoplay set intendedPlayState to play (see MpvStartupPause).
    private val playsOnAfterRecovery: Boolean
        get() = shouldPlayAfterResumeRecovery(intendedPlayState, renderer?.lastRequestPaused == true)
    private var surfaceReady: Boolean = false
    // The source prop's config, loaded once every prop of the update is in
    // (OnViewDidUpdateProps): props apply in no fixed order, and the start has
    // to know whether this view is a preview.
    private val pendingSourceLoad = PendingSourceLoad(::loadVideo)
    private var pendingConfig: VideoLoadConfig? = null
    // The clip playing, to take it back after a player borrowed mpv.
    private var loadedConfig: VideoLoadConfig? = null
    private var rendererStarted: Boolean = false
    // The subtitle preview (the preview prop): gives mpv up to a player.
    // Never the player screen, whose film keeps it.
    private var preview = false
    private val detachedPreviewClip = DetachedPreviewClip()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val giveMpvUp: () -> Unit = { mainHandler.post(::yieldRenderer) }
    private var activeSurface: Surface? = null

    // PiP state tracking
    private val pipHandler = Handler(Looper.getMainLooper())
    private var isInPictureInPicture = false

    // Resume-recovery state: recreate the decoder when returning from the
    // screensaver / app background while paused. See
    // MPVLayerRenderer.recoverVideoOutput for why zero-copy hwdec=mediacodec
    // needs this.
    private var hostActivity: Activity? = null
    private var lifecycleCallbacks: Application.ActivityLifecycleCallbacks? = null
    private var lifecycleRegistered = false
    private val recoverResumeRunnable = Runnable { runResumeRecovery() }

    // Background playback: media session, notification and the media
    // playback foreground service (see MediaPlaybackController), for the
    // player screen only (backgroundPlayback). Created on the first load,
    // while the app is visible, kept across destroy() (the JS stop) and
    // released when the view leaves the window. direct-player unmounts the
    // view between items, so the next item starts it again.
    private var mediaPlayback: MediaPlaybackController? = null
    // Asked for by the player screen only (the backgroundPlayback prop): a
    // view that just shows a clip, the subtitle preview in Settings, took the
    // audio focus and a wake lock, and stopped the user's music.
    private var backgroundPlaybackEnabled = false
    // The host activity is stopped: backgrounded, or the screen is off.
    private var hostStopped = false
    private var nowPlaying: NowPlayingInfo? = null
    private var isLoadingMedia = false
    // mpv keeps its last pause state after a failed load or stream.
    private var playbackFailed = false
    private var playbackSpeedValue = 1.0

    // The user's skip settings, from the player screen (sessionSkipSeconds).
    private var sessionSkipForward = 30.0
    private var sessionSkipBack = 10.0
    // Live TV (the liveStream prop): no seek from the session.
    private var liveStream = false

    private val mediaPlaybackTarget = object : MediaPlaybackTarget {
        override val isPlaying get() = rendererStarted && !playbackFailed && !isPaused()
        override val isBuffering get() = isLoadingMedia
        override val positionSeconds get() = cachedPosition
        override val durationSeconds get() = cachedDuration
        // Cached: getSpeed() is a synchronous mpv property read.
        override val playbackSpeed get() = playbackSpeedValue
        override val isNetworkSource get() = currentUrl?.startsWith("http", ignoreCase = true) == true
        override val nowPlaying get() = this@MpvPlayerView.nowPlaying
        override val seekForwardSeconds get() = sessionSkipForward
        override val seekBackSeconds get() = sessionSkipBack
        override val canSeek get() = !liveStream

        override fun play() = this@MpvPlayerView.play()
        override fun pause() = this@MpvPlayerView.pause()
        override fun seekTo(seconds: Double) = this@MpvPlayerView.seekTo(seconds)
        override fun seekBy(seconds: Double) = this@MpvPlayerView.seekBy(seconds)
    }

    init {
        setBackgroundColor(Color.BLACK)

        // SurfaceView for video rendering. Routes the surface directly to
        // SurfaceFlinger (the OS compositor), giving mpv a standalone
        // surface. TextureView composites into the app's window surface
        // which is less efficient and breaks PiP transitions.
        surfaceView = SurfaceView(context).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        surfaceView.holder.addCallback(this@MpvPlayerView)
        addView(surfaceView)

        // Push dimension updates to mpv on every view bounds change. This
        // is the primary PiP black-screen fix: entering PiP fires a layout
        // pass on the SurfaceView itself, and we proactively tell mpv the
        // new size so it resizes its EGL swapchain before rendering.
        surfaceView.addOnLayoutChangeListener { _, left, top, right, bottom,
                                                  oldLeft, oldTop, oldRight, oldBottom ->
            val w = right - left
            val h = bottom - top
            val oldW = oldRight - oldLeft
            val oldH = oldBottom - oldTop
            if (w > 0 && h > 0 && (w != oldW || h != oldH)) {
                updateSurfaceGeometry(w, h)
            }
        }

        // Initialize PiP controller with Expo's AppContext for proper activity access
        pipController = PiPController(context, appContext)
        pipController?.autoEnterAllowed = backgroundPlaybackEnabled
        pipController?.setPlayerView(surfaceView)
        pipController?.delegate = object : PiPController.Delegate {
            override fun onPlay() {
                play()
            }

            override fun onPause() {
                pause()
            }

            override fun onSeekBy(seconds: Double) {
                seekBy(seconds)
            }

            override fun onPictureInPictureExpected(isExpected: Boolean) {
                onPictureInPictureChange(mapOf("isActive" to false, "isExpected" to isExpected))
            }

            override fun onPictureInPictureModeChanged(isInPiP: Boolean) {
                isInPictureInPicture = isInPiP
                // Closed, the window leaves its activity stopped behind it,
                // and the video played on with nothing to show it.
                if (backgroundPlaybackEnabled && shouldPauseOnPictureInPictureEnd(
                        inPictureInPicture = isInPiP,
                        activityStopped = hostStopped,
                        dismissing = false
                    )) {
                    Log.i(TAG, "Picture in picture closed: pausing")
                    pause()
                }
                if (isInPiP) {
                    // Post size syncs after the PiP layout settles. Two passes
                    // catch both the immediate surface re-attach and the
                    // post-animation layout pass. Replaces the old TextureView
                    // measure/layout polling hack (forcePiPBufferSize).
                    pipHandler.removeCallbacksAndMessages(null)
                    pipHandler.postDelayed({ syncSurfaceSizeToView() }, 100)
                    pipHandler.postDelayed({ syncSurfaceSizeToView() }, 500)
                } else {
                    // Restore from PiP: surface resized back to fullscreen.
                    pipHandler.removeCallbacksAndMessages(null)
                    pipHandler.postDelayed({ syncSurfaceSizeToView() }, 100)
                }
                onPictureInPictureChange(mapOf("isActive" to isInPiP))
            }
        }

        // Watch the host activity's lifecycle to recover the video pipeline
        // when returning from the screensaver while paused.
        registerLifecycleCallbacks()
    }

    /**
     * Start the renderer with the given VO driver.
     * Called lazily on first loadVideo so user settings are available.
     */
    private fun ensureRendererStarted(voDriver: String?) {
        if (rendererStarted) {
            loadPendingVideo()
            return
        }

        try {
            // The renderer owns the libmpv handle and its vo driver is fixed at
            // construction, so it is created lazily here once the source's
            // voDriver (the mpvVoDriver user setting) is known — and recreated
            // if a later source carries a different one (preserves the old
            // behavior where start() received the driver each cycle).
            val wantedVoDriver = voDriver ?: "gpu-next"
            if (renderer == null || rendererVoDriver != wantedVoDriver) {
                renderer?.stop()
                renderer = MPVLayerRenderer(context, voDriver = wantedVoDriver)
                rendererVoDriver = wantedVoDriver
            }
            // Re-assert on every start: cleanup() nulls the delegate while
            // keeping the renderer instance, so a reused view that re-enters
            // with the same voDriver would skip the branch above and never
            // hear onProgress/onError again.
            renderer?.delegate = this
            renderer?.onPreempted = giveMpvUp.takeIf { preview }
            renderer?.startPaused = pendingConfig?.autoplay == false
            renderer?.start(PlayerEngine.Owner.EMBEDDED_VIEW) {
                rendererStarted = true

                // If the surface is already alive (surfaceCreated fired before
                // loadVideo), attach it now. With SurfaceView the surface is
                // owned by the holder, so we read it from there directly.
                surfaceView.holder.surface?.takeIf { it.isValid }?.let { surface ->
                    activeSurface = surface
                    renderer?.attachSurface(surface)
                    syncSurfaceSizeToView()
                }
                loadPendingVideo()
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start renderer: ${e.message}")
            onError(mapOf("error" to "Failed to start renderer: ${e.message}"))
        }
    }

    /**
     * A player wants mpv (a remote Play, a group starting, while this preview
     * is on screen under it): stop the clip and queue behind the
     * player, which goes first. The clip restarts from the top once the
     * player is done; it is decorative, its position does not matter.
     */
    private fun yieldRenderer() {
        val clip = pendingConfig ?: loadedConfig
        Log.i(TAG, "Giving mpv to the player")
        renderer?.stop()
        rendererStarted = false
        loadedConfig = null
        // Gone with its screen: nothing to take back.
        if (clip == null || !isAttachedToWindow) return
        pendingConfig = clip
        if (surfaceReady) ensureRendererStarted(clip.voDriver)
    }

    private fun loadPendingVideo() {
        if (!rendererStarted || !surfaceReady) return
        pendingConfig?.let(::loadVideoInternal)
        pendingConfig = null
    }

    // MARK: - SurfaceHolder.Callback

    override fun surfaceCreated(holder: SurfaceHolder) {
        val surface = holder.surface
        surfaceReady = true

        if (rendererStarted) {
            // The previous Surface reference is holder-owned; do NOT release
            // it (SurfaceView manages its lifecycle). Just track the new one.
            activeSurface = surface
            renderer?.attachSurface(surface)
            // Push the actual view dimensions immediately so mpv doesn't
            // render against stale full-screen geometry during PiP transitions.
            syncSurfaceSizeToView()
        }

        pendingConfig?.let { ensureRendererStarted(it.voDriver) }
    }

    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
        if (width > 0 && height > 0) {
            updateSurfaceGeometry(width, height)
        }
    }

    override fun surfaceDestroyed(holder: SurfaceHolder) {
        surfaceReady = false
        renderer?.detachSurface()
        // Do NOT issue mpv "stop" here. Playback continues against the
        // demuxer; when surfaceCreated fires again (PiP entry/exit, app
        // background/foreground), we re-attach and frames resume. This
        // matches the keep-open=always setting in MPVLayerRenderer.
        //
        // Do NOT release activeSurface — SurfaceView owns it via the holder.
        activeSurface = null
    }

    /**
     * Read the actual SurfaceView width/height and push them to mpv.
     * The PiP transition can fire surfaceCreated before the view's layout
     * has settled to PiP dimensions, so we re-sync after layout passes.
     */
    private fun syncSurfaceSizeToView() {
        if (!surfaceReady) return
        val w = surfaceView.width
        val h = surfaceView.height
        if (w > 0 && h > 0) {
            updateSurfaceGeometry(w, h)
        }
    }

    private fun updateSurfaceGeometry(width: Int, height: Int) {
        renderer?.updateSurfaceSize(width, height)
    }

    // MARK: - Video Loading

    fun setPendingSource(config: VideoLoadConfig) {
        pendingSourceLoad.stage(config)
    }

    fun flushPendingSource() {
        pendingSourceLoad.flush()
    }

    fun loadVideo(config: VideoLoadConfig) {
        val loaded = loadedConfig
        if (loaded != null && loaded.url == config.url &&
            loaded.loop == config.loop && loaded.isLive == config.isLive
        ) {
            // The same file: only what applies while it plays is passed on,
            // and kept with it, so a reload of this config has it too.
            loadedConfig = loaded.copy(audioOnlyWhenHidden = config.audioOnlyWhenHidden)
            renderer?.setAudioOnlyWhenHidden(config.audioOnlyWhenHidden)
            return
        }

        pendingConfig = config
        if (surfaceReady) {
            ensureRendererStarted(config.voDriver)
        }
    }

    private fun loadVideoInternal(config: VideoLoadConfig) {
        loadedConfig = config
        playbackFailed = false
        ensureMediaPlayback()

        renderer?.load(config)

        // Or a play the viewer asked for before the surface was there.
        if (config.autoplay || intendedPlayState) {
            play()
        } else {
            // A running mpv keeps playing until told.
            renderer?.pause()
        }

        onLoad(mapOf("url" to config.url))
    }

    // Convenience method for simple loads
    fun loadVideo(url: String, headers: Map<String, String>? = null) {
        loadVideo(VideoLoadConfig(url = url, headers = headers))
    }

    // MARK: - Background playback

    /** Live TV: the session offers no seek, fast forward, rewind or restart. */
    fun setLiveStream(live: Boolean) {
        if (liveStream == live) return
        liveStream = live
        mediaPlayback?.updatePlaybackState()
    }

    /** How far the session's fast forward and rewind go: the user's skip settings. */
    fun setSessionSkipSeconds(forward: Double?, backward: Double?) {
        forward?.takeIf { it > 0 }?.let { sessionSkipForward = it }
        backward?.takeIf { it > 0 }?.let { sessionSkipBack = it }
    }

    /** Read when the renderer claims mpv; a live renderer follows it too. */
    fun setPreview(enabled: Boolean) {
        preview = enabled
        renderer?.onPreempted = giveMpvUp.takeIf { enabled }
    }

    /** Turns the media session and service on or off, before a load or after it. */
    fun setBackgroundPlayback(enabled: Boolean) {
        if (backgroundPlaybackEnabled == enabled) return
        backgroundPlaybackEnabled = enabled
        pipController?.autoEnterAllowed = enabled
        if (!enabled) releaseMediaPlayback() else if (currentUrl != null) ensureMediaPlayback()
    }

    private fun ensureMediaPlayback() {
        if (!backgroundPlaybackEnabled || mediaPlayback != null) return
        mediaPlayback = MediaPlaybackController(context, mediaPlaybackTarget, "StreamyfinPlayer").also {
            it.start()
        }
    }

    /** Now Playing metadata from JS, for the notification and lock screen. */
    fun setNowPlayingMetadata(metadata: Map<String, Any?>?) {
        nowPlaying = metadata?.let {
            @Suppress("UNCHECKED_CAST")
            NowPlayingInfo(
                title = (it["title"] as? String)?.takeIf { t -> t.isNotBlank() } ?: "Streamyfin",
                subtitle = (it["artist"] as? String)?.takeIf { a -> a.isNotBlank() },
                album = (it["albumTitle"] as? String)?.takeIf { a -> a.isNotBlank() },
                artworkUri = (it["artworkUri"] as? String)?.takeIf { a -> a.isNotBlank() },
                artworkHeaders = (it["artworkHeaders"] as? Map<String, Any?>)
                    ?.mapNotNull { (k, v) -> (v as? String)?.let { value -> k to value } }
                    ?.toMap(),
            )
        }
        mediaPlayback?.updateMetadata()
    }

    private fun releaseMediaPlayback() {
        mediaPlayback?.release()
        mediaPlayback = null
        isLoadingMedia = false
    }

    // MARK: - Playback Controls

    fun play() {
        intendedPlayState = true
        renderer?.play()
        pipController?.setPlaybackRate(1.0)
    }

    fun pause() {
        intendedPlayState = false
        renderer?.pause()
        pipController?.setPlaybackRate(0.0)
    }

    /**
     * Stop playback and release decoder resources.
     *
     * Delegates to [MPVLayerRenderer.stop], which issues mpv's "stop" command
     * on a background thread (flushing the demuxer and releasing the
     * MediaCodec hardware decoder), then destroys the per-instance mpv
     * handle on that thread. See [MPVLib] and [tearDownMpv].
     *
     * Call this BEFORE navigating away from the player screen. A replacement
     * renderer can mount immediately, but ownership keeps it queued until this
     * decoder teardown finishes instead of briefly running two MPV instances.
     */
    fun destroy() {
        renderer?.stop()
        isLoadingMedia = false
        // The next mpv handle starts at 1x; JS sets the speed again if needed.
        playbackSpeedValue = 1.0

        // Reset view-level state so a subsequent loadVideo() on the SAME view
        // instance re-creates the mpv handle and re-attaches the still-live
        // SurfaceView surface. Without this, rendererStarted stays true and
        // ensureRendererStarted() early-returns, so renderer.start() is never
        // called again — but stop() already nulled the renderer's mpv handle.
        // The next loadVideo() then runs loadVideoInternal() -> renderer.load()
        // against mpv == null, where every mpv?.command() (including the
        // "stop" and load commands) silently no-ops, leaving a black frame.
        //
        // This path is hit by direct-player.tsx's goToNextItem()/stop(),
        // which call destroy() immediately before router.replace() to the
        // same route — Expo Router reuses the same MpvPlayerView instance,
        // so the next source load happens on this view without a remount.
        //
        // SurfaceView note: the surface is owned by the holder and survives
        // across destroy()/loadVideo() on the same view instance. The next
        // ensureRendererStarted() reads it from surfaceView.holder.surface.
        rendererStarted = false
        pendingConfig = null
        loadedConfig = null
        activeSurface = null
        // After rendererStarted: the renderer keeps its last pause state, so
        // the session would otherwise go on saying "playing" and hold the
        // wake lock until the next load.
        mediaPlayback?.updatePlaybackState()
    }

    fun seekTo(position: Double) {
        renderer?.seekTo(position)
    }

    fun seekBy(offset: Double) {
        renderer?.seekBy(offset)
    }

    fun setSpeed(speed: Double) {
        renderer?.setSpeed(speed)
        playbackSpeedValue = speed
        mediaPlayback?.updatePlaybackState()
    }

    /** Mute the player itself; the device volume is left untouched. */
    fun setMute(muted: Boolean) {
        renderer?.setMute(muted)
    }

    fun getSpeed(): Double {
        return renderer?.getSpeed() ?: 1.0
    }

    fun isPaused(): Boolean {
        return renderer?.isPausedState ?: true
    }

    fun getCurrentPosition(): Double {
        return cachedPosition
    }

    fun getDuration(): Double {
        return cachedDuration
    }

    // MARK: - Picture in Picture

    fun startPictureInPicture() {
        pipController?.startPictureInPicture()
    }

    fun stopPictureInPicture() {
        pipHandler.removeCallbacksAndMessages(null)
        pipController?.stopPictureInPicture()
    }

    fun isPictureInPictureSupported(): Boolean {
        return pipController?.isPictureInPictureSupported() ?: false
    }

    fun isPictureInPictureActive(): Boolean {
        return pipController?.isPictureInPictureActive() ?: false
    }

    // MARK: - Subtitle Controls

    fun getSubtitleTracks(deliver: (List<Map<String, Any>>) -> Unit) {
        renderer?.readOffMain("getSubtitleTracks", { getSubtitleTracks() }, deliver) ?: deliver(emptyList())
    }

    fun setSubtitleTrack(trackId: Int) {
        renderer?.setSubtitleTrack(trackId)
    }

    fun disableSubtitles() {
        renderer?.disableSubtitles()
    }

    fun getCurrentSubtitleTrack(deliver: (Int) -> Unit) {
        renderer?.readOffMain("getCurrentSubtitleTrack", { getCurrentSubtitleTrack() }, deliver) ?: deliver(0)
    }

    fun addSubtitleFile(url: String, select: Boolean = true) {
        renderer?.addSubtitleFile(url, select)
    }

    // MARK: - Subtitle Positioning

    fun setSubtitlePosition(position: Int) {
        renderer?.setSubtitlePosition(position)
    }

    fun setSubtitleScale(scale: Double) {
        renderer?.setSubtitleScale(scale)
    }

    fun setSubtitleDelay(seconds: Double) {
        renderer?.setSubtitleDelay(seconds)
    }

    fun setSubtitleMarginY(margin: Int) {
        renderer?.setSubtitleMarginY(margin)
    }

    fun setSubtitleAlignX(alignment: String) {
        renderer?.setSubtitleAlignX(alignment)
    }

    fun setSubtitleAlignY(alignment: String) {
        renderer?.setSubtitleAlignY(alignment)
    }

    fun setSubtitleStyle(config: Map<String, Any>) {
        renderer?.setSubtitleStyle(config)
    }

    fun setSubtitleFontSize(size: Int) {
        renderer?.setSubtitleFontSize(size)
    }

    fun setSubtitleBorderStyle(style: String) {
        renderer?.setSubtitleBorderStyle(style)
    }

    fun setSubtitleBackgroundColor(color: String) {
        renderer?.setSubtitleBackgroundColor(color)
    }

    fun setSubtitleAssOverride(mode: String) {
        renderer?.setSubtitleAssOverride(mode)
    }

    // MARK: - Audio Track Controls

    fun getAudioTracks(deliver: (List<Map<String, Any>>) -> Unit) {
        renderer?.readOffMain("getAudioTracks", { getAudioTracks() }, deliver) ?: deliver(emptyList())
    }

    fun setAudioTrack(trackId: Int) {
        renderer?.setAudioTrack(trackId)
    }

    fun getCurrentAudioTrack(deliver: (Int) -> Unit) {
        renderer?.readOffMain("getCurrentAudioTrack", { getCurrentAudioTrack() }, deliver) ?: deliver(0)
    }

    // MARK: - Video Scaling

    private var _isZoomedToFill: Boolean = false

    fun setZoomedToFill(zoomed: Boolean) {
        _isZoomedToFill = zoomed
        renderer?.setZoomedToFill(zoomed)
    }

    fun isZoomedToFill(): Boolean {
        return _isZoomedToFill
    }

    // MARK: - Technical Info

    fun getTechnicalInfo(deliver: (Map<String, Any>) -> Unit) {
        renderer?.readOffMain("getTechnicalInfo", { getTechnicalInfo() }, deliver) ?: deliver(emptyMap())
    }

    // MARK: - MPVLayerRenderer.Delegate

    override fun onPositionChanged(position: Double, duration: Double, cacheSeconds: Double) {
        cachedPosition = position
        cachedDuration = duration

        // Update PiP progress
        if (pipController?.isPictureInPictureActive() == true) {
            pipController?.setCurrentTime(position, duration)
        }

        onProgress(mapOf(
            "position" to position,
            "duration" to duration,
            "progress" to if (duration > 0) position / duration else 0.0,
            "cacheSeconds" to cacheSeconds
        ))
        mediaPlayback?.onPositionTick()
    }

    override fun onPauseChanged(isPaused: Boolean) {
        pipController?.setPlaybackRate(if (isPaused) 0.0 else 1.0)
        mediaPlayback?.updatePlaybackState()

        onPlaybackStateChange(mapOf(
            "isPaused" to isPaused,
            "isPlaying" to !isPaused,
            // mpv reports it late: a newer play or pause can already be on its way.
            "isRequested" to (isPaused != playsOnAfterRecovery)
        ))
    }

    override fun onLoadingChanged(isLoading: Boolean) {
        isLoadingMedia = isLoading
        mediaPlayback?.updatePlaybackState()
        onPlaybackStateChange(mapOf(
            "isLoading" to isLoading
        ))
    }

    override fun onReadyToSeek() {
        onPlaybackStateChange(mapOf(
            "isReadyToSeek" to true,
            // mpv reports a play or pause asked for just before only after this.
            "isPaused" to !playsOnAfterRecovery
        ))
    }

    override fun onTracksReady() {
        onTracksReady(emptyMap<String, Any>())
    }

    override fun onVideoDimensionsChanged(width: Int, height: Int) {
        pipController?.setVideoDimensions(width, height)
    }

    override fun onError(message: String) {
        isLoadingMedia = false
        playbackFailed = true
        mediaPlayback?.updatePlaybackState()
        onError(mapOf("error" to message))
    }

    // MARK: - Resume Recovery

    /**
     * Recreate the decoder when returning from the Android TV screensaver (or
     * app background) while paused. Triggered from the host activity's
     * onResume; the work is in [MPVLayerRenderer.recoverVideoOutput]. The
     * playing case is skipped — the render thread re-primes the VO on surface
     * reattach by itself — as is PiP (it owns its surface lifecycle).
     */
    private fun runResumeRecovery() {
        if (!rendererStarted) return
        if (pipController?.isPictureInPictureActive() == true) return
        // Playing no longer self-heals: after the async-start/ownership rework
        // the VO doesn't reliably re-prime on surface re-attach, and with
        // FLAG_KEEP_SCREEN_ON now released on pause the screensaver can kill
        // the surface mid-playback too. Check the actual pipeline state —
        // audio can keep playing while the video track is dead (vid=no).
        val surface = surfaceView.holder.surface?.takeIf { it.isValid }
        val videoBroken = renderer?.isVideoOutputBroken() ?: false
        val playing = playsOnAfterRecovery
        if (playing && !videoBroken) {
            Log.i(TAG, "[Recover] onResume recovery — playing and pipeline healthy, skipping")
            return
        }
        Log.i(
            TAG,
            "[Recover] onResume recovery — paused=${!playing}, videoBroken=$videoBroken, surfaceValid=${surface != null}"
        )
        renderer?.playbackResumeIntent = playing
        renderer?.recoverVideoOutput(surface)
    }

    private fun registerLifecycleCallbacks() {
        if (lifecycleRegistered) return
        // Resume-recovery used to be TV-only (phones were assumed to self-heal
        // via surfaceCreated → attachSurface). That no longer holds: with
        // FLAG_KEEP_SCREEN_ON released on pause the screensaver can kill the
        // surface mid-playback on phones too, and the VO doesn't reliably
        // re-prime after the async-start/ownership rework — audio keeps
        // playing against a dead video track. Register everywhere.
        Log.i(TAG, "[Recover] registering lifecycle recovery (isTv=${renderer?.isTv})")
        val app = context.applicationContext as? Application ?: run {
            Log.w(TAG, "Cannot register lifecycle callbacks: no Application")
            return
        }
        lifecycleCallbacks = object : Application.ActivityLifecycleCallbacks {
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
            override fun onActivityStarted(activity: Activity) {
                if (activity === hostActivity) hostStopped = false
            }
            override fun onActivityResumed(activity: Activity) {
                val host = hostActivity ?: findActivity().also { hostActivity = it }
                if (activity !== host) {
                    if (host == null) {
                        Log.i(TAG, "[Recover] onActivityResumed — host unresolved, activity=${activity.javaClass.simpleName}; skipping")
                    }
                    return
                }
                Log.i(
                    TAG,
                    "[Recover] onActivityResumed — host resumed, hasMedia=${currentUrl != null}, pip=${pipController?.isPictureInPictureActive()}, paused=${!playsOnAfterRecovery}"
                )
                // Only recover when there's loaded media and we're not in PiP.
                // Playing-but-broken is filtered inside runResumeRecovery via
                // the actual pipeline state, so healthy playback resumes with
                // no reload.
                if (currentUrl == null) return
                if (pipController?.isPictureInPictureActive() == true) return
                // Post past the resume/surfaceCreated race so the holder has a
                // valid surface, then recreate the decoder against it.
                pipHandler.removeCallbacks(recoverResumeRunnable)
                pipHandler.postDelayed(recoverResumeRunnable, RESUME_RECOVERY_DELAY_MS)
            }
            override fun onActivityPaused(activity: Activity) {
                if (activity === hostActivity) {
                    Log.i(TAG, "[Recover] onActivityPaused — host paused")
                }
            }
            override fun onActivityStopped(activity: Activity) {
                if (activity !== hostActivity) return
                Log.i(TAG, "[Recover] onActivityStopped — host stopped")
                hostStopped = true
                // Only the player screen plays on with the screen off (the
                // service is what keeps it going): leaving the app with the
                // screen on is leaving the video.
                if (shouldPauseOnActivityStop(
                        isTelevision = DeviceKind.isTelevision(activity),
                        backgroundPlayback = backgroundPlaybackEnabled,
                        screenInteractive = (activity.getSystemService(Context.POWER_SERVICE) as? PowerManager)?.isInteractive ?: true,
                        inPictureInPicture = isInPictureInPicture,
                        changingConfigurations = activity.isChangingConfigurations,
                        dismissing = false
                    )) {
                    Log.i(TAG, "Player left with no picture in picture: pausing")
                    pause()
                }
            }
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
            override fun onActivityDestroyed(activity: Activity) {}
        }
        app.registerActivityLifecycleCallbacks(lifecycleCallbacks)
        lifecycleRegistered = true
    }

    private fun unregisterLifecycleCallbacks() {
        pipHandler.removeCallbacks(recoverResumeRunnable)
        if (!lifecycleRegistered) return
        val app = context.applicationContext as? Application
        lifecycleCallbacks?.let { app?.unregisterActivityLifecycleCallbacks(it) }
        lifecycleCallbacks = null
        lifecycleRegistered = false
    }

    private fun findActivity(): Activity? {
        // Prefer Expo's currentActivity. The view's Context is a ReactContext
        // whose base is the Application, not the Activity, so walking the
        // context chain does not reliably reach the Activity. Mirrors
        // PiPController.getActivity().
        appContext.currentActivity?.let { return it }
        var ctx: Context = context
        while (ctx is ContextWrapper) {
            if (ctx is Activity) return ctx
            ctx = ctx.baseContext
        }
        return null
    }

    // MARK: - Cleanup

    /**
     * Proactively tear down the player. Called from onDetachedFromWindow so
     * the app releases mpv + decoder buffers when the View detaches from the
     * window. The JS-facing destroy() is intentionally thinner (just
     * renderer.stop()) — see this thread for why the full teardown was kept
     * off the JS path.
     */
    fun cleanup() {
        pipHandler.removeCallbacksAndMessages(null)
        mainHandler.removeCallbacksAndMessages(null)
        releaseMediaPlayback()
        unregisterLifecycleCallbacks()
        pipController?.stopPictureInPicture()
        renderer?.stop()
        renderer?.delegate = null

        // SurfaceView owns the Surface via its holder — do NOT release it.
        activeSurface = null
        surfaceReady = false
        pendingConfig = null
        loadedConfig = null
        rendererStarted = false
    }

    // A preview whose screen comes back (a JS player closed over it) starts its
    // clip again; cleanup() on the detach dropped it and freed mpv.
    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        val clip = detachedPreviewClip.takeBack(queued = pendingConfig) ?: return
        Log.i(TAG, "Preview back on screen: starting its clip again")
        registerLifecycleCallbacks()
        pendingConfig = clip
        if (surfaceReady) ensureRendererStarted(clip.voDriver)
    }

    override fun onDetachedFromWindow() {
        super.onDetachedFromWindow()
        detachedPreviewClip.keep(preview, pendingConfig ?: loadedConfig)
        cleanup()
    }
}
