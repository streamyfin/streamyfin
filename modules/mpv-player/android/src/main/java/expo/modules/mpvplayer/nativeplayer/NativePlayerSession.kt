package expo.modules.mpvplayer.nativeplayer

import expo.modules.mpvplayer.playback.shouldPauseOnPictureInPictureEnd
import expo.modules.mpvplayer.playback.shouldPauseOnActivityStop
import android.os.PowerManager
import android.app.Activity
import android.app.PictureInPictureParams
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.ViewGroup
import android.view.WindowManager
import android.view.accessibility.AccessibilityManager
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.annotation.RequiresApi
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.core.app.OnPictureInPictureModeChangedProvider
import androidx.core.app.PictureInPictureModeChangedInfo
import androidx.core.util.Consumer
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.setViewTreeLifecycleOwner
import androidx.lifecycle.setViewTreeViewModelStoreOwner
import androidx.savedstate.SavedStateRegistryOwner
import androidx.savedstate.setViewTreeSavedStateRegistryOwner
import expo.modules.kotlin.Promise
import expo.modules.mpvplayer.DeviceKind
import expo.modules.mpvplayer.MPVLayerRenderer
import expo.modules.mpvplayer.cast.RemotePlayerRequests
import expo.modules.mpvplayer.cast.output.OutputPickerPresenter
import expo.modules.mpvplayer.cast.output.OutputPickerStrings
import expo.modules.mpvplayer.nativeplayer.engine.ChromeEngine
import expo.modules.mpvplayer.nativeplayer.engine.ExoPlayerEngine
import expo.modules.mpvplayer.nativeplayer.engine.NativeEngineKind
import expo.modules.mpvplayer.nativeplayer.engine.PlayerEngine
import expo.modules.mpvplayer.nativeplayer.engine.RenderingEngine
import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig
import expo.modules.mpvplayer.nativeplayer.ui.PlayerScreen
import expo.modules.mpvplayer.nativeplayer.ui.PlayerTheme
import expo.modules.mpvplayer.nativeplayer.ui.tv.TvPlayerScreen
import expo.modules.mpvplayer.nativeplayer.ui.tv.TvPlayerTheme
import java.util.concurrent.atomic.AtomicReference

class NativePlayerSession(
    private val emit: (String, Map<String, Any?>) -> Unit,
    private val onTornDown: () -> Unit,
    private val presenterProvider: () -> Activity?
) : SurfaceHolder.Callback, PresentedPlayer {

    companion object {
        private const val TAG = "NativePlayerSession"

        // How long a stream waits for the display mode it asked for before loading anyway: the window manager applies
        // it a few frames in (~210 ms measured on an Amlogic box), and a switch that is refused never arrives at all.
        private const val DISPLAY_SETTLE_TIMEOUT_MS = 1_500L
        private const val DISPLAY_SETTLE_POLL_MS = 16L
        // Grace window after onActivityResumed before running resume recovery,
        // so surfaceCreated has fired and the holder has a valid surface. Same
        // value as MpvPlayerView's TV recovery delay.
        private const val RESUME_RECOVERY_DELAY_MS = 500L
    }

    private enum class PresentationCancellation(val code: String) {
        CANCELLED("PRESENT_CANCELLED"),
        STOPPED("PRESENT_STOPPED"),
        HOST_LOST("PRESENT_HOST_LOST")
    }

    override val viewModel = PlayerViewModel()
    override val acceptsJsTransport = true
    var engine: ChromeEngine? = null

    // The screen of a local engine; null for one without, whose surface paths do not run.
    private val rendering: RenderingEngine?
        get() = engine as? RenderingEngine
    private var mediaSessionController: MediaSessionController? = null

    private var hostActivity: Activity? = null
    private var overlayContainer: FrameLayout? = null
    private var surfaceView: SurfaceView? = null
    private var composeView: ComposeView? = null
    private var backCallback: OnBackPressedCallback? = null

    private var surfaceReady = false
    private var rendererStarted = false
    private var wasPresented = false
    private val presentationCancellation = AtomicReference<PresentationCancellation>()
    private val isDismissing: Boolean get() = presentationCancellation.get() != null
    private var pendingConfig: PlayerPresentConfigRecord? = null
    private var lastLoadedUrl: String? = null

    /** Set once a stream of this session reached the engine: JS takes no next episode before that. */
    private var firstStreamLoaded = false

    /// Set once playback has begun (isPlaying has been true at least once), so
    /// syncKeepScreenOn only clears FLAG_KEEP_SCREEN_ON on a genuine pause —
    /// not during the initial load before the first frame, where the flag must
    /// stay set to keep the screen awake while the stream buffers.
    private var playbackStarted = false

    private var pipReceiverRegistered = false
    private var pipModeListener: Consumer<PictureInPictureModeChangedInfo>? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    // Resume-recovery: recreate the decoder when returning from the
    // screensaver / app background. The system can destroy the SurfaceView's
    // surface while the player is alive; re-attaching (surfaceCreated) is not
    // enough on TV's zero-copy hwdec=mediacodec — the decoder stays bound to
    // dead buffers and mpv leaves the video track dead while audio keeps
    // playing (black screen). Only a reload rebuilds it: see
    // MPVLayerRenderer.recoverVideoOutput.
    private var lifecycleCallbacks: android.app.Application.ActivityLifecycleCallbacks? = null
    private var lifecycleRegistered = false
    private val recoverResumeRunnable = Runnable { runResumeRecovery() }

    /** Between the host activity's onStop and its next onStart. */
    private var hostActivityStopped = false

    // Refresh-rate matching: the mode we switched the window to, and the
    // window attribute that was there before, so dismiss hands the display
    // back to the system instead of leaving playback's rate pinned.
    private var originalPreferredDisplayModeId: Int? = null

    // A load waiting for the display mode to apply belongs to one startStream: a newer stream, or a dismissal, bumps
    // this so the wait it left behind cannot hand over a stream nobody asked for.
    private var loadGeneration = 0L

    // The stream waiting for its display mode: not the engine's yet, so a play or pause given meanwhile is recorded on
    // it rather than lost, as pendingConfig does for a stream waiting for its surface.
    private var awaitingDisplayConfig: PlayerPresentConfigRecord? = null

    /** The play state the PiP window's buttons were last built for. */
    private var pipActionsPlaying: Boolean? = null

    private val pipBroadcastReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            when (intent?.action) {
                PiPActions.ACTION_PIP_PLAY_PAUSE -> {
                    viewModel.togglePlayPause()
                    updatePiPParams(viewModel.isPlaying)
                }
                PiPActions.ACTION_PIP_SKIP_FORWARD -> {
                    viewModel.seekBy(15.0)
                }
                PiPActions.ACTION_PIP_SKIP_BACKWARD -> {
                    viewModel.seekBy(-15.0)
                }
            }
        }
    }

    init {
        viewModel.emit = { event, payload -> emit(event, payload) }
        viewModel.onDismissRequested = { reason ->
            dismiss(reason)
        }
        viewModel.onLocalTransport = { playing ->
            // A stream waiting for its surface, or for its display mode, opens as last asked, and one that opens paused
            // never plays to let the screen sleep (see load).
            (pendingConfig ?: awaitingDisplayConfig)?.let {
                it.stream.autoplay = playing
                playbackStarted = !playing
            }
        }
        viewModel.onRotateRequested = {
            val orientation = hostActivity?.resources?.configuration?.orientation
            val target =
                if (orientation == Configuration.ORIENTATION_LANDSCAPE) "portrait" else "landscape"
            emit("onOrientationChangeRequested", mapOf("orientation" to target))
        }
        viewModel.onHDRModeDetected = { isHdr, fps ->
            emit("onHDRModeDetected", mapOf("isHdr" to isHdr, "fps" to fps))
        }
        viewModel.onHapticRequested = {
            hostActivity?.window?.decorView?.performHapticFeedback(
                android.view.HapticFeedbackConstants.VIRTUAL_KEY
            )
        }
        viewModel.onHapticRequested = {
            hostActivity?.window?.decorView?.performHapticFeedback(
                android.view.HapticFeedbackConstants.VIRTUAL_KEY
            )
        }
    }

    private fun runOnMain(action: Runnable) {
        if (Looper.myLooper() == Looper.getMainLooper()) action.run() else mainHandler.post(action)
    }

    private fun rejectCancelledPresentation(promise: Promise) {
        promise.reject(presentationCancellation.get().code, "The player ended before it was presented", null)
    }

    fun present(config: PlayerPresentConfigRecord, promise: Promise) {
        // React Native can clear currentActivity before the queued setup sees the destroyed host.
        val presenter = runCatching(presenterProvider)
        runOnMain {
            if (isDismissing) {
                rejectCancelledPresentation(promise)
                return@runOnMain
            }
            try {
                val activity = presenter.getOrThrow() ?: run {
                    // A Stop that arrived during lookup already owns the module slot's release.
                    if (teardownImmediately()) {
                        promise.reject("NO_PRESENTER", "Could not find an Activity to present the native player from", null)
                    } else {
                        rejectCancelledPresentation(promise)
                    }
                    return@runOnMain
                }
                if (isDismissing || activity.isDestroyed || activity.isFinishing) {
                    dismiss("closeButton", PresentationCancellation.HOST_LOST)
                    rejectCancelledPresentation(promise)
                    return@runOnMain
                }
                hostActivity = activity
                registerLifecycleCallbacks()

                val isTv = DeviceKind.isTelevision(activity)
                viewModel.isTvChrome = isTv

                // A remote Play can open the player over the app's sheet: the sheet goes first, as on iOS.
                OutputPickerPresenter.dismissForPlayer()
                val newEngine = createEngine(activity, config)
                newEngine.delegate = viewModel
                viewModel.engine = newEngine
                viewModel.applyCapabilities(pictureInPictureSupported = isPiPSupported(), allowCast = config.ui.allowCast)
                // The Cast sheet, open from now on, and the player's own texts take their strings from here: the
                // config is applied further down, once its listeners are set.
                viewModel.uiOptions = config.ui
                viewModel.strings = PlayerStrings(config.ui.strings)
                followCastIfAllowed(activity)
                // The menus follow the engine built here: a later load never swaps it.
                viewModel.isMpvEngine = NativeEngineKind.of(config.engine) == NativeEngineKind.MPV
                this.engine = newEngine

                val accessibility = activity.getSystemService(AccessibilityManager::class.java)
                viewModel.isTalkBackOn = { accessibility?.isTouchExplorationEnabled == true }

                // Initialize controllers
                if (!isTv) {
                    val volumeCtrl = SystemVolumeController(activity)
                    val brightnessCtrl = BrightnessController(activity)
                    viewModel.volumeController = volumeCtrl
                    viewModel.brightnessController = brightnessCtrl

                    volumeCtrl.onExternalChange = {
                        viewModel.revealVolumeSliderTransiently()
                    }
                    volumeCtrl.onMuteStateChanged = { muted ->
                        viewModel.onDeviceMuteChanged(muted)
                    }
                    // A player opened while the device is already muted must
                    // start in that state: the controller only reports changes.
                    viewModel.onDeviceMuteChanged(volumeCtrl.volume <= 0.001f, seed = true)
                }

                // Swiped away from recents, it ends as if the user closed it:
                // the progress is saved and a new play request can present.
                val mediaCtrl = MediaSessionController(activity, viewModel) { dismiss("closeButton") }
                mediaSessionController = mediaCtrl
                mediaCtrl.start()

                viewModel.onPlaybackStateSync = {
                    mediaSessionController?.updatePlaybackState()
                    syncKeepScreenOn()
                    // The PiP window's play/pause button follows the decoder,
                    // not the press: in a SyncPlay group a press is a request,
                    // and the state changes when the group's command runs.
                    if (viewModel.isPlaying != pipActionsPlaying) updatePiPParams(viewModel.isPlaying)
                }
                viewModel.onMetadataSync = {
                    mediaSessionController?.updateMetadata()
                }
                viewModel.onPositionSync = {
                    mediaSessionController?.onPositionTick()
                }
                viewModel.onVideoGeometrySync = { updatePiPParams(viewModel.isPlaying) }

                // Setup Overlay Views on MainActivity
                setupOverlay(activity, config, isTv)
                // Before the promise answers: JS then sends what it learns next (next episode, episode list,
                // segments, SyncPlay group), and a config applied once the engine started erased it.
                viewModel.apply(config)
                // A replacement that disabled PiP must not take over a window it never asked for.
                if (config.ui.allowPip) PendingPictureInPictureExit.cancel(activity)

                newEngine.start(PlayerEngine.Owner.NATIVE_SESSION) {
                    if (isDismissing || engine !== newEngine) return@start
                    rendererStarted = true
                    // The engine is the new one here: rendering is its screen, when it has one.
                    surfaceView?.takeIf { it.holder.surface?.isValid == true }?.let { sv ->
                        rendering?.attachSurfaceView(sv)
                        syncSurfaceSize()
                    }
                    // A load that came meanwhile has applied its config already: only its stream waited.
                    val configToLoad = pendingConfig ?: config
                    pendingConfig = null
                    startStream(configToLoad)
                }

                if (isDismissing) {
                    rejectCancelledPresentation(promise)
                } else {
                    wasPresented = true
                    promise.resolve(null)
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to present native player: ${e.message}", e)
                if (teardownImmediately()) {
                    promise.reject("PRESENT_FAILED", e.message, e)
                } else {
                    rejectCancelledPresentation(promise)
                }
            }
        }
    }

    /**
     * Build the engine the chrome drives, from the config's `engine` field: no field means
     * mpv (older JS configs). The module refuses a name the chrome does not build, so an
     * unknown one never starts mpv in its place.
     */
    private fun createEngine(activity: Activity, config: PlayerPresentConfigRecord): ChromeEngine {
        val kind = NativeEngineKind.of(config.engine) ?: throw UnsupportedEngineException(config.engine)
        return when (kind) {
            NativeEngineKind.MPV -> MPVLayerRenderer(activity, voDriver = resolveMpvVoDriver(config.voDriver))
            NativeEngineKind.EXOPLAYER -> ExoPlayerEngine(activity)
        }
    }

    private fun setupOverlay(activity: Activity, config: PlayerPresentConfigRecord, isTv: Boolean) {
        val container = if (isTv) {
            val keyHandler = TvRemoteKeyHandler(viewModel, onExitRequested = { dismiss("closeButton") })
            TvOverlayContainer(activity, keyHandler).apply {
                layoutParams = FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
                setBackgroundColor(Color.BLACK)
            }
        } else {
            val keyHandler = PhoneKeyHandler(viewModel, onExitRequested = { dismiss("closeButton") })
            PhoneOverlayContainer(activity, keyHandler).apply {
                layoutParams = FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
                setBackgroundColor(Color.BLACK)
            }
        }
        overlayContainer = container
        // Zoom-to-fill on the Exo engine sizes the SurfaceView beyond the
        // container's bounds; let the overflow render. Harmless for mpv
        // (whose panscan stays inside the surface).
        container.clipChildren = false
        container.clipToPadding = false

        val sView = SurfaceView(activity).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }
        sView.holder.addCallback(this)
        surfaceView = sView
        container.addView(sView)

        // Engine-provided layer (e.g. the Exo SubtitleView) sits between the
        // video surface and the chrome so cues render over video but under
        // the controls. mpv provides none (subtitles render in-surface).
        rendering?.subtitleOverlay?.let { overlay ->
            overlay.layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            container.addView(overlay)
        }

        // Size updates come from the CONTAINER (viewport), not the
        // SurfaceView: the Exo engine resizes the surface for zoom-to-fill,
        // so surface-view dims would feed back into the zoom math. For mpv
        // the container and surface are always the same size.
        container.addOnLayoutChangeListener { _, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom ->
            val w = right - left
            val h = bottom - top
            if (w > 0 && h > 0 && (w != (oldRight - oldLeft) || h != (oldBottom - oldTop))) {
                updateSurfaceGeometry(w, h)
                // The window grows out of where the picture is: a rotation moves it. Not in the
                // window, where the layout is the window's own size.
                val inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                    hostActivity?.isInPictureInPictureMode == true
                if (!inPip) updatePiPParams(viewModel.isPlaying)
            }
        }

        val cView = ComposeView(activity).apply {
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        }

        // Install ViewTree owners so Compose functions properly on ReactActivity
        (activity as? LifecycleOwner)?.let { cView.setViewTreeLifecycleOwner(it) }
        (activity as? ViewModelStoreOwner)?.let { cView.setViewTreeViewModelStoreOwner(it) }
        (activity as? SavedStateRegistryOwner)?.let { cView.setViewTreeSavedStateRegistryOwner(it) }

        if (isTv) {
            val tvContainer = container as? TvOverlayContainer
            cView.setContent {
                PlayerTheme {
                    TvPlayerTheme {
                        // The ui/tv composables are authored oversized for a
                        // 10-foot layout; shrink every dp/sp in the chrome
                        // through one density override.
                        val base = LocalDensity.current
                        CompositionLocalProvider(
                            LocalDensity provides Density(
                                density = base.density * PlayerConstants.TV_CHROME_SCALE,
                                fontScale = base.fontScale
                            )
                        ) {
                            TvPlayerScreen(
                                viewModel = viewModel,
                                onZoneChanged = { zone: TvFocusZone -> tvContainer?.onZoneChanged(zone) }
                            )
                        }
                    }
                }
            }
        } else {
            cView.setContent {
                PlayerTheme {
                    PlayerScreen(
                        viewModel = viewModel,
                        onPipClick = if (viewModel.capabilities.pictureInPicture) {
                            { enterPiP() }
                        } else null
                    )
                }
            }
        }
        composeView = cView
        container.addView(cView)

        // Immersive full-screen window insets
        try {
            val window = activity.window
            WindowCompat.setDecorFitsSystemWindows(window, false)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                window.attributes.layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
            val insetsController = WindowCompat.getInsetsController(window, window.decorView)
            insetsController.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            insetsController.hide(WindowInsetsCompat.Type.systemBars())
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } catch (e: Exception) {
            Log.w(TAG, "Could not set immersive window insets: ${e.message}")
        }

        // Add overlay to activity window
        accessibility.hideAppOf(activity)
        activity.addContentView(
            container,
            ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        if (!isTv) {
            container.requestFocus()
            (activity as? ComponentActivity)?.let { owner ->
                backCallback = object : OnBackPressedCallback(true) {
                    override fun handleOnBackPressed() {
                        handlePhoneBack(viewModel) { dismiss("closeButton") }
                    }
                }.also { owner.onBackPressedDispatcher.addCallback(it) }
            }
            setupPiP(activity, config.ui.allowPip)
        }
    }

    /**
     * Keep the screen on while playback is running and clear it on pause so
     * the system screensaver can kick in — JS parity with the expo-keep-awake
     * tag in direct-player (activates on play, releases on pause). Called from
     * onPlaybackStateSync, which fires on play/pause, loading and seek.
     *
     * The flag only clears once playback has actually begun AND buffering has
     * finished — during the initial load (and replacement-stream swaps) before
     * the first frame isPlaying is false and isBuffering is true, and clearing
     * there would let the screen sleep mid-load. apply() fires
     * onPlaybackStateSync before the new stream starts, so both guards are
     * needed: load() resets playbackStarted, and this holds the flag whenever
     * the view model is buffering.
     */
    private fun syncKeepScreenOn() {
        val window = hostActivity?.window ?: return
        // A paused group is a break, not the end: once the screen times out
        // the host activity stops, and a stopped activity leaves the group.
        if (viewModel.isPlaying || viewModel.isBuffering || viewModel.syncPlayActive) {
            if (viewModel.isPlaying) playbackStarted = true
            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else if (playbackStarted) {
            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    // MARK: - Resume Recovery

    /**
     * Recreate the decoder when returning from the Android TV screensaver (or
     * app background / lock screen). surfaceCreated re-attaches the new
     * surface, but that alone doesn't rebuild a decoder left bound to a dead
     * surface — audio keeps playing against a black screen. Check the actual
     * pipeline health; only reload when the video output is genuinely broken.
     * Healthy playing playback resumes untouched.
     */
    private fun runResumeRecovery() {
        if (!rendererStarted) return
        if (viewModel.isPipActive) return
        val surface = surfaceView?.holder?.surface?.takeIf { it.isValid }
        val videoBroken = rendering?.isVideoOutputBroken() ?: false
        val playing = viewModel.isPlaying
        if (playing && !videoBroken) {
            Log.i(TAG, "[Recover] onResume recovery — playing and pipeline healthy, skipping")
            return
        }
        Log.i(
            TAG,
            "[Recover] onResume recovery — paused=${!playing}, videoBroken=$videoBroken, surfaceValid=${surface != null}"
        )
        // Preserve position/tracks/loop/external subs across the reload and
        // follow the user's play intent afterwards.
        engine?.playbackResumeIntent = playing
        rendering?.recoverVideoOutput(surface)
    }

    private fun registerLifecycleCallbacks() {
        if (lifecycleRegistered) return
        Log.i(TAG, "[Recover] registering lifecycle recovery")
        val app = hostActivity?.applicationContext as? android.app.Application ?: run {
            Log.w(TAG, "Cannot register lifecycle callbacks: no Application")
            return
        }
        lifecycleCallbacks = object : android.app.Application.ActivityLifecycleCallbacks {
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
            override fun onActivityStarted(activity: Activity) {
                if (activity === hostActivity) hostActivityStopped = false
            }
            override fun onActivityResumed(activity: Activity) {
                if (activity !== hostActivity) return
                if (!rendererStarted) return
                // Post past the resume/surfaceCreated race so the holder has a
                // valid surface, then check pipeline health.
                mainHandler.removeCallbacks(recoverResumeRunnable)
                mainHandler.postDelayed(recoverResumeRunnable, RESUME_RECOVERY_DELAY_MS)
            }
            override fun onActivityPaused(activity: Activity) {}
            override fun onActivityStopped(activity: Activity) {
                if (activity !== hostActivity) return
                hostActivityStopped = true
                val inPictureInPicture = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                    activity.isInPictureInPictureMode
                if (shouldLeaveSyncPlayOnActivityStop(
                        ownsActivity = activity === hostActivity,
                        syncPlayActive = viewModel.syncPlayActive,
                        inPictureInPicture = inPictureInPicture,
                        changingConfigurations = activity.isChangingConfigurations,
                        dismissing = isDismissing
                    )) {
                    // AppState can report background before the PiP change reaches
                    // JS. Android's stopped/PiP state owns this decision instead.
                    suspendSyncPlayInBackground("stopped non-PiP host activity")
                    return
                }
                if (!viewModel.syncPlayActive && shouldPauseOnActivityStop(
                        isTelevision = DeviceKind.isTelevision(activity),
                        // The native chrome always runs its media session.
                        backgroundPlayback = true,
                        screenInteractive = isScreenInteractive(activity),
                        inPictureInPicture = inPictureInPicture,
                        changingConfigurations = activity.isChangingConfigurations,
                        dismissing = isDismissing
                    )) {
                    Log.i(TAG, "Player left with no picture in picture: pausing")
                    viewModel.pause()
                }
            }
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
            override fun onActivityDestroyed(activity: Activity) {
                if (activity !== hostActivity) return
                // The overlay went with the activity while the process, the JS
                // session and the module live on. Ended as a swipe from recents
                // is: JS saves the progress, and the next play can present.
                Log.i(TAG, "Host activity destroyed: closing the player")
                dismiss("closeButton", PresentationCancellation.HOST_LOST)
            }
        }
        app.registerActivityLifecycleCallbacks(lifecycleCallbacks)
        lifecycleRegistered = true
    }

    private fun isScreenInteractive(context: Context): Boolean =
        (context.getSystemService(Context.POWER_SERVICE) as? PowerManager)?.isInteractive ?: true

    private fun unregisterLifecycleCallbacks() {
        mainHandler.removeCallbacks(recoverResumeRunnable)
        if (!lifecycleRegistered) return
        val app = hostActivity?.applicationContext as? android.app.Application
        lifecycleCallbacks?.let { app?.unregisterActivityLifecycleCallbacks(it) }
        lifecycleCallbacks = null
        lifecycleRegistered = false
    }

    private fun setupPiP(activity: Activity, allowPip: Boolean) {
        // The capabilities, not the device alone: a remote engine has no picture to float.
        if (!viewModel.capabilities.pictureInPicture) return

        registerPiPReceiver(activity)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                val params = PictureInPictureParams.Builder()
                    .setAutoEnterEnabled(allowPip)
                    .withVideoGeometry()
                    .setActions(PiPActions.buildActions(activity, viewModel.isPlaying, canSeek = !viewModel.isLive))
                    .build()
                activity.setPictureInPictureParams(params)
            } catch (e: Exception) {
                Log.w(TAG, "Failed to set initial PiP params: ${e.message}")
            }
        }

        if (activity is OnPictureInPictureModeChangedProvider) {
            pipModeListener = Consumer<PictureInPictureModeChangedInfo> { info ->
                onPiPModeChanged(info.isInPictureInPictureMode)
            }.also {
                activity.addOnPictureInPictureModeChangedListener(it)
            }
        }
    }

    /**
     * The app left the screen with no picture in picture to play in: a member
     * that cannot be seen or heard holds the group to its buffering.
     */
    private fun suspendSyncPlayInBackground(reason: String) {
        Log.i(TAG, "SyncPlay leaving: $reason")
        mainHandler.removeCallbacks(recoverResumeRunnable)
        // Leave first: canceling resolves a pending command as not applied,
        // which JS reads as a playback failure while it is still a member.
        // "suspend", not "leave": the user did not ask to go, so JS rejoins
        // the group when the app is back in front.
        viewModel.syncPlayAction("suspend")
        viewModel.cancelSyncPlayCommands()
        viewModel.pauseLocal()
    }

    private fun onPiPModeChanged(isInPiP: Boolean) {
        viewModel.isPipActive = isInPiP
        // Closing the PiP window stops the activity while it still reports
        // PiP, so the stop above lets it pass. This is where it shows.
        if (shouldLeaveSyncPlayOnPictureInPictureEnd(
                inPictureInPicture = isInPiP,
                activityStopped = hostActivityStopped,
                syncPlayActive = viewModel.syncPlayActive,
                dismissing = isDismissing
            )) suspendSyncPlayInBackground("picture in picture closed")
        else if (!viewModel.syncPlayActive && shouldPauseOnPictureInPictureEnd(
                inPictureInPicture = isInPiP,
                activityStopped = hostActivityStopped,
                dismissing = isDismissing
            )) {
            Log.i(TAG, "Picture in picture closed: pausing")
            viewModel.pause()
        }
        if (isInPiP) {
            viewModel.applySubtitleGeometry()
            viewModel.controlsVisible = false
            mainHandler.postDelayed({ syncSurfaceSize() }, 100)
            mainHandler.postDelayed({ syncSurfaceSize() }, 500)
        } else {
            mainHandler.postDelayed({ syncSurfaceSize() }, 100)
        }
        emit("onPictureInPictureChange", mapOf("isActive" to isInPiP))
    }

    fun isPiPSupported(): Boolean {
        val act = hostActivity ?: return false
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            act.packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)
        } else false
    }

    fun enterPiP() {
        val activity = hostActivity ?: return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && viewModel.capabilities.pictureInPicture) {
            try {
                val params = PictureInPictureParams.Builder()
                    .withVideoGeometry()
                    .setActions(PiPActions.buildActions(activity, viewModel.isPlaying, canSeek = !viewModel.isLive))
                    .build()
                activity.enterPictureInPictureMode(params)
            } catch (e: Exception) {
                Log.e(TAG, "Failed to enter PiP: ${e.message}")
            }
        }
    }

    private fun updatePiPParams(isPlaying: Boolean) {
        if (isDismissing) return
        val activity = hostActivity ?: return
        pipActionsPlaying = isPlaying
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && viewModel.capabilities.pictureInPicture) {
            try {
                val builder = PictureInPictureParams.Builder()
                    .withVideoGeometry()
                    .setActions(PiPActions.buildActions(activity, isPlaying, canSeek = !viewModel.isLive))
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    builder.setAutoEnterEnabled(viewModel.uiOptions.allowPip)
                }
                activity.setPictureInPictureParams(builder.build())
            } catch (e: Exception) {
                // Ignored
            }
        }
    }

    /**
     * The window's shape from the video, and the picture it grows from: the system animates out
     * of the hint, and the whole screen would start it from the black bars.
     */
    @RequiresApi(Build.VERSION_CODES.O)
    private fun PictureInPictureParams.Builder.withVideoGeometry(): PictureInPictureParams.Builder {
        val view = overlayContainer
        val geometry = pictureInPictureGeometry(
            viewModel.videoWidth, viewModel.videoHeight, view?.width ?: 0, view?.height ?: 0,
            zoomedToFill = viewModel.isZoomedToFill
        )
        setAspectRatio(geometry.aspectRatio)
        // In the window the view has the window's size, and a hint taken there names the window
        // itself. Leave it unset: the layout on the way out sets the full screen one again.
        val inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            hostActivity?.isInPictureInPictureMode == true
        if (inPip) return this
        geometry.sourceRectHint?.let { hint ->
            // The hint is in window coordinates.
            val origin = IntArray(2).also { view?.getLocationInWindow(it) }
            hint.offset(origin[0], origin[1])
            setSourceRectHint(hint)
        }
        return this
    }

    private fun registerPiPReceiver(context: Context) {
        if (pipReceiverRegistered) return
        try {
            val filter = IntentFilter().apply {
                addAction(PiPActions.ACTION_PIP_PLAY_PAUSE)
                addAction(PiPActions.ACTION_PIP_SKIP_FORWARD)
                addAction(PiPActions.ACTION_PIP_SKIP_BACKWARD)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.registerReceiver(pipBroadcastReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                context.registerReceiver(pipBroadcastReceiver, filter)
            }
            pipReceiverRegistered = true
        } catch (e: Exception) {
            // Ignored
        }
    }

    private fun unregisterPiPReceiver(context: Context) {
        if (!pipReceiverRegistered) return
        try {
            context.unregisterReceiver(pipBroadcastReceiver)
            pipReceiverRegistered = false
        } catch (e: Exception) {
            // Ignored
        }
    }

    // MARK: - In-Place Stream Swap (load)
    /** [onApplied] runs on main once the config is applied: what JS sends for the new item must come after it. */
    fun load(config: PlayerPresentConfigRecord, onApplied: () -> Unit = {}) {
        // Setup and renderer startup use the same queue to assign the host and consume pendingConfig.
        runOnMain {
            // A closed player has nothing to apply it to, but JS still waits for its answer.
            if (!isDismissing && !rendererStarted) {
                // Nothing has played yet, so nothing to reset: an engine that failed to start keeps its error up.
                pendingConfig = config
                // As below: a stream that opens paused never plays to let the screen sleep.
                playbackStarted = !config.stream.autoplay
                viewModel.apply(config)
                followCastIfAllowed(hostActivity)
            } else if (!isDismissing) {
                // apply() fires onPlaybackStateSync; with playbackStarted still
                // true from the previous stream and isPlaying false, that sync
                // would clear FLAG_KEEP_SCREEN_ON while the replacement stream
                // is still buffering. Reset the per-stream flag first so the
                // swap is treated like an initial load. A stream that opens
                // paused never sets it: left false, the screen would stay on
                // for the whole pause once the loading is over.
                playbackStarted = !config.stream.autoplay
                // The PiP window's buttons follow the stream as well as the
                // play state: a channel loaded over a film has no skip.
                pipActionsPlaying = null
                viewModel.prepareForReload()
                viewModel.apply(config)
                followCastIfAllowed(hostActivity)
                startStream(config)
            }
            onApplied()
        }
    }

    private fun startStream(config: PlayerPresentConfigRecord) {
        val loadConfig = config.stream.toVideoLoadConfig() ?: return
        // Before the surface guard: a stream that arrives with no surface still supersedes the wait a previous one left
        // behind, or that one would load over it as soon as the display settles.
        val generation = ++loadGeneration
        if (!rendererStarted || !surfaceReady) {
            // This one queues in pendingConfig; the wait it superseded holds no intent of its own any more.
            awaitingDisplayConfig = null
            pendingConfig = config
            return
        }

        // Before the engine loads, so the mode settles while the stream
        // buffers instead of after the first juddered frames.
        val contentFrameRate = loadConfig.contentFrameRate
        val requestedModeId = if (contentFrameRate == null) {
            // Setting off, or the PlaybackInfo response carried no
            // RealFrameRate for the video stream — one line, because this is
            // the silent exit the refresh-rate feature loses to. The window
            // may hold a preference an earlier stream in this session set;
            // hand the display back to the system.
            Log.i(TAG, "Refresh-rate match: config carries no content frame rate")
            restoreDisplayMode()
            null
        } else {
            matchContentFrameRate(contentFrameRate)
        }

        // The window applies a mode it was asked for a few frames later, and the load is what builds the video decoder
        // and the HDMI audio output: hand the stream over once the display reports the mode it plays on. Until then it
        // is not the engine's, so a play or pause given meanwhile is recorded on it (onLocalTransport).
        awaitingDisplayConfig = config
        awaitDisplayMode(requestedModeId, generation, pauseOutgoing = lastLoadedUrl != null) {
            loadStream(config, loadConfig)
        }
    }

    /** What [startStream] does once the display is on the mode the stream plays on. */
    private fun loadStream(config: PlayerPresentConfigRecord, loadConfig: VideoLoadConfig) {
        awaitingDisplayConfig = null
        // A play or pause given while the display settled wins over the one the config carried: those requests reached
        // the outgoing stream, and a stream that opens paused never plays to let the screen sleep.
        val stream = loadConfig.copy(autoplay = config.stream.autoplay)
        // A new stream draws on the surface it opens on: the recovery due after a return would load it again at once,
        // and mpv could fail to open it. Not the same stream: ExoPlayer skips that load, and still needs the recovery.
        if (stream.url != lastLoadedUrl) mainHandler.removeCallbacks(recoverResumeRunnable)
        lastLoadedUrl = stream.url
        engine?.load(stream)

        // mpv's pause property is global and survives loadfile, and keep-open=
        // always leaves it paused at EOF — so a swap into the next episode
        // inherits pause=yes and sits on the first frame. A fresh handle starts
        // unpaused, which is why only the swap looked broken. Mirror of
        // PlayerEngine.swift / MpvPlayerView.loadVideo: honor stream.autoplay.
        if (stream.autoplay) {
            engine?.play()
        } else {
            engine?.pause()
        }

        viewModel.setSpeed(config.ui.initialPlaybackSpeed)
        rendering?.setSubtitleDelay(viewModel.subtitleDelay)
        engine?.setAudioDelay(viewModel.audioDelay)
        engine?.setVolumeBoost(viewModel.volumeBoostPercent)
        engine?.setDialogueBoost(viewModel.dialogueBoostEnabled)
        engine?.setMonoDownmix(viewModel.monoAudioEnabled)

        config.subtitleStyle?.let { applySubtitleStyle(it) }
        viewModel.applyZoomState()
        mediaSessionController?.updateMetadata()

        // The first stream only: the same item loaded again keeps the countdown the user cancelled.
        if (!firstStreamLoaded) {
            firstStreamLoaded = true
            viewModel.rearmNextEpisode()
        }

        // The engine has taken the stream — JS clears session.awaitingLoad on
        // this, and every awaitingLoad-gated listener (progress reporting,
        // next/previous episode, episode selection, quality, track changes)
        // stays dead until it fires. Mirror of PlayerEngine.swift's
        // `delegate?.engine(self, didLoad:)` at the end of load().
        // Mute rides along: it is a device/session state, not a stream one, so
        // JS has no other way to learn it for a player opened while already
        // muted — no transition happens, so no onMuteStateChanged fires. The
        // play state rides along for the same reason: a stream swapped in while
        // the player plays never pauses or resumes.
        emit(
            "onLoad",
            mapOf("url" to stream.url, "muted" to viewModel.isMuted, "isPlaying" to stream.autoplay),
        )
    }

    /**
     * Runs [onSettled] once the display reports [modeId], or at the timeout when it never does; nothing to wait for
     * runs it at once.
     */
    private fun awaitDisplayMode(
        modeId: Int?,
        generation: Long,
        pauseOutgoing: Boolean,
        onSettled: () -> Unit,
    ) {
        if (modeId == null) {
            onSettled()
            return
        }
        // The outgoing stream is released only when the load runs: a playing one can reach its end first, and its
        // playbackEnded would close the player over the replacement still waiting here.
        if (pauseOutgoing) engine?.pause()
        val settle = DisplayModeSettle(modeId, DISPLAY_SETTLE_TIMEOUT_MS)
        val started = SystemClock.elapsedRealtime()
        val poll = object : Runnable {
            override fun run() {
                // A newer stream, or a dismissal, owns the player now.
                if (generation != loadGeneration) return
                val elapsed = SystemClock.elapsedRealtime() - started
                val display = hostActivity?.windowManager?.defaultDisplay
                when (settle.state(display?.mode?.modeId, elapsed)) {
                    DisplayModeSettle.State.SETTLED -> {
                        Log.i(TAG, "Refresh-rate match: mode $modeId applied after $elapsed ms")
                        onSettled()
                    }
                    DisplayModeSettle.State.GAVE_UP -> {
                        Log.w(
                            TAG,
                            "Refresh-rate match: display still on mode " + display?.mode?.modeId +
                                " after $elapsed ms, loading anyway",
                        )
                        onSettled()
                    }
                    DisplayModeSettle.State.WAITING -> mainHandler.postDelayed(this, DISPLAY_SETTLE_POLL_MS)
                }
            }
        }
        poll.run()
    }

    /**
     * Switch the window to the display mode matching the content's frame
     * rate. MKV direct play never gives the platform a frame rate, so the
     * codec starts on its default and the vendor's HDMI frame-rate adaptation
     * fires before the real rate is known — without this, 25fps content stays
     * on a 60Hz panel and judders in an uneven 2:2:3 cadence.
     * preferredDisplayModeId is the API Android's docs prescribe for TV
     * boxes: Surface.setFrameRate() only drives seamless switches, and TV
     * panels switch non-seamlessly. No qualifying mode restores the session's
     * original preference; the best match already active is a no-op.
     *
     * Returns the mode the window was switched to, or null when it was left alone: [startStream] waits for that mode
     * to be applied before it hands the stream over.
     */
    private fun matchContentFrameRate(contentFrameRate: Double): Int? {
        val activity = hostActivity ?: run {
            Log.i(TAG, "Refresh-rate match: no host activity, display left as it is")
            return null
        }
        // The setting's contract is Android TV only — enforce it where it
        // acts, not just in the settings UI.
        if (!DeviceKind.isTelevision(activity)) {
            Log.i(TAG, "Refresh-rate match: not a TV, display left as it is")
            return null
        }
        try {
            // The display the window is on: preferredDisplayModeId must be
            // one of that display's supported modes.
            val display = activity.windowManager.defaultDisplay ?: run {
                Log.i(TAG, "Refresh-rate match: the window has no display yet")
                return null
            }
            val current = display.mode
            val candidate = RefreshRateMatcher.pickMode(display, contentFrameRate)
            if (candidate == null) {
                // The mode list is what jellyfin-androidtv reads too, so if
                // it has no qualifying mode for a rate that app switches to,
                // this line is the evidence of the difference. The window may
                // hold a preference a previous stream set — restore it rather
                // than pin this stream to the wrong rate.
                Log.i(
                    TAG,
                    "Refresh-rate match: no mode for " + contentFrameRate + " fps" +
                        "; current " + current.modeId + "@" + current.refreshRate + "Hz" +
                        "; supported " + display.supportedModes.joinToString(
                            prefix = "[", postfix = "]",
                        ) { m ->
                            m.modeId.toString() + "@" + m.refreshRate + "Hz " +
                                m.physicalWidth + "x" + m.physicalHeight
                        },
                )
                restoreDisplayMode()
                return null
            }
            if (candidate.modeId == current.modeId) {
                Log.i(
                    TAG,
                    "Refresh-rate match: active mode " + current.modeId + "@" +
                        current.refreshRate + "Hz already suits " + contentFrameRate + " fps",
                )
                return null
            }
            val attributes = activity.window.attributes
            if (originalPreferredDisplayModeId == null) {
                originalPreferredDisplayModeId = attributes.preferredDisplayModeId
            }
            attributes.preferredDisplayModeId = candidate.modeId
            activity.window.attributes = attributes
            Log.i(
                TAG,
                "Matched display mode " + candidate.modeId + " (" + candidate.refreshRate +
                    " Hz) to " + contentFrameRate + " fps"
            )
            return candidate.modeId
        } catch (e: Exception) {
            // A refused mode switch must never take playback down with it.
            Log.w(TAG, "Display mode match failed", e)
        }
        return null
    }

    private fun restoreDisplayMode() {
        val original = originalPreferredDisplayModeId ?: return
        originalPreferredDisplayModeId = null
        val activity = hostActivity ?: return
        try {
            val attributes = activity.window.attributes
            attributes.preferredDisplayModeId = original
            activity.window.attributes = attributes
        } catch (e: Exception) {
            // The window is going away anyway; logged so the restore is never a silent no-op.
            Log.w(TAG, "Refresh-rate match: restoring the display mode failed", e)
        }
    }

    fun setSubtitleAssOverride(mode: String) {
        rendering?.setSubtitleAssOverride(mode)
    }

    private fun applySubtitleStyle(style: SubtitleStyleRecord) {
        val appearance = mutableMapOf<String, Any>()
        style.color?.let { appearance["color"] = it }
        style.font?.let { appearance["font"] = it }
        style.background?.let { appearance["background"] = it }
        style.backgroundPadding?.let { appearance["backgroundPadding"] = it }
        rendering?.setSubtitleStyle(appearance)

        viewModel.applySubtitleGeometry()
        style.alignX?.let { rendering?.setSubtitleAlignX(it) }
        style.alignY?.let { rendering?.setSubtitleAlignY(it) }
        style.assOverride?.let { rendering?.setSubtitleAssOverride(it) }
    }

    private fun syncSurfaceSize() {
        if (!surfaceReady) return
        // Viewport dims (the container), matching the layout listener above.
        val w = overlayContainer?.width ?: 0
        val h = overlayContainer?.height ?: 0
        if (w > 0 && h > 0) {
            updateSurfaceGeometry(w, h)
        }
    }

    private fun updateSurfaceGeometry(width: Int, height: Int) {
        rendering?.updateSurfaceSize(width, height)
        viewModel.updateSubtitleGeometry(width, height)
    }

    // MARK: - SurfaceHolder.Callback
    override fun surfaceCreated(holder: SurfaceHolder) {
        surfaceReady = true
        surfaceView?.let { rendering?.attachSurfaceView(it) }
        syncSurfaceSize()

        if (rendererStarted) {
            pendingConfig?.let { config ->
                pendingConfig = null
                startStream(config)
            }
        }
    }

    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
        // Sync from the CONTAINER, not the holder dims: under the Exo engine's
        // zoom the surface buffer is intentionally larger/smaller than the
        // viewport, and feeding those dims back would fight the zoom math.
        // For mpv the container and surface are always the same size.
        syncSurfaceSize()
    }

    override fun surfaceDestroyed(holder: SurfaceHolder) {
        surfaceReady = false
        rendering?.detachSurface()
    }

    // A config that allows Cast needs the button's sheet, once: a player presented with a downloaded file, then given
    // a stream in place, had none. The Cast button's glyph follows the receiver, and its sheet hands the video off:
    // the sheet closes, then the view model pauses here and asks JS to send the item. Remote closes this player for
    // the remote player.
    private fun followCastIfAllowed(activity: Activity?) {
        if (activity == null || !viewModel.capabilities.cast || viewModel.onOutputSheetRequested != null) return
        viewModel.followCast()
        viewModel.onOutputSheetRequested = { anchor ->
            OutputPickerPresenter.strings = OutputPickerStrings(viewModel.uiOptions.outputPickerStrings)
            OutputPickerPresenter.present(
                activity,
                anchor,
                playingHere = viewModel.metadata?.title,
                onHandOff = { viewModel.requestCastHandOff() },
            ) { openRemotePlayer() }
        }
    }

    // Asked once this player is gone, as the user's close leaves it: the module refuses the remote player over it.
    internal fun openRemotePlayer() = dismiss("closeButton") { RemotePlayerRequests.request() }

    private val accessibility = AccessibilityIsolation()

    // MARK: - Teardown

    private fun teardownPiP(activity: Activity) {
        unregisterPiPReceiver(activity)
        val listener = pipModeListener
        listener?.let {
            (activity as OnPictureInPictureModeChangedProvider).removeOnPictureInPictureModeChangedListener(it)
        }
        pipModeListener = null
        if (activity.isDestroyed || activity.isFinishing) return

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                activity.setPictureInPictureParams(
                    PictureInPictureParams.Builder().setAutoEnterEnabled(false).build()
                )
            } catch (e: Exception) {
                // The system can reject updates while the activity leaves the screen.
                Log.w(TAG, "Failed to disable PiP auto-enter: ${e.message}")
            }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && activity.isInPictureInPictureMode) {
            activity.moveTaskToBack(false)
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && listener != null &&
            viewModel.uiOptions.allowPip && activity is ComponentActivity
        ) {
            PendingPictureInPictureExit.watch(activity)
        }
    }

    override fun dismiss(reason: String, completion: (() -> Unit)?) {
        val cancellation = if (reason == "programmatic") PresentationCancellation.STOPPED else PresentationCancellation.CANCELLED
        dismiss(reason, cancellation, completion)
    }

    private fun dismiss(reason: String, cancellation: PresentationCancellation, completion: (() -> Unit)? = null) {
        if (!presentationCancellation.compareAndSet(null, cancellation)) {
            completion?.invoke()
            return
        }

        runOnMain {
            // A load still waiting for the display must not open a stream into a player that is closing.
            loadGeneration++
            awaitingDisplayConfig = null
            val activity = hostActivity
            viewModel.willTeardown()
            // The sheet the player opened goes with it: left over the app, its hand-off would reach a closed player.
            if (activity != null) OutputPickerPresenter.dismissPlayerSheet()

            activity?.let { teardownPiP(it) }

            if (wasPresented) {
                // The authoritative position, not the UI clock: displayPosition is
                // interpolated between ticks and, during a touch scrub, moved to
                // the thumb before any seek is issued (updateScrub), so a dismiss
                // landing mid-drag would report a position playback never reached.
                val position = viewModel.authoritativePosition
                val dur = viewModel.duration
                emit("onDismiss", mapOf(
                    "positionSec" to position,
                    "durationSec" to dur,
                    "reason" to reason
                ))
            }

            // Remove overlay container on main thread
            backCallback?.remove()
            backCallback = null
            overlayContainer?.let { container ->
                (container.parent as? ViewGroup)?.removeView(container)
            }
            overlayContainer = null
            surfaceView = null
            composeView = null
            accessibility.restore()

            // Restore window state
            if (activity != null) {
                try {
                    val window = activity.window
                    val insetsController = WindowCompat.getInsetsController(window, window.decorView)
                    insetsController.show(WindowInsetsCompat.Type.systemBars())
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } catch (e: Exception) {
                    // Ignored
                }
                restoreDisplayMode()
            }

            viewModel.brightnessController?.restore()
            viewModel.volumeController?.unregister()
            mediaSessionController?.release()

            pendingConfig = null
            rendererStarted = false
            unregisterLifecycleCallbacks()
            engine?.stop()
            engine = null
            hostActivity = null

            onTornDown()
            completion?.invoke()
        }
    }

    override fun teardownImmediately(): Boolean {
        if (!presentationCancellation.compareAndSet(null, PresentationCancellation.CANCELLED)) return false
        runOnMain {
            val activity = hostActivity
            viewModel.willTeardown()
            // As in dismiss(): the sheet the player opened goes with it.
            if (activity != null) OutputPickerPresenter.dismissPlayerSheet()
            backCallback?.remove()
            backCallback = null
            overlayContainer?.let { container ->
                (container.parent as? ViewGroup)?.removeView(container)
            }
            overlayContainer = null
            surfaceView = null
            composeView = null
            accessibility.restore()
            activity?.let { teardownPiP(it) }
            restoreDisplayMode()
            viewModel.brightnessController?.restore()
            viewModel.volumeController?.unregister()
            mediaSessionController?.release()
            pendingConfig = null
            rendererStarted = false
            unregisterLifecycleCallbacks()
            engine?.stop()
            engine = null
            hostActivity = null
            onTornDown()
        }
        return true
    }
}
