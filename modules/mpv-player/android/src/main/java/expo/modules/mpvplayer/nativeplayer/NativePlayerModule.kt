package expo.modules.mpvplayer.nativeplayer

import android.app.Activity
import android.os.Handler
import android.os.HandlerThread
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.mpvplayer.DeviceKind
import expo.modules.mpvplayer.cast.playback.RemotePlayback
import expo.modules.mpvplayer.nativeplayer.audio.AudioPlayerSession
import expo.modules.mpvplayer.nativeplayer.remote.RemotePlayerSession
import expo.modules.mpvplayer.nativeplayer.engine.NativeEngineKind
import expo.modules.mpvplayer.nativeplayer.engine.technicalInfoOf
import java.util.concurrent.atomic.AtomicReference

class PlayerAlreadyPresentedException :
    CodedException("A native player is already presented; call load() to swap the stream instead")

class NoActivePlayerException :
    CodedException("No native player is currently presented")

class InvalidStreamUrlException :
    CodedException("The stream config contains an unparseable URL")

class UnsupportedEngineException(name: String?) :
    CodedException("The native player does not run the engine \"$name\"")

class NoRemoteEngineException :
    CodedException("No remote engine to present a remote player over")

class RemotePlayerUnsupportedException :
    CodedException("This device does not present a remote player")

class AudioPlayerUnsupportedException :
    CodedException("This device does not present an audio player")

/**
 * Why presentRemotePlayer refuses, checked in this order: a player already up (local or remote), a TV (TVs
 * do not cast), then no remote engine to drive; null when it presents.
 */
internal fun remotePresentRefusal(presented: Boolean, hasRemoteEngine: Boolean, isTv: Boolean): CodedException? = when {
    presented -> PlayerAlreadyPresentedException()
    isTv -> RemotePlayerUnsupportedException()
    !hasRemoteEngine -> NoRemoteEngineException()
    else -> null
}

/**
 * Why presentAudioPlayer refuses, checked in this order: a player already up, whatever it plays, then a TV, which has
 * no audio screen; null when it presents. It drives no engine, so it needs none.
 */
internal fun audioPresentRefusal(presented: Boolean, isTv: Boolean): CodedException? = when {
    presented -> PlayerAlreadyPresentedException()
    isTv -> AudioPlayerUnsupportedException()
    else -> null
}

/** Why presentPlayer refuses [config] before it builds a session, checked in this order; null when it presents it. */
internal fun presentRefusal(presented: Boolean, config: PlayerPresentConfigRecord): CodedException? = when {
    presented -> PlayerAlreadyPresentedException()
    config.stream.toVideoLoadConfig() == null -> InvalidStreamUrlException()
    NativeEngineKind.of(config.engine) == null -> UnsupportedEngineException(config.engine)
    else -> null
}

class NativePlayerModule : Module() {

    /**
     * The player presented, local, remote or audio: one at a time. presentPlayer runs on Expo's default queue and
     * the two others on main, so a player takes the slot by compareAndSet, never by a check then a write.
     */
    private val slot = AtomicReference<PresentedPlayer?>()
    private val presented: PresentedPlayer? get() = slot.get()

    /** The local player, for its own calls: load, mpv tracks, SyncPlay, technical info. */
    private val session: NativePlayerSession? get() = presented as? NativePlayerSession

    /** What JS's transport calls reach: the local player's view model, never the remote one's. */
    private val transport: PlayerViewModel? get() = jsTransportTarget(presented)

    // HandlerThread for off-main MPV property reads to prevent UI thread blockage
    private val propsThread = HandlerThread("mpv-props").apply { start() }
    private val propsHandler = Handler(propsThread.looper)

    internal fun presentPlayer(
        config: PlayerPresentConfigRecord,
        promise: Promise,
        presenterProvider: () -> Activity?,
        emit: (String, Map<String, Any?>) -> Unit
    ) {
        presentRefusal(presented != null, config)?.let {
            promise.reject(it)
            return
        }

        lateinit var newSession: NativePlayerSession
        newSession = NativePlayerSession(
            emit = emit,
            onTornDown = {
                // Only its own: a late teardown must not drop a newer player.
                slot.compareAndSet(newSession, null)
            },
            presenterProvider = presenterProvider
        )
        // A remote player can have taken the slot since the check above.
        if (!slot.compareAndSet(null, newSession)) {
            promise.reject(PlayerAlreadyPresentedException())
            return
        }
        newSession.present(config, promise)
    }

    /**
     * The remote player: the chrome over a remote engine, apart from the local player's entry. The engine is the
     * holder's, kept with the Cast session: the screen borrows nothing, so a refused one has nothing to give back.
     */
    internal fun presentRemotePlayer(
        config: RemotePlayerConfigRecord,
        promise: Promise,
        isTv: Boolean,
        playback: RemotePlayback,
        presenterProvider: () -> Activity?,
        newSession: (onTornDown: () -> Unit) -> RemotePlayerSession
    ) {
        val alreadyPresented = presented != null
        // The engine the holder keeps with the Cast session (the fake receivers' fake one in a tier 1 build);
        // none without a session, or in a published build, where JS gives the holder no server.
        val hasRemoteEngine = playback.engine != null
        remotePresentRefusal(presented = alreadyPresented, hasRemoteEngine = hasRemoteEngine, isTv = isTv)?.let {
            promise.reject(it)
            return
        }
        val activity = presenterProvider()
        if (activity == null) {
            promise.reject("NO_PRESENTER", "Could not find an Activity to present the remote player from", null)
            return
        }
        lateinit var remote: RemotePlayerSession
        remote = newSession { slot.compareAndSet(remote, null) }
        // The local player can have taken the slot since the check above.
        if (!slot.compareAndSet(null, remote)) {
            promise.reject(PlayerAlreadyPresentedException())
            return
        }
        try {
            remote.present(activity, config)
            promise.resolve(null)
        } catch (e: Exception) {
            remote.teardownImmediately()
            slot.compareAndSet(remote, null)
            promise.reject("PRESENT_FAILED", e.message, e)
        }
    }

    /** The audio player: the remote's screen over the app's audio session, which JS publishes. */
    internal fun presentAudioPlayer(
        config: AudioPlayerConfigRecord,
        promise: Promise,
        isTv: Boolean,
        presenterProvider: () -> Activity?,
        newSession: (onTornDown: () -> Unit) -> AudioPlayerSession
    ) {
        audioPresentRefusal(presented = presented != null, isTv = isTv)?.let {
            promise.reject(it)
            return
        }
        val activity = presenterProvider()
        if (activity == null) {
            promise.reject("NO_PRESENTER", "Could not find an Activity to present the audio player from", null)
            return
        }
        lateinit var audio: AudioPlayerSession
        audio = newSession { slot.compareAndSet(audio, null) }
        // The local player can have taken the slot since the check above.
        if (!slot.compareAndSet(null, audio)) {
            promise.reject(PlayerAlreadyPresentedException())
            return
        }
        try {
            audio.present(activity, config)
            promise.resolve(null)
        } catch (e: Exception) {
            audio.teardownImmediately()
            slot.compareAndSet(audio, null)
            promise.reject("PRESENT_FAILED", e.message, e)
        }
    }

    override fun definition() = ModuleDefinition {
        Name("NativePlayer")

        Events(
            "onLoad", "onProgress", "onPlaybackStateChange", "onError",
            "onTracksReady", "onPictureInPictureChange",
            "onTrackSelectionRequested", "onSpeedChange",
            "onQualitySelected", "onSubtitleScaleChange",
            "onOrientationChangeRequested",
            "onNextEpisodeRequested", "onPreviousEpisodeRequested",
            "onEpisodeSelected", "onPlaybackEnded", "onDismiss",
            "onSubtitleSearchRequested", "onSubtitleDownloadRequested",
            "onMuteStateChanged", "onSyncPlayAction", "onCastHandOffRequested",
            "onPlayHereRequested", "onTechnicalInfoRequested", "onTechnicalInfoClosed",
            "onAudioPlayerAction"
        )

        // MARK: - Lifecycle

        AsyncFunction("presentPlayer") { config: PlayerPresentConfigRecord, promise: Promise ->
            presentPlayer(config, promise, presenterProvider = { appContext.currentActivity }, emit = ::sendEvent)
        }

        AsyncFunction("presentRemotePlayer") { config: RemotePlayerConfigRecord, promise: Promise ->
            val context = appContext.reactContext
            presentRemotePlayer(
                config,
                promise,
                isTv = context != null && DeviceKind.isTelevision(context),
                playback = RemotePlayback.shared,
                presenterProvider = { appContext.currentActivity },
            ) { onTornDown ->
                RemotePlayerSession(
                    playback = RemotePlayback.shared,
                    emit = { name, body -> sendEvent(name, body) },
                    onTornDown = onTornDown,
                )
            }
        }.runOnQueue(Queues.MAIN)

        // The remote screen's colors, once JS knows the artwork's: nothing when no remote screen is up.
        AsyncFunction("updateRemotePlayerTint") { tint: RemoteTintRecord ->
            (this@NativePlayerModule.presented as? RemotePlayerSession)?.updateTint(tint)
        }.runOnQueue(Queues.MAIN)

        // A new send while the remote screen is up: its whole config, in place. False when none is up.
        AsyncFunction("updateRemotePlayer") { config: RemotePlayerConfigRecord ->
            (this@NativePlayerModule.presented as? RemotePlayerSession)?.update(config) ?: false
        }.runOnQueue(Queues.MAIN)

        // What the TV plays, for the remote screen's technical info panel: nothing when no remote screen is up.
        AsyncFunction("updateRemoteTechnicalInfo") { lines: List<RemoteTechnicalLineRecord> ->
            (this@NativePlayerModule.presented as? RemotePlayerSession)?.viewModel?.technicalLines =
                lines.map { it.label to it.value }
        }.runOnQueue(Queues.MAIN)

        // What JS says of a send that failed, null to take it away: nothing when no remote screen is up.
        AsyncFunction("showRemotePlayerFailure") { failure: RemotePlayerFailureRecord? ->
            (this@NativePlayerModule.presented as? RemotePlayerSession)?.showFailure(failure)
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("presentAudioPlayer") { config: AudioPlayerConfigRecord, promise: Promise ->
            val context = appContext.reactContext
            presentAudioPlayer(
                config,
                promise,
                isTv = context != null && DeviceKind.isTelevision(context),
                presenterProvider = { appContext.currentActivity },
            ) { onTornDown -> AudioPlayerSession(emit = { name, body -> sendEvent(name, body) }, onTornDown = onTornDown) }
        }.runOnQueue(Queues.MAIN)

        // What the session became, its whole config, in place. False when no audio screen is up.
        AsyncFunction("updateAudioPlayer") { config: AudioPlayerConfigRecord ->
            (this@NativePlayerModule.presented as? AudioPlayerSession)?.update(config) ?: false
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("updateAudioPlayerPosition") { positionSec: Double, durationSec: Double ->
            (this@NativePlayerModule.presented as? AudioPlayerSession)?.updatePosition(positionSec, durationSec)
            Unit
        }.runOnQueue(Queues.MAIN)

        // The audio screen only: dismiss() would close a movie.
        AsyncFunction("dismissAudioPlayer") { promise: Promise ->
            val audio = this@NativePlayerModule.presented as? AudioPlayerSession
            if (audio == null) promise.resolve(null) else audio.dismiss("programmatic") { promise.resolve(null) }
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("load") { config: PlayerPresentConfigRecord, promise: Promise ->
            val s = this@NativePlayerModule.session
            if (s == null) {
                promise.reject(NoActivePlayerException())
                return@AsyncFunction
            }
            if (config.stream.toVideoLoadConfig() == null) {
                promise.reject(InvalidStreamUrlException())
                return@AsyncFunction
            }
            s.load(config) { promise.resolve(null) }
        }

        AsyncFunction("dismiss") { promise: Promise ->
            val s = this@NativePlayerModule.presented
            if (s == null) {
                promise.resolve(null)
                return@AsyncFunction
            }
            s.dismiss(reason = "programmatic") {
                promise.resolve(null)
            }
        }

        Function("isPresented") {
            this@NativePlayerModule.presented != null
        }

        // MARK: - Late-Arriving Data Pushes

        AsyncFunction("updateSyncPlay") { state: SyncPlayStateRecord? ->
            this@NativePlayerModule.session?.viewModel?.updateSyncPlay(state)
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("applySyncPlayCommand") { command: SyncPlayCommandRecord, promise: Promise ->
            val vm = this@NativePlayerModule.session?.viewModel
            if (vm == null) promise.resolve(false)
            else vm.applySyncPlayCommand(command) { applied -> promise.resolve(applied) }
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("cancelSyncPlayCommands") {
            this@NativePlayerModule.session?.viewModel?.cancelSyncPlayCommands()
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("updateSegments") { segments: List<MediaSegmentRecord> ->
            this@NativePlayerModule.presented?.viewModel?.updateSegments(segments)
        }

        // Main queue, as on iOS: it publishes the playback state, which syncs
        // the window's keep-screen-on flag. On the default queue Android
        // refused that and the call rejected at every playback.
        AsyncFunction("updateNextEpisode") { next: NextEpisodeRecord? ->
            this@NativePlayerModule.presented?.viewModel?.updateNextEpisode(next)
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("updateChapters") { chapters: List<ChapterRecord> ->
            this@NativePlayerModule.presented?.viewModel?.updateChapters(chapters)
        }

        AsyncFunction("updateXRay") { xray: XRayRecord? ->
            this@NativePlayerModule.presented?.viewModel?.updateXRay(xray)
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("updateTrickplay") { trickplay: TrickplayRecord? ->
            this@NativePlayerModule.presented?.viewModel?.updateTrickplay(trickplay)
        }

        AsyncFunction("updateTrackMenus") { menus: TrackMenusRecord ->
            this@NativePlayerModule.presented?.viewModel?.updateTrackMenus(menus)
        }

        AsyncFunction("updateMetadata") { metadata: MetadataRecord ->
            this@NativePlayerModule.presented?.viewModel?.updateMetadata(metadata)
        }

        AsyncFunction("updateEpisodeList") { episodes: List<EpisodeListItemRecord> ->
            this@NativePlayerModule.presented?.viewModel?.updateEpisodeList(episodes)
        }

        AsyncFunction("updateSubtitleSearch") { state: SubtitleSearchStateRecord ->
            this@NativePlayerModule.presented?.viewModel?.updateSubtitleSearch(state)
        }

        // Transient one-line notice on the player's own notice surface, for
        // things the JS coordinator decides (automatic subtitles on mute).
        AsyncFunction("showNotice") { text: String ->
            this@NativePlayerModule.presented?.viewModel?.showNotice(text)
        }

        // Jellyfin remote ToggleMute. Same entry point as the TV mute button.
        AsyncFunction("toggleMute") {
            this@NativePlayerModule.transport?.toggleMute()
        }

        AsyncFunction("addExternalSubtitle") { url: String ->
            this@NativePlayerModule.session?.engine?.addSubtitleFile(url, select = true)
        }

        // MARK: - Transport

        AsyncFunction("play") {
            this@NativePlayerModule.transport?.playLocal()
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("pause") {
            this@NativePlayerModule.transport?.pauseLocal()
        }.runOnQueue(Queues.MAIN)

        // Main queue, as on iOS: viewModel.seekTo syncs the window's
        // keep-screen-on flag, which only the main thread may touch. On the
        // default background queue that threw mid-call, after the mpv seek but
        // before the tick that moves JS's tracked position, so a backward
        // remote seek followed by an exit reported the pre-seek position.
        AsyncFunction("seekTo") { positionSec: Double ->
            this@NativePlayerModule.transport?.seekLocal(positionSec)
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("setSpeed") { speed: Double ->
            this@NativePlayerModule.transport?.setSpeed(speed)
        }

        AsyncFunction("getCurrentPosition") {
            this@NativePlayerModule.session?.viewModel?.displayPosition ?: 0.0
        }

        AsyncFunction("getDuration") {
            this@NativePlayerModule.session?.viewModel?.duration ?: 0.0
        }

        // MARK: - Track plumbing & technical info (executed off-main)

        AsyncFunction("getSubtitleTracks") { promise: Promise ->
            val r = this@NativePlayerModule.session?.engine
            if (r == null) {
                promise.resolve(emptyList<Map<String, Any>>())
                return@AsyncFunction
            }
            propsHandler.post {
                val tracks = r.getSubtitleTracks()
                promise.resolve(tracks)
            }
        }

        AsyncFunction("setSubtitleTrack") { mpvId: Int ->
            this@NativePlayerModule.session?.engine?.setSubtitleTrack(mpvId)
        }

        AsyncFunction("disableSubtitles") {
            this@NativePlayerModule.session?.engine?.disableSubtitles()
        }

        AsyncFunction("getAudioTracks") { promise: Promise ->
            val r = this@NativePlayerModule.session?.engine
            if (r == null) {
                promise.resolve(emptyList<Map<String, Any>>())
                return@AsyncFunction
            }
            propsHandler.post {
                val tracks = r.getAudioTracks()
                promise.resolve(tracks)
            }
        }

        AsyncFunction("setAudioTrack") { mpvId: Int ->
            this@NativePlayerModule.session?.engine?.setAudioTrack(mpvId)
        }

        AsyncFunction("getTechnicalInfo") { promise: Promise ->
            val r = this@NativePlayerModule.session?.engine
            if (r == null) {
                promise.resolve(emptyMap<String, Any>())
                return@AsyncFunction
            }
            propsHandler.post {
                val info = technicalInfoOf(r)
                promise.resolve(info)
            }
        }

        OnDestroy {
            this@NativePlayerModule.presented?.teardownImmediately()
            slot.set(null)
            propsThread.quitSafely()
        }
    }
}
