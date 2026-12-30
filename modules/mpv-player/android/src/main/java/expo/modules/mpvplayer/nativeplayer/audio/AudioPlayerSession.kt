package expo.modules.mpvplayer.nativeplayer.audio

import android.app.Activity
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.ComposeView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.setViewTreeLifecycleOwner
import androidx.lifecycle.setViewTreeViewModelStoreOwner
import androidx.savedstate.SavedStateRegistryOwner
import androidx.savedstate.setViewTreeSavedStateRegistryOwner
import expo.modules.mpvplayer.cast.engine.mainLooperSchedule
import expo.modules.mpvplayer.cast.output.OutputPickerPresenter
import expo.modules.mpvplayer.cast.output.OutputPickerStrings
import expo.modules.mpvplayer.cast.target.RemoteTargetHub
import expo.modules.mpvplayer.nativeplayer.AccessibilityIsolation
import expo.modules.mpvplayer.nativeplayer.AudioPlayerConfigRecord
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.PresentedPlayer
import expo.modules.mpvplayer.nativeplayer.remote.BackKeyFrame
import expo.modules.mpvplayer.nativeplayer.remote.RemoteScreenState
import expo.modules.mpvplayer.nativeplayer.remote.markAudio
import expo.modules.mpvplayer.nativeplayer.ui.PlayerTheme
import expo.modules.mpvplayer.nativeplayer.ui.remote.RemotePlayerScreen
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The remote's screen over the app's audio session, music or a book, on this device or on a TV. It plays nothing and
 * follows nothing: JS publishes what the session does (present, update, updatePosition), each press goes back to JS as
 * one `onAudioPlayerAction`, and it closes when JS or the user says so, which stops nothing. Every event it emits is
 * marked audio. Twin: AudioPlayerSession.swift.
 */
class AudioPlayerSession(
    private val emit: (String, Map<String, Any?>) -> Unit,
    private val onTornDown: () -> Unit,
    /** What the screen draws; the session's tests draw nothing. */
    private val screenContent: @Composable (PlayerViewModel, RemoteScreenState) -> Unit = { model, screen ->
        RemotePlayerScreen(model, screen)
    },
    /** The Cast session the output button reports to TalkBack; the tests give their own. */
    private val hub: RemoteTargetHub = RemoteTargetHub.shared,
) : PresentedPlayer {
    override val viewModel = PlayerViewModel()
    override val acceptsJsTransport = false

    private val engine = RelayEngine({ SystemClock.elapsedRealtime().toDouble() }, { send(it.body()) })
    private var host: Activity? = null
    private var screen: ViewGroup? = null
    private var backCallback: OnBackPressedCallback? = null
    private var lifecycleObserver: LifecycleEventObserver? = null
    private val accessibility = AccessibilityIsolation()
    /** Claimed once, by compareAndSet: JS's dismiss runs on Expo's default queue, Back and the lifecycle on main. */
    private val closed = AtomicBoolean(false)
    private var openedSheet = false

    /** What the view model was last given: a config goes out each second while the timer runs. */
    private var chrome: AudioChrome? = null

    /** The track this device plays now, as the output sheet's row for it says; null when it plays nothing here. */
    private var playingHere: String? = null

    private var input: AudioScreenInput? = null
    private val loading = LoadingDelay(mainLooperSchedule()) { screenState?.let(::showContent) }

    /** What the screen draws besides the view model; null until presented. */
    var screenState: RemoteScreenState? = null
        private set

    init {
        viewModel.emit = { name, body -> emit(name, markAudio(body)) }
        viewModel.onDismissRequested = { reason -> dismiss(reason) }
    }

    private fun send(body: Map<String, Any?>) {
        if (!closed.get()) emit("onAudioPlayerAction", markAudio(body))
    }

    fun present(activity: Activity, config: AudioPlayerConfigRecord) {
        // Opened from the app's output sheet: the sheet goes first, as for the other players.
        OutputPickerPresenter.dismissForPlayer()
        host = activity
        viewModel.engine = engine
        // Before the first publish, which says the state it starts from.
        engine.delegate = viewModel
        viewModel.applyCapabilities(pictureInPictureSupported = false, allowCast = false)
        viewModel.followCast(hub)
        // The sheet of the app's own output button: a receiver chosen there takes the queue, which JS moves. It offers
        // no Continue here, the session goes on by itself. Its Remote is JS's to open: the TV may play a film meanwhile.
        viewModel.onOutputSheetRequested = { anchor ->
            openedSheet = true
            OutputPickerPresenter.strings = OutputPickerStrings(viewModel.uiOptions.outputPickerStrings)
            OutputPickerPresenter.present(activity, anchor, playingHere = playingHere, onRemote = OutputPickerPresenter.openRemote)
        }
        // With what the bar shows, which moves on by itself: a bookmark goes where it was read.
        val state = RemoteScreenState(
            config.outputName, config.imageHeaders, config.tint, viewModel,
            sendAudio = { send(it + ("barSec" to viewModel.displayPosition)) },
        )
        screenState = state
        // Before the screen composes, which happens as it is attached: it starts on the session, not on nothing.
        apply(state, config)
        attach(activity, state)
    }

    // As RemotePlayerSession mounts it: over the app, its own back key first, gone with its activity.
    private fun attach(activity: Activity, state: RemoteScreenState) {
        val content = ComposeView(activity).apply {
            (activity as? LifecycleOwner)?.let { setViewTreeLifecycleOwner(it) }
            (activity as? ViewModelStoreOwner)?.let { setViewTreeViewModelStoreOwner(it) }
            (activity as? SavedStateRegistryOwner)?.let { setViewTreeSavedStateRegistryOwner(it) }
            setContent { PlayerTheme { screenContent(viewModel, state) } }
        }
        val fill = ViewGroup.LayoutParams.MATCH_PARENT
        val view = BackKeyFrame(activity) { dismiss("closeButton") }.apply {
            layoutParams = ViewGroup.LayoutParams(fill, fill)
            addView(content, FrameLayout.LayoutParams(fill, fill))
        }
        accessibility.hideAppOf(activity)
        activity.addContentView(view, view.layoutParams)
        view.requestFocus()
        screen = view
        (activity as? ComponentActivity)?.let { owner ->
            backCallback = object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() = dismiss("closeButton")
            }.also { owner.onBackPressedDispatcher.addCallback(it) }
        }
        (activity as? LifecycleOwner)?.lifecycle?.let { lifecycle ->
            lifecycleObserver = LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_DESTROY) dismiss("programmatic")
            }.also { lifecycle.addObserver(it) }
        }
    }

    /** What the session became, in place; false when no screen is open. On the main thread, as the module calls it. */
    fun update(config: AudioPlayerConfigRecord): Boolean {
        val state = screenState ?: return false
        if (closed.get()) return false
        apply(state, config)
        return true
    }

    fun updatePosition(positionSec: Double, durationSec: Double) = engine.publishPosition(positionSec, durationSec)

    private fun apply(state: RemoteScreenState, config: AudioPlayerConfigRecord) {
        val itemId = config.metadata?.itemId
        val next = AudioChrome.of(config)
        if (next != chrome) {
            chrome = next
            viewModel.apply(config.toPresentConfig().also {
                // apply() starts the view model at the config's position. The same track keeps its own, so that a bar
                // just dragged stays where it was let go.
                it.stream.startPositionSec = if (itemId == engine.currentItemId) engine.currentPosition else config.positionSec
            })
        }
        // The bar moves on by itself between two positions, at this speed.
        viewModel.speed = config.rate
        // Compose publishes again only what differs from what it holds.
        state.replace(config.outputName, config.imageHeaders, config.tint, reduced = false)
        input = config.toScreenInput()
        loading.update(config.loading)
        showContent(state)
        state.audioTimerLabel = config.sleepTimerLabel
        state.audioTimerSpoken = config.sleepTimerSpoken
        state.publishList(config.list?.toList())
        // The view model empties them itself as the panel opens and closes.
        viewModel.technicalLines = config.technicalLines.orEmpty().map { it.label to it.value }
        playingHere = config.metadata?.title?.takeIf { config.playing && config.outputName == null }
        engine.publish(config.playing, config.loading, config.positionSec, config.durationSec, config.rate, itemId)
    }

    /** Again when a load has lasted, with nothing new from JS. */
    private fun showContent(state: RemoteScreenState) {
        input?.let { state.audio = AudioScreenContent.of(it, showsLoading = loading.shows) }
    }

    override fun dismiss(reason: String, completion: (() -> Unit)?) {
        if (!closed.compareAndSet(false, true)) {
            completion?.invoke()
            return
        }
        onMain {
            viewModel.willTeardown()
            emit("onDismiss", markAudio(mapOf(
                "positionSec" to viewModel.authoritativePosition,
                "durationSec" to viewModel.duration,
                "reason" to reason,
            )))
            detach()
            completion?.invoke()
        }
    }

    override fun teardownImmediately(): Boolean {
        if (!closed.compareAndSet(false, true)) return false
        onMain {
            viewModel.willTeardown()
            detach()
        }
        return true
    }

    private fun detach() {
        loading.close()
        backCallback?.remove()
        backCallback = null
        lifecycleObserver?.let { observer -> (host as? LifecycleOwner)?.lifecycle?.removeObserver(observer) }
        lifecycleObserver = null
        screen?.let { (it.parent as? ViewGroup)?.removeView(it) }
        screen = null
        // The sheet the output button opened is a view of its own on the activity: it goes with the screen.
        if (openedSheet) OutputPickerPresenter.dismissForPlayer()
        accessibility.restore()
        engine.stop()
        viewModel.engine = null
        host = null
        onTornDown()
    }

    private fun onMain(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) block() else Handler(Looper.getMainLooper()).post(block)
    }
}

/** The part of a config the shared view model takes. Records do not compare. */
private data class AudioChrome(
    val itemId: String?,
    val title: String?,
    val subtitle: String?,
    val artworkUri: String?,
    val artworkAspectRatio: Double?,
    val artworkHeaders: Map<String, Any?>?,
    val seekForwardSec: Double,
    val seekBackwardSec: Double,
    val hapticsEnabled: Boolean,
    val strings: Map<String, String>,
    val outputPickerStrings: Map<String, String>,
) {
    companion object {
        fun of(config: AudioPlayerConfigRecord) = AudioChrome(
            itemId = config.metadata?.itemId,
            title = config.metadata?.title,
            subtitle = config.metadata?.subtitle,
            artworkUri = config.metadata?.artworkUri,
            artworkAspectRatio = config.metadata?.artworkAspectRatio,
            artworkHeaders = config.metadata?.artworkHeaders,
            seekForwardSec = config.ui.seekForwardSec,
            seekBackwardSec = config.ui.seekBackwardSec,
            hapticsEnabled = config.ui.hapticsEnabled,
            strings = config.ui.strings,
            outputPickerStrings = config.ui.outputPickerStrings,
        )
    }
}
