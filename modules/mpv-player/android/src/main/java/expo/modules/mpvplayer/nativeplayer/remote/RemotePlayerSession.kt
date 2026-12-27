package expo.modules.mpvplayer.nativeplayer.remote

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.ComposeView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.setViewTreeLifecycleOwner
import androidx.lifecycle.setViewTreeViewModelStoreOwner
import androidx.savedstate.SavedStateRegistryOwner
import androidx.savedstate.setViewTreeSavedStateRegistryOwner
import expo.modules.mpvplayer.cast.output.OutputPickerPresenter
import expo.modules.mpvplayer.cast.output.OutputPickerStrings
import expo.modules.mpvplayer.cast.playback.RemotePlayback
import expo.modules.mpvplayer.cast.playback.RemotePlaybackSnapshot
import expo.modules.mpvplayer.cast.target.playOnVolumeKey
import expo.modules.mpvplayer.cast.target.RemoteTargetHub
import expo.modules.mpvplayer.cast.target.RemoteTargetListener
import expo.modules.mpvplayer.cast.target.RemoteTargetSnapshot
import expo.modules.mpvplayer.cast.target.TargetDevice
import expo.modules.mpvplayer.nativeplayer.AccessibilityIsolation
import expo.modules.mpvplayer.nativeplayer.NoRemoteEngineException
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.PresentedPlayer
import expo.modules.mpvplayer.nativeplayer.RemotePlayerConfigRecord
import expo.modules.mpvplayer.nativeplayer.RemotePlayerFailureRecord
import expo.modules.mpvplayer.nativeplayer.RemoteTintRecord
import expo.modules.mpvplayer.nativeplayer.audio.AudioScreenContent
import expo.modules.mpvplayer.nativeplayer.audio.PlayerList
import expo.modules.mpvplayer.nativeplayer.audio.PlayerListAction
import expo.modules.mpvplayer.nativeplayer.audio.PlayerListPanelModel
import expo.modules.mpvplayer.nativeplayer.ui.PlayerTheme
import expo.modules.mpvplayer.nativeplayer.ui.remote.RemotePlayerScreen
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The native chrome over a remote engine, with no surface: a remote control for what the TV plays. It leaves
 * the window alone (system bars shown, the phone sleeps and turns as usual), and holds no media session, no
 * volume or brightness control and no picture in picture. It borrows the engine of the holder, which stays its
 * delegate and relays its calls; closing it hands the engine back and sends nothing to the TV. The state the
 * holder publishes decides what the screen shows and when it closes (RemoteScreenModel). Every event it emits
 * is marked remote.
 */
class RemotePlayerSession(
    private val playback: RemotePlayback = RemotePlayback.shared,
    private val emit: (String, Map<String, Any?>) -> Unit,
    private val onTornDown: () -> Unit,
    /** What the screen draws; the session's tests draw nothing, Robolectric cannot idle an endless spinner. */
    private val screenContent: @Composable (PlayerViewModel, RemoteScreenState) -> Unit = { model, screen ->
        RemotePlayerScreen(model, screen)
    },
    /** The Cast session the TV button reports to TalkBack; the tests give their own. */
    private val hub: RemoteTargetHub = RemoteTargetHub.shared,
) : PresentedPlayer {
    override val viewModel = PlayerViewModel()
    override val acceptsJsTransport = false

    private var host: Activity? = null
    private var screen: ViewGroup? = null
    private var backCallback: OnBackPressedCallback? = null
    private var lifecycleObserver: LifecycleEventObserver? = null
    private val accessibility = AccessibilityIsolation()
    /** Claimed once, by compareAndSet: JS's dismiss runs on Expo's default queue, Back and the lifecycle on main. */
    private val closed = AtomicBoolean(false)
    private var unfollowPlayback: (() -> Unit)? = null
    private var unfollowVolume: (() -> Unit)? = null
    private var volumeIndicator: VolumeIndicatorModel? = null
    private var openedSheet = false

    /** What the screen draws besides the view model; null until presented. */
    var screenState: RemoteScreenState? = null
        private set

    private val failureMarks = RemoteFailureMarks()

    init {
        viewModel.emit = { name, body ->
            // JS's failure for this error carries the mark back: a late one stays away.
            val marked = if (name == "onError") body + ("failureMark" to failureMarks.current) else body
            emit(name, markRemote(marked))
        }
        viewModel.onDismissRequested = { reason -> dismiss(reason) }
    }

    fun present(activity: Activity, config: RemotePlayerConfigRecord) {
        val engine = playback.engine ?: throw NoRemoteEngineException()
        // Opened from the app's Cast sheet: the sheet goes first, as for the local player.
        OutputPickerPresenter.dismissForPlayer()
        host = activity
        viewModel.engine = engine
        viewModel.applyCapabilities(pictureInPictureSupported = false, allowCast = false)
        viewModel.apply(config.toPresentConfig())
        // The TV button says the session's state to TalkBack; willTeardown stops following it.
        viewModel.followCast(hub)
        // It opens the Cast sheet over the screen, for Stop and the volume; Continue here is Play here, and Remote
        // is this screen already.
        viewModel.onOutputSheetRequested = { anchor ->
            openedSheet = true
            OutputPickerPresenter.strings = OutputPickerStrings(config.ui.outputPickerStrings)
            OutputPickerPresenter.present(activity, anchor, playingHere = null, onPlayHere = playsHere()) {}
        }

        val model = RemoteScreenState(config.targetName, config.imageHeaders, config.tint, viewModel, ::playHere, ::continueNextUp, config.reduced)
        model.onVolumeKey = ::volumeKey
        // The screen composes as it is attached: it starts from the TV's state rather than from nothing, which a
        // later frame would have to correct (the controls of a reconnecting TV said enabled until then).
        model.snapshot = playback.snapshot
        screenState = model
        val content = ComposeView(activity).apply {
            (activity as? LifecycleOwner)?.let { setViewTreeLifecycleOwner(it) }
            (activity as? ViewModelStoreOwner)?.let { setViewTreeViewModelStoreOwner(it) }
            (activity as? SavedStateRegistryOwner)?.let { setViewTreeSavedStateRegistryOwner(it) }
            setContent { PlayerTheme { screenContent(viewModel, model) } }
        }
        val view = BackKeyFrame(activity, ::volumeKey) { dismiss("closeButton") }.apply {
            layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            addView(content, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        }
        accessibility.hideAppOf(activity)
        activity.addContentView(view, view.layoutParams)
        view.requestFocus()
        screen = view

        // A back that reaches the dispatcher (JS declined it, or predictive back) closes the screen too.
        (activity as? ComponentActivity)?.let { owner ->
            backCallback = object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() = dismiss("closeButton")
            }.also { owner.onBackPressedDispatcher.addCallback(it) }
        }
        // A view added over the activity stays on it when the system recreates it (font or display size):
        // shown nowhere, the screen closes with its activity.
        (activity as? LifecycleOwner)?.lifecycle?.let { lifecycle ->
            lifecycleObserver = LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_DESTROY) dismiss("programmatic")
            }.also { lifecycle.addObserver(it) }
        }

        // After apply(), which starts the view model at the config's position: the screen opens on the TV's. The
        // holder started the engine with the session and stays its delegate.
        playback.attachScreen(viewModel)
        unfollowPlayback = playback.addListener(::follow)
        follow(playback.snapshot)
        // The first state may have closed the screen, whose detach has run: nothing to follow then.
        if (closed.get()) return
        followVolume(model)
    }

    internal fun volumeKey(event: KeyEvent) = playOnVolumeKey(hub, event)

    // The TV's level for a moment after it changes; the hub publishes on the main thread. The keys reach a TV
    // through the Cast SDK, or a Play On device through [volumeKey], and this shows what they did.
    private fun followVolume(state: RemoteScreenState) {
        val main = Handler(Looper.getMainLooper())
        val indicator = VolumeIndicatorModel(
            schedule = { delayMs, action ->
                val runnable = Runnable(action)
                main.postDelayed(runnable, delayMs)
                ({ main.removeCallbacks(runnable) })
            },
            show = { state.volumeIndicator = it },
        )
        volumeIndicator = indicator
        // The port folds a device mute set by another sender into the stream's (receiverMuted).
        val read = { snapshot: RemoteTargetSnapshot -> indicator.update(snapshot.volume, snapshot.muted) }
        read(hub.snapshot)
        unfollowVolume = hub.addListener(object : RemoteTargetListener {
            override fun targetChanged(snapshot: RemoteTargetSnapshot) = read(snapshot)
            override fun devicesChanged(devices: List<TargetDevice>) = Unit
        })
    }

    // The holder publishes on the main thread. A failure goes once the TV loads or plays again. The film over with
    // nothing after it, a stop from the TV, or the connection over: the screen closes, an end of playback reported
    // first as the local player does.
    private fun follow(snapshot: RemotePlaybackSnapshot) {
        val state = screenState ?: return
        if (closed.get()) return
        val clears = RemoteScreenModel.failureClears(state.snapshot.phase, snapshot.phase)
        state.sawPlayback = RemoteScreenModel.sawPlayback(state.sawPlayback, viewModel.metadata?.itemId, snapshot, state.reduced)
        state.snapshot = snapshot
        // A menu left open while the TV reconnects or changes items takes no choice.
        viewModel.trackChoicesEnabled = state.model.trackMenusEnabled
        if (clears) clearFailure()
        val close = state.model.closes ?: return
        if (close == RemoteClose.PLAYBACK_ENDED) {
            emit("onPlaybackEnded", markRemote(mapOf("positionSec" to viewModel.authoritativePosition)))
        }
        dismiss(close.reason)
    }

    /** The tint JS sends once it knows the artwork's color; the screen fades to it. */
    fun updateTint(tint: RemoteTintRecord?) = onMain { screenState?.updateTint(tint) }

    /**
     * A new config for the open screen, in place: another item sent, the TV's name, the tracks, the tint. The whole
     * config is replaced and the failure goes; the screen stays on where the TV is. False when none is open. On the
     * main thread, as the module calls it.
     */
    fun update(config: RemotePlayerConfigRecord): Boolean {
        val state = screenState ?: return false
        if (closed.get()) return false
        viewModel.apply(config.toPresentConfig())
        if (config.reduced) {
            viewModel.showSubtitleSearch = false
            viewModel.showEpisodeList = false
        }
        state.replace(config.targetName, config.imageHeaders, config.tint, config.reduced)
        if (openedSheet) OutputPickerPresenter.replacePlayHere(playsHere())
        // Another item: an end the TV reports before it holds it is the item before's. The item the TV plays
        // already (JS followed it through its list) ends this screen.
        state.sawPlayback = RemoteScreenModel.sawPlaybackOnUpdate(config.metadata?.itemId, state.snapshot, config.reduced)
        clearFailure()
        // apply() starts the view model at the config's position: the TV's state again, as present() does.
        playback.attachScreen(viewModel)
        return true
    }

    /** What JS says of a send that failed, shown with Play here when it offers it; null takes it away. */
    fun showFailure(failure: RemotePlayerFailureRecord?) = onMain {
        val state = screenState ?: return@onMain
        when {
            failure == null -> clearFailure()
            failureMarks.accepts(failure.mark) -> state.failure = RemoteFailure(failure.message, failure.canPlayHere)
        }
    }

    // The reduced player holds no play to go on with: no Continue here in its sheet, as no Play here.
    private fun playsHere(): (() -> Unit)? = if (screenState?.reduced == true) null else ::playHere

    // Play here: JS plays on the phone from the TV's position, and closes this screen first.
    private fun playHere() {
        if (closed.get()) return
        emit("onPlayHereRequested", markRemote(mapOf("positionSec" to viewModel.authoritativePosition)))
    }

    // Continue on the next episode's card: JS sends what comes after the list the TV got.
    private fun continueNextUp() {
        if (closed.get()) return
        emit("onNextEpisodeRequested", markRemote(mapOf(
            "reason" to "nextUp",
            "positionSec" to viewModel.authoritativePosition,
        )))
    }

    // Both failures go: the one JS said, and the engine's own error. JS's word of an error from before is late now.
    private fun clearFailure() {
        failureMarks.cleared()
        screenState?.failure = null
        viewModel.errorMessage = null
    }

    override fun dismiss(reason: String, completion: (() -> Unit)?) {
        if (!closed.compareAndSet(false, true)) {
            completion?.invoke()
            return
        }
        onMain {
            viewModel.willTeardown()
            emit("onDismiss", markRemote(mapOf(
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

    // Detaches from the engine and hands it back to the holder: never stop(), which the holder decides.
    private fun detach() {
        backCallback?.remove()
        backCallback = null
        lifecycleObserver?.let { observer -> (host as? LifecycleOwner)?.lifecycle?.removeObserver(observer) }
        lifecycleObserver = null
        screen?.let { (it.parent as? ViewGroup)?.removeView(it) }
        screen = null
        // The sheet the TV button opened is a view of its own on the activity: it goes with the screen.
        if (openedSheet) OutputPickerPresenter.dismissForPlayer()
        accessibility.restore()
        unfollowPlayback?.invoke()
        unfollowPlayback = null
        unfollowVolume?.invoke()
        unfollowVolume = null
        volumeIndicator?.close()
        volumeIndicator = null
        screenState?.volumeIndicator = null
        playback.detachScreen(viewModel)
        viewModel.engine = null
        host = null
        onTornDown()
    }

    private fun onMain(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) block() else Handler(Looper.getMainLooper()).post(block)
    }
}

/**
 * The screen's root. The app turns predictive back off, so a back key goes to React Native's onBackPressed, and
 * JS, before any dispatcher callback, and JS pops its own page under the screen when it has one. Holding the
 * focus puts this frame on the key's path first: it takes the key and closes the screen.
 */
internal class BackKeyFrame(
    context: Context,
    /** True for a key the screen takes for itself. */
    private val onKey: (KeyEvent) -> Boolean = { false },
    private val onBack: () -> Unit,
) : FrameLayout(context) {
    init {
        isFocusable = true
        isFocusableInTouchMode = true
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode != KeyEvent.KEYCODE_BACK) return onKey(event) || super.dispatchKeyEvent(event)
        if (event.action == KeyEvent.ACTION_UP && !event.isCanceled) onBack()
        return true
    }
}

/**
 * What the remote screen draws besides the view model: the TV's name, the headers for the images it loads, its
 * colors, which start from the config's tint and follow each one JS sends, and what the TV does.
 */
class RemoteScreenState(
    targetName: String?,
    imageHeaders: Map<String, String>?,
    tint: RemoteTintRecord?,
    private val viewModel: PlayerViewModel,
    private val onPlayHere: () -> Unit = {},
    private val onContinueNextUp: () -> Unit = {},
    reduced: Boolean = false,
    /** A press on one of the audio screen's own buttons, as JS's AudioPlayerAction. */
    val sendAudio: (Map<String, Any?>) -> Unit = {},
) {
    /** What the audio session shows, when the screen is its own (AudioPlayerSession); null over a TV's video. */
    var audio by mutableStateOf<AudioScreenContent?>(null)
        internal set

    /** The time left under the audio screen's moon, null when no timer runs: apart, it changes each second. */
    var audioTimerLabel by mutableStateOf<String?>(null)
        internal set

    /** What TalkBack says of it, in minutes: it reads each new text out. */
    var audioTimerSpoken by mutableStateOf<String?>(null)
        internal set

    /** The remote control panel of a Play On device is up. */
    var showsControls by mutableStateOf(false)

    /** A volume key, from the screen or a panel of its own window; true when taken. */
    internal var onVolumeKey: (KeyEvent) -> Boolean = { false }

    /** The audio screen's list panel; empty over a TV's video. */
    var audioList by mutableStateOf(PlayerListPanelModel())
        private set

    /** The moves asked so far: the panel puts the row back when nobody answers the last one. */
    var listMoves by mutableIntStateOf(0)
        private set

    /** What JS published of the list. The same one again, as each second of the timer sends it, is no answer to a drag. */
    internal fun publishList(list: PlayerList?) {
        if (audioList.list != list) audioList = audioList.apply(list)
    }

    /** A gesture in the list panel: shown and sent only when it asks something, as most rows coming on screen do not. */
    internal fun askList(gesture: PlayerListPanelModel.() -> Pair<PlayerListPanelModel, PlayerListAction?>) {
        val (next, action) = audioList.gesture()
        if (action == null) return
        audioList = next
        sendAudio(action.body())
    }

    internal fun moveListRow(from: Int, to: Int) {
        askList { move(from, to) }
        listMoves++
    }

    internal fun dropDraggedOrder() {
        audioList = audioList.dropDraggedOrder()
    }

    /** A line chosen in one of the audio screen's menus. */
    fun pickMenuLine(id: String) = sendAudio(mapOf("type" to "menu", "id" to id))

    /** A TV plays: always, for a video; the audio session can play on this device. */
    val playsOnTarget: Boolean get() = audio.let { it == null || it.outputName != null }

    var targetName by mutableStateOf(targetName)
        private set

    /** The TV plays media our server does not know: the reduced player. */
    var reduced by mutableStateOf(reduced)
        private set

    var imageHeaders by mutableStateOf(imageHeaders)
        private set

    var colors by mutableStateOf(colorsOf(tint))
        private set

    /** What JS said of a send that failed; the engine's own error shows when there is none. */
    var failure by mutableStateOf<RemoteFailure?>(null)
        internal set

    /** What the TV does, as the holder last published it. */
    var snapshot by mutableStateOf(RemotePlaybackSnapshot.NONE)
        internal set

    /** The TV's level while it shows after a change (VolumeIndicatorModel); null when hidden. */
    var volumeIndicator by mutableStateOf<VolumeIndicator?>(null)
        internal set

    /** The TV held this screen's item at some point (RemoteScreenModel.sawPlayback). */
    var sawPlayback by mutableStateOf(false)
        internal set

    /**
     * What the screen shows of the TV. Read in composition, it follows the snapshot, the next episode, the engine's
     * error and the config's [reduced]. The audio screen has its own.
     */
    val model: RemoteScreenModel
        get() = audio?.screenModel ?: RemoteScreenModel.of(
            snapshot,
            targetName,
            hasNext = viewModel.nextEpisode != null,
            reduced = reduced,
            failure = failure?.message ?: viewModel.errorMessage,
            canPlayHere = failure?.canPlayHere == true,
            sawPlayback = sawPlayback,
        )

    fun updateTint(tint: RemoteTintRecord?) {
        colors = colorsOf(tint)
    }

    /** The parts of a new config the screen draws itself. */
    fun replace(targetName: String?, imageHeaders: Map<String, String>?, tint: RemoteTintRecord?, reduced: Boolean) {
        this.targetName = targetName
        this.imageHeaders = imageHeaders
        this.reduced = reduced
        colors = colorsOf(tint)
    }

    /** The screen's Play here button. */
    fun playHere() = onPlayHere()

    /** Continue on the next episode's card. */
    fun continueNextUp() = onContinueNextUp()

    private fun colorsOf(tint: RemoteTintRecord?) = RemoteColors.of(tint?.top, tint?.bottom, tint?.accent)
}

/** A failed send as the remote screen says it. */
data class RemoteFailure(val message: String, val canPlayHere: Boolean)
