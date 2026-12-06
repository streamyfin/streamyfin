package expo.modules.mpvplayer.nativeplayer

import android.os.Handler
import android.os.HandlerThread
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.mpvplayer.nativeplayer.engine.NativeEngineKind
import expo.modules.mpvplayer.nativeplayer.engine.technicalInfoOf

class PlayerAlreadyPresentedException :
    CodedException("A native player is already presented; call load() to swap the stream instead")

class NoActivePlayerException :
    CodedException("No native player is currently presented")

class InvalidStreamUrlException :
    CodedException("The stream config contains an unparseable URL")

class UnsupportedEngineException(name: String?) :
    CodedException("The native player does not run the engine \"$name\"")

/** Why presentPlayer refuses [config] before it builds a session, checked in this order; null when it presents it. */
internal fun presentRefusal(presented: Boolean, config: PlayerPresentConfigRecord): CodedException? = when {
    presented -> PlayerAlreadyPresentedException()
    config.stream.toVideoLoadConfig() == null -> InvalidStreamUrlException()
    NativeEngineKind.of(config.engine) == null -> UnsupportedEngineException(config.engine)
    else -> null
}

class NativePlayerModule : Module() {

    private var session: NativePlayerSession? = null

    // HandlerThread for off-main MPV property reads to prevent UI thread blockage
    private val propsThread = HandlerThread("mpv-props").apply { start() }
    private val propsHandler = Handler(propsThread.looper)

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
            "onMuteStateChanged", "onSyncPlayAction", "onCastHandOffRequested"
        )

        // MARK: - Lifecycle

        AsyncFunction("presentPlayer") { config: PlayerPresentConfigRecord, promise: Promise ->
            presentRefusal(this@NativePlayerModule.session != null, config)?.let {
                promise.reject(it)
                return@AsyncFunction
            }

            lateinit var newSession: NativePlayerSession
            newSession = NativePlayerSession(
                emit = { name, payload ->
                    sendEvent(name, payload)
                },
                onTornDown = {
                    // Only its own: a late teardown must not drop a newer player.
                    if (this@NativePlayerModule.session === newSession) {
                        this@NativePlayerModule.session = null
                    }
                },
                presenterProvider = {
                    appContext.currentActivity
                }
            )
            this@NativePlayerModule.session = newSession

            try {
                newSession.present(config, promise)
            } catch (e: Exception) {
                this@NativePlayerModule.session = null
                promise.reject("PRESENT_FAILED", e.message, e)
            }
        }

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
            s.load(config)
            promise.resolve(null)
        }

        AsyncFunction("dismiss") { promise: Promise ->
            val s = this@NativePlayerModule.session
            if (s == null) {
                promise.resolve(null)
                return@AsyncFunction
            }
            s.dismiss(reason = "programmatic") {
                promise.resolve(null)
            }
        }

        Function("isPresented") {
            this@NativePlayerModule.session != null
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
            this@NativePlayerModule.session?.viewModel?.updateSegments(segments)
        }

        // Main queue, as on iOS: it publishes the playback state, which syncs
        // the window's keep-screen-on flag. On the default queue Android
        // refused that and the call rejected at every playback.
        AsyncFunction("updateNextEpisode") { next: NextEpisodeRecord? ->
            this@NativePlayerModule.session?.viewModel?.updateNextEpisode(next)
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("updateChapters") { chapters: List<ChapterRecord> ->
            this@NativePlayerModule.session?.viewModel?.updateChapters(chapters)
        }

        AsyncFunction("updateTrickplay") { trickplay: TrickplayRecord? ->
            this@NativePlayerModule.session?.viewModel?.updateTrickplay(trickplay)
        }

        AsyncFunction("updateTrackMenus") { menus: TrackMenusRecord ->
            this@NativePlayerModule.session?.viewModel?.updateTrackMenus(menus)
        }

        AsyncFunction("updateMetadata") { metadata: MetadataRecord ->
            this@NativePlayerModule.session?.viewModel?.updateMetadata(metadata)
        }

        AsyncFunction("updateEpisodeList") { episodes: List<EpisodeListItemRecord> ->
            this@NativePlayerModule.session?.viewModel?.updateEpisodeList(episodes)
        }

        AsyncFunction("updateSubtitleSearch") { state: SubtitleSearchStateRecord ->
            this@NativePlayerModule.session?.viewModel?.updateSubtitleSearch(state)
        }

        // Transient one-line notice on the player's own notice surface, for
        // things the JS coordinator decides (automatic subtitles on mute).
        AsyncFunction("showNotice") { text: String ->
            this@NativePlayerModule.session?.viewModel?.showNotice(text)
        }

        // Jellyfin remote ToggleMute. Same entry point as the TV mute button.
        AsyncFunction("toggleMute") {
            this@NativePlayerModule.session?.viewModel?.toggleMute()
        }

        AsyncFunction("addExternalSubtitle") { url: String ->
            this@NativePlayerModule.session?.engine?.addSubtitleFile(url, select = true)
        }

        // MARK: - Transport

        AsyncFunction("play") {
            this@NativePlayerModule.session?.viewModel?.playLocal()
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("pause") {
            this@NativePlayerModule.session?.viewModel?.pauseLocal()
        }.runOnQueue(Queues.MAIN)

        // Main queue, as on iOS: viewModel.seekTo syncs the window's
        // keep-screen-on flag, which only the main thread may touch. On the
        // default background queue that threw mid-call, after the mpv seek but
        // before the tick that moves JS's tracked position, so a backward
        // remote seek followed by an exit reported the pre-seek position.
        AsyncFunction("seekTo") { positionSec: Double ->
            this@NativePlayerModule.session?.viewModel?.seekLocal(positionSec)
        }.runOnQueue(Queues.MAIN)

        AsyncFunction("setSpeed") { speed: Double ->
            this@NativePlayerModule.session?.viewModel?.setSpeed(speed)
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
            this@NativePlayerModule.session?.teardownImmediately()
            this@NativePlayerModule.session = null
            propsThread.quitSafely()
        }
    }
}
