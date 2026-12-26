package expo.modules.mpvplayer.cast.engine

import expo.modules.mpvplayer.cast.ReceiverBusListener
import expo.modules.mpvplayer.cast.ReceiverChannelHub
import expo.modules.mpvplayer.cast.ReceiverSubscription
import expo.modules.mpvplayer.cast.receiver.ReceiverContainerRefused
import expo.modules.mpvplayer.cast.receiver.ReceiverCustomData
import expo.modules.mpvplayer.cast.receiver.ReceiverItem
import expo.modules.mpvplayer.cast.receiver.ReceiverLoadOutcome
import expo.modules.mpvplayer.cast.receiver.ReceiverLoadTracker
import expo.modules.mpvplayer.cast.receiver.ReceiverMessage
import expo.modules.mpvplayer.cast.receiver.ReceiverPlayRequest
import expo.modules.mpvplayer.cast.receiver.ReceiverProtocol
import expo.modules.mpvplayer.cast.receiver.ReceiverServer
import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import expo.modules.mpvplayer.nativeplayer.engine.PlayerEngine
import expo.modules.mpvplayer.nativeplayer.engine.RemoteEngine
import expo.modules.mpvplayer.nativeplayer.engine.RemotePhase
import expo.modules.mpvplayer.nativeplayer.engine.TransportEngine
import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig
import org.json.JSONObject
import kotlin.math.roundToLong

/**
 * Plays Jellyfin items on the Cast receiver behind the TransportEngine and QueueEngine faces: the
 * media channel carries play, pause and the seeks the receiver does in place, the receiver's bus the
 * rest. It decodes nothing and reaches the SDK only through its ports (spec §4.1).
 *
 * Every SDK call has to run on the main thread: each public entry goes through [runOnMain], the port
 * and hub callbacks arrive there, and the getters read fields those callbacks keep current.
 *
 * Track ids are Jellyfin MediaStream indexes, not the bridge-facing ids TransportEngine names: the
 * receiver picks its streams by index, and the chrome already emits that index (spec §3.3).
 */
class CastEngine(
    server: ReceiverServer,
    private val sessions: CastSessionSource,
    private val hub: ReceiverChannelHub,
    private val schedule: (Long, () -> Unit) -> (() -> Unit),
    private val runOnMain: (() -> Unit) -> Unit,
    private val log: (String) -> Unit = {},
) : RemoteEngine {
    override var delegate: TransportEngine.Delegate? = null
    var bindingListener: CastBindingListener? = null
    override var onStateChanged: (() -> Unit)? = null

    // Kept for the interface: it only matters to a local surface coming back.
    override var playbackResumeIntent: Boolean = false

    private var server = server
    private var session: CastSessionPort? = null
    private var media: CastMediaPort? = null
    private var bus: ReceiverSubscription? = null

    // What the last status said, for the getters on any thread. [ours] is null without media and
    // for media another sender loaded, which carries no customData.
    @Volatile private var ours: ReceiverCustomData? = null
    @Volatile private var hasMedia = false
    @Volatile private var title: String? = null
    @Volatile private var imageUrl: String? = null
    @Volatile private var playerState = UNKNOWN
    @Volatile private var position = 0.0
    @Volatile private var itemDuration = 0.0
    @Volatile private var volume: Double? = null
    @Volatile private var currentAudio = -1
    @Volatile private var currentSubtitle = -1
    @Volatile private var identity: Boolean? = null

    /**
     * Whether the receiver's Jellyfin identity was this sender's at the binding: this connection
     * started the app when the SDK says so. The receiver takes the name of every named message and the
     * Cast device's id as its DeviceId, so it is this sender's from its first message on. Null when the
     * SDK does not say (spec §5.4).
     */
    val receiverIdentityIsOurs: Boolean?
        get() = identity

    // The customData does not follow a track change (spec §3.3): the latest of what the bus reported
    // and what was sent wins, until the next play session brings its own.
    private var chosenAudio: Int? = null
    private var chosenSubtitle: Int? = null

    // A subtitle picked while the receiver loads: sent then, the receiver names it in its reports and turns no
    // track on (bench, 18/11, 3 times out of 4); sent at the buffering that follows, the receiver turns it off
    // again as its load completes, with the track that load named (3 times out of 3). It goes once the receiver
    // plays, in this play session.
    private class SubtitleOnceLoaded(val index: Int, val previous: Int?)

    private var subtitleOnceLoaded: SubtitleOnceLoaded? = null

    // A subtitle asked for that the TV has not reported yet: a report naming another can be from before it took this one,
    // so it waits in [latest], and counts once the wait ends (the user changed it on the TV, or the TV did not take it).
    private class SubtitleAsked(val index: Int) {
        var cancelTimer: () -> Unit = {}
        var heardAnother = false
        var latest: Int? = null
    }

    private var subtitleAsked: SubtitleAsked? = null

    // Whether the receiver has played or paused in this play session: until then its load has not completed, and
    // a buffering status is that load, not a stall.
    private var sessionPlayed = false

    // The play session a reload of ours started, until the receiver plays it: its stream reports 0 until then
    // (bench, 18/11, 3 times out of 3), and the reload's target is where it starts.
    private var reloadStarting = false

    private var playSessionId: String? = null
    private var idleReason: String? = null

    // A load of ours failed and the TV shows what it held before it: see [afterFailedLoad].
    private var failedLoadLeft = false
    private var reportedPause: Boolean? = null
    private var reportedLoading: Boolean? = null
    private var readyToSeekFor: String? = null

    // A standard seek the media channel took: it completes at the next status.
    private var seekToComplete: Long? = null

    // A reload the receiver runs for a Seek it cannot do in place or a track change. The position stays
    // on its target until the new play session reports: the old customData with the new currentTime
    // would land on the old start plus the new time.
    private class Reload(
        val tracker: ReceiverLoadTracker,
        val target: Double,
        val requestId: Long?,
        val cancelTimer: () -> Unit,
        // What the request changed that the receiver has to confirm: the chosen track.
        val undo: () -> Unit,
        val itemId: String?,
        val onResult: (CastLoadResult) -> Unit = {},
        // A quality reload a PlayNow replaced before it loaded: the cap it claimed goes back, the menu marking no pick.
        val releaseCap: () -> Unit = {},
    )

    private var reload: Reload? = null

    private class PendingLoad(val tracker: ReceiverLoadTracker, val onResult: (CastLoadResult) -> Unit) {
        var cancelTimer: () -> Unit = {}
    }

    private var pendingLoad: PendingLoad? = null

    // Sent and no status since: the media still there is the item before, its progress is not the item sent's, during
    // the load or after it failed (the bench, 09/12: a send that timed out showed 5:00, the end of the item before).
    private var sentAwaitsStatus = false

    // Where that item before really is, and its duration, while the item sent shows its own: a command after a send the
    // TV did not take acts on what the TV plays, from there, and not from where the item sent would have started.
    private var displacedPosition = 0.0
    private var displacedDuration = 0.0
    private val tvPosition: Double
        get() = if (sentAwaitsStatus) displacedPosition else position
    private val tvDuration: Double
        get() = if (sentAwaitsStatus) displacedDuration else itemDuration

    // A NextTrack or PreviousTrack the receiver runs: it stops the item it plays before it loads the one asked for, an
    // idle cancelled status a stop from the TV's remote gives too. Until another item or play session reports, or the
    // load's time runs out, the skip counts as a load, or the remote player closes on Next (review of #2646).
    private class PendingSkip(val fromItemId: String?, val fromPlaySession: String?) {
        var cancelTimer: () -> Unit = {}
    }

    private var pendingSkip: PendingSkip? = null

    // A stop no send of ours explains: another sender's Next or Play stops the item the receiver plays before it loads
    // the next one, as a stop from the TV's remote does, and the remote player closed between the two (bench, 14/12).
    // Each stop waits once for another item before it is heard: [stopHold] cancels that wait, [stopWaitStarted] says
    // the stop shown started it, so a stop read before its first state went out is not one yet.
    private var stopHold: (() -> Unit)? = null
    private var stopWaitStarted = false

    // A quality asked for while a load or a reload is on its way, or before the receiver plays the stream one
    // started. Between the two streams of a reload the receiver plays nothing, so a pick then was refused while the
    // menu marked it (bench, 18/11, 2 times out of 2): the last one asked for goes once the one on its way has
    // settled and the receiver plays, from where it plays. A subtitle the server just downloaded waits the same
    // way, going with the quality when both wait: [namesCap] is false while only a subtitle asked.
    private class QueuedReload(
        val server: ReceiverServer,
        val onResult: (CastLoadResult) -> Unit,
        val namesCap: Boolean,
        val subtitle: QueuedSubtitle? = null,
    )

    // [itemId] is the item the TV played when it was asked, the one its index belongs to.
    private class QueuedSubtitle(val index: Int, val audio: Int?, val itemId: String?, val onResult: (CastLoadResult) -> Unit) {
        var cancelTimer: () -> Unit = {}

        fun settle(outcome: ReceiverLoadOutcome) {
            cancelTimer()
            onResult(CastLoadResult.Settled(outcome))
        }
    }

    private var queuedReload: QueuedReload? = null

    // The quality reload whose cap [server] holds until the receiver plays under it: one the TV never took gives the
    // cap it plays back, unless a later load or server named another since (review of #2641).
    private var capOwner: Any? = null

    // What this engine cast, the load's items then the enqueued ones: the receiver's PlayNow replaces
    // its whole queue, so a reload sends it again.
    private var queue: List<ReceiverItem> = emptyList()

    // Where in [queue] the receiver plays: it names the item, not which copy of one queued twice.
    override var playingIndex = -1
        private set

    // Bumped by each load: Play Services hands a send's result over later, and a result that comes
    // back after a newer load no longer describes the receiver's queue.
    private var queueGeneration = 0L

    // The queue each load on its way replaced, by generation, with the generation that queue came from:
    // a send the channel refuses goes back to it, and so does the newer load sent over the refused one,
    // the receiver never having taken it, whichever of the two the channel refuses first.
    private class QueueState(val server: ReceiverServer, val items: List<ReceiverItem>, val playingIndex: Int, val held: Long)
    private val replaced = mutableMapOf<Long, QueueState>()

    // The generation whose queue the engine holds: a refusal gives an older one back.
    private var heldGeneration = 0L

    // An enqueue's windows still to go, the first one on its way unless [waiting] its turn. A replay's PlayNow
    // drops from the receiver the windows sent before it, so the replay sends them again and holds those
    // enqueues until the channel settles it: a window taken meanwhile waits in [taken], the next with it, and
    // a window refused leaves its [error] to the replay's outcome.
    private class Enqueue(var generation: Long, val binding: String?, var windows: List<List<String>>, var waiting: Boolean = false) {
        var taken: List<String> = emptyList()
        var error: String? = null

        // The rest of a long load's list: it waits, and holds what was enqueued after it, until the receiver took the load.
        var untilLoaded = false

        // Set once that load timed out, or a newer one replaced it: the receiver reporting the load's item later took it
        // all the same, and the rest goes then. It lives with the rest: a newer load the channel refuses leaves both.
        var lateLoad: ReceiverLoadTracker? = null
    }
    // By id, the order asked: a replay's tail, under the replay's id, goes before what was enqueued meanwhile.
    private val enqueues = sortedMapOf<Long, Enqueue>()
    private var enqueueCount = 0L

    // The replays whose PlayNow the channel has not settled: each holds the enqueues asked before it.
    private val replays = mutableSetOf<Long>()

    // The loads the channel has not settled, by generation, each with the id that holds the enqueues
    // asked before it: taken, its PlayNow replaced what they were for; refused, they go on.
    private val loads = mutableMapOf<Long, Long>()

    // Statuses seen so far: Play Services hands a seek's result over after the status that answered it.
    private var statusCount = 0L

    // Set once a load went out: the receiver sends its bus to the last sender that spoke, so after a
    // resume this engine speaks first to hear it again (spec §8, risk 6).
    private var busClaimed = false
    private var suspended = false

    // The receiver applies the envelope of every message, whatever its command: after a resume the
    // bus is reclaimed only for a playback this engine cast. An item of its queue proves nothing, nor
    // does the TV's last play session: another sender can cast the same item, or be what played last,
    // and the receiver would take this envelope for that playback.
    private var reclaimPending = false

    // The play session this engine knows it cast: one its load or reload settled on, or the next of its
    // queue the receiver went on to after an end of its own. It outlives a binding, as the TV plays on.
    private var ownPlaySession: String? = null

    // The id the binding was made with. A CastSession answers null once the SDK has ended it, after
    // a suspend it could not resume (Task 14, run 4), so the end is matched and reported under this.
    private var boundSessionId: String? = null

    // After IDLE + FINISHED the receiver fetches the next item before it buffers: the end waits.
    private var endWait: (() -> Unit)? = null

    // The play session the end waits after, kept past a status without media: the next item is this
    // engine's when that one was.
    private var finishedPlaySession: String? = null

    // What the state listener last heard: it hears again only when something but the position changed.
    private var heardState: HeardState? = null

    private data class HeardState(
        val phase: RemotePhase,
        val reconnecting: Boolean,
        val itemId: String?,
        val queue: List<String>,
        val playingIndex: Int,
        val audio: Int,
        val subtitle: Int,
        val foreign: Boolean,
        val title: String?,
        val imageUrl: String?,
        val playMethod: String?,
        // The screen closes on a Stop: one said by a status that changes nothing else is heard all the same.
        val stopRequested: Boolean,
    )

    private val busListener = object : ReceiverBusListener {
        override fun onMessage(raw: String) = onBusMessage(ReceiverProtocol.parseMessage(raw))

        override fun onReady(sessionId: String) = onBusReady(sessionId)

        // The session listener ends the binding, with the SDK's reason: the hub's end carries none.
        override fun onLost(sessionId: String?, ended: Boolean) {
            if (!ended && isBound(sessionId)) suspendBinding()
        }
    }

    // The SDK reports every session: only the bound one's suspend or end concerns the engine.
    private val sessionListener = object : CastSessionListener {
        override fun onSuspended(sessionId: String?) {
            if (isBound(sessionId)) suspendBinding()
        }

        override fun onResumed(session: CastSessionPort) = resumeBinding(session)

        override fun onEnded(sessionId: String?, error: String?) {
            if (isBound(sessionId)) loseBinding(error)
        }

        override fun onVolumeChanged(volume: Double, muted: Boolean) {
            this@CastEngine.volume = volume
        }
    }

    // A listener per media port: a status the replaced port still had queued must not count.
    private inner class MediaEar(private val port: CastMediaPort) : CastMediaListener {
        override fun onStatusUpdated() {
            if (port === media) onStatus(port)
        }

        override fun onProgress(positionMs: Long) {
            if (port === media) onTick(positionMs)
        }
    }

    // Lifecycle

    override fun start(owner: PlayerEngine.Owner, onStarted: () -> Unit) = runOnMain {
        // Bound already: binding again would subscribe the bus listener a second time.
        if (session != null) return@runOnMain
        val current = sessions.current
        if (current == null || !current.isConnected) {
            delegate?.onError(NO_SESSION_ERROR)
            return@runOnMain
        }
        if (bind(current)) onStarted()
    }

    // The TV plays on: detaching sends nothing, and never ends the session.
    override fun stop() = runOnMain { detach() }

    private fun bind(session: CastSessionPort): Boolean {
        this.session = session
        boundSessionId = session.sessionId
        volume = session.volume
        identity = session.wasLaunched
        sessions.setListener(sessionListener)
        val subscription = hub.subscribe(ReceiverProtocol.NAMESPACE, busListener)
        // The hub, still on a session the SDK replaced, announces that one's ready inside the
        // subscribe, which loses this binding: nothing is left to listen to.
        if (this.session !== session) {
            subscription.remove()
            return false
        }
        bus = subscription
        attachMedia(session.media)
        log("bound to session $boundSessionId launched=${session.wasLaunched}")
        return true
    }

    private fun attachMedia(port: CastMediaPort?) {
        media?.setListener(null, CastEngineConstants.PROGRESS_INTERVAL_MS)
        media = port
        port?.setListener(MediaEar(port), CastEngineConstants.PROGRESS_INTERVAL_MS)
        port?.requestStatus()
    }

    private fun detach() {
        pendingLoad?.let { load -> load.tracker.supersede()?.let { settleLoad(load, it) } }
        media?.setListener(null, CastEngineConstants.PROGRESS_INTERVAL_MS)
        media = null
        bus?.remove()
        bus = null
        sessions.setListener(null)
        dropReload()
        endSkip()
        endStopHold()
        subtitleOnceLoaded = null
        endSubtitleAsk()
        dropQueuedReload()
        cancelEndWait()
        enqueues.clear()
        replays.clear()
        loads.clear()
        suspended = false
        reclaimPending = false
        // What was reported was reported to this host: the next one starts from nothing.
        reportedPause = null
        reportedLoading = null
        readyToSeekFor = null
        if (session != null) log("detached from session $boundSessionId")
        session = null
        boundSessionId = null
        heardState = null
    }

    // A CastSession answers null once the SDK has ended it, and iOS reports a session that failed to
    // start without one: a report without an id is the bound session's only if it forgot its own.
    private fun isBound(sessionId: String?): Boolean {
        val bound = session ?: return false
        return if (sessionId == null) bound.sessionId == null else sessionId == boundSessionId
    }

    // A suspended session keeps the state and the pending load, whose timer runs on (spec §2.4).
    private fun suspendBinding() {
        if (session == null || suspended) return
        suspended = true
        setLoading(true)
        log("session $boundSessionId suspended")
        notifyState()
    }

    // A resume rebuilt the Cast client: the media channel is a new one, and nothing of the old counts.
    private fun resumeBinding(resumed: CastSessionPort) {
        if (session == null) return
        if (resumed.sessionId != boundSessionId) {
            loseBinding(SESSION_REPLACED_ERROR)
            return
        }
        suspended = false
        session = resumed
        volume = resumed.volume
        // A resume joins the receiver app it already had, and the SDK then says it did not launch it:
        // who launched it is what the binding learned first.
        if (identity == null) identity = resumed.wasLaunched
        attachMedia(resumed.media)
        log("session ${resumed.sessionId} resumed")
        notifyState()
    }

    private fun loseBinding(error: String?) {
        if (session == null) return
        val sessionId = boundSessionId
        log("binding lost session=$sessionId error=$error")
        detach()
        bindingListener?.onBindingLost(sessionId, error)
    }

    private fun onBusReady(sessionId: String) {
        if (session == null) return
        if (sessionId != boundSessionId) {
            loseBinding(SESSION_REPLACED_ERROR)
            return
        }
        // SetVolume without a level changes no volume, but the receiver takes its envelope: it waits
        // for a status that shows what this engine cast.
        reclaimPending = busClaimed
    }

    // Loading

    // VideoLoadConfig carries a URL only, and the receiver plays Jellyfin items.
    override fun load(config: VideoLoadConfig) = runOnMain {
        log("refused a URL load")
        delegate?.onError(URL_LOAD_ERROR)
    }

    override fun useServer(server: ReceiverServer) = runOnMain {
        if (server.maxBitrate != null) capOwner = null
        this.server = server.copy(maxBitrate = server.maxBitrate ?: this.server.maxBitrate)
        // A load on its way that the channel then refuses gives the queue back under this account, not the one before.
        for (entry in replaced.entries) {
            val state = entry.value
            val renewed = server.copy(maxBitrate = server.maxBitrate ?: state.server.maxBitrate)
            entry.setValue(QueueState(renewed, state.items, state.playingIndex, state.held))
        }
        // A quality pick waiting for the stream goes under this account too, at the cap it was picked for.
        queuedReload?.let { queued ->
            val renewed = server.copy(maxBitrate = queued.server.maxBitrate)
            queuedReload = QueuedReload(renewed, queued.onResult, queued.namesCap, queued.subtitle)
        }
    }

    /**
     * Plays [request] on the receiver, the way JS does (spec §5.2): one PlayNow, settled by what the
     * receiver reports, the first event winning, or never sent. A newer load supersedes this one.
     */
    override fun load(server: ReceiverServer, request: ReceiverPlayRequest, sessionId: String?, onResult: (CastLoadResult) -> Unit) = runOnMain {
        if (session?.isConnected != true) {
            onResult(CastLoadResult.NotSent(NO_SESSION_ERROR))
            return@runOnMain
        }
        // The caller checked another session, which this one replaced: its play is not this TV's.
        if (sessionId != null && sessionId != boundSessionId) {
            log("load refused: meant for session=$sessionId, bound to session=$boundSessionId")
            onResult(CastLoadResult.NotSent(ReceiverChannelHub.OTHER_SESSION_ERROR))
            return@runOnMain
        }
        // A Cast message holds 64 KB: the PlayNow carries the window that starts the play, the items after it go
        // by PlayLast once the receiver took it, as a later [enqueue] would.
        val (first, later) = firstWindow(request)
        val message = try {
            ReceiverProtocol.playNow(server, first)
        } catch (refused: ReceiverContainerRefused) {
            onResult(CastLoadResult.NotSent(refused.message ?: CONTAINER_ERROR))
            return@runOnMain
        }
        val generation = ++queueGeneration
        replaced[generation] = QueueState(this.server, queue, playingIndex, heldGeneration)
        heldGeneration = generation
        val hold = ++enqueueCount
        loads[generation] = hold
        // The enqueues a replay on its way carries end with it: the receiver may take that replay, which holds them.
        replays.maxOrNull()?.let { replay -> enqueues.keys.removeAll { it < replay } }
        replays.clear()
        val receiverRequest = ReceiverProtocol.toReceiverRequest(first)
        this.server = server
        capOwner = null
        queue = receiverRequest.items
        playingIndex = receiverRequest.startIndex ?: 0
        // The item sent shows where it was sent until a status of its own: not where the one before stopped or still
        // plays, nor that one's duration (the bench, 09/12: a load the receiver never answered showed 1:59).
        if (!sentAwaitsStatus) {
            displacedPosition = position
            displacedDuration = itemDuration
        }
        position = (first.startPositionTicks ?: 0L).toDouble() / ReceiverProtocol.TICKS_PER_SECOND
        itemDuration = 0.0
        sentAwaitsStatus = true
        delegate?.onPositionChanged(position, itemDuration, 0.0)
        dropReload()
        endSkip()
        // Another send carries the cap of its own envelope.
        dropQueuedReload()
        // A seek of the old item: the new item's first status does not answer it.
        seekToComplete = null
        cancelEndWait()
        // The rest of the list waits under the load's own id, ahead of what is enqueued while the load is on its way,
        // and goes once the receiver took the load: before, the receiver could put it in the queue it replaces.
        if (later.isNotEmpty()) {
            enqueues[hold] = Enqueue(generation, boundSessionId, later.chunked(CastEngineConstants.MAX_QUEUE_ITEMS), waiting = true)
                .also { it.untilLoaded = true }
        }
        // The media on the TV now, read at the send: a status of its play session is never this load.
        val previousPlaySession = ours?.playSessionId
        val settled: (CastLoadResult) -> Unit = if (later.isEmpty()) onResult else { result ->
            when ((result as? CastLoadResult.Settled)?.outcome) {
                ReceiverLoadOutcome.Loaded -> releaseRest(hold)
                // The receiver can still take it: the rest waits for a status of the load's item. Replaced, it goes with
                // the enqueues before the newer load once the channel took that one, and stays if it refuses it.
                ReceiverLoadOutcome.TimedOut, ReceiverLoadOutcome.Superseded ->
                    enqueues[hold]?.lateLoad = ReceiverLoadTracker(first, previousPlaySession)
                else -> dropRest(hold)
            }
            onResult(result)
        }
        val load = PendingLoad(ReceiverLoadTracker(first, previousPlaySession), settled)
        val previous = pendingLoad
        // The new load is pending before the old one settles, so loading never blinks off between them.
        pendingLoad = load
        failedLoadLeft = false
        previous?.let { it.tracker.supersede()?.let { outcome -> settleLoad(it, outcome) } }
        load.cancelTimer = schedule(CastEngineConstants.LOAD_TIMEOUT_MS) {
            if (pendingLoad === load) load.tracker.timeOut()?.let { settleLoad(load, it) }
        }
        // A handler of the superseded load cast again: this load never goes out, and shows no loading.
        if (pendingLoad === load) setLoading(true)
        // A handler of the superseded load, or of the loading, cast again: this load is no longer the
        // one asked, and the receiver must not get it after the newer one.
        if (pendingLoad !== load) {
            load.cancelTimer()
            refused(generation)
            return@runOnMain
        }
        notifyState()
        log("send PlayNow")
        hub.send(ReceiverProtocol.NAMESPACE, message.toString()) { error ->
            if (error == null) {
                replaced.remove(generation)
                loads.remove(generation)?.let { hold ->
                    enqueues.keys.removeAll { it < hold }
                    resumeEnqueues()
                }
                busClaimed = true
                return@send
            }
            refused(generation)
            if (pendingLoad !== load) return@send
            log("PlayNow not sent: $error")
            load.cancelTimer()
            pendingLoad = null
            failedLoadLeft = true
            setLoading(isBuffering())
            notifyState()
            onResult(CastLoadResult.NotSent(error))
            afterStreamSettled()
        }
    }

    // Never sent: the receiver keeps its queue, under its server. A newer load replaced this one's queue,
    // which the receiver never took: what this one replaced is what that one goes back to.
    // The enqueues it held go on in the queue given back, under the generation the engine is at.
    private fun refused(generation: Long) {
        // Its rest was for the queue the receiver never took.
        loads.remove(generation)?.let { hold -> if (enqueues[hold]?.untilLoaded == true) enqueues.remove(hold) }
        val previous = replaced.remove(generation) ?: return
        for (entry in replaced.entries) if (entry.value.held == generation) entry.setValue(previous)
        if (heldGeneration == generation) {
            server = previous.server
            queue = previous.items
            playingIndex = previous.playingIndex
            heldGeneration = previous.held
            for (entry in enqueues.values) entry.generation = queueGeneration
        }
        resumeEnqueues()
    }

    /** The part of [request] one PlayNow carries, the window holding its start, and the ids that come after it. */
    private fun firstWindow(request: ReceiverPlayRequest): Pair<ReceiverPlayRequest, List<String>> {
        if (request.items.size <= CastEngineConstants.MAX_QUEUE_ITEMS) return request to emptyList()
        val selected = (request.startIndex ?: 0).coerceIn(0, request.items.size - 1)
        val window = ReceiverProtocol.queueWindow(request.items, selected, CastEngineConstants.MAX_QUEUE_ITEMS)
        val end = selected - window.startIndex + window.items.size
        val first = request.copy(items = window.items, startIndex = window.startIndex.takeIf { it > 0 })
        return first to request.items.drop(end).mapNotNull { it.id }
    }

    // The item again where it is, with the tracks it plays.
    override fun reloadCurrentItem() = runOnMain { reloadCurrent() }

    /**
     * The item again where it is, under [server]: how a quality change applies the envelope's new cap. A
     * subtitle the receiver did not load (one the server just downloaded) goes with it, checked at once, and with it
     * the audio the receiver plays under the index the server gives it now.
     */
    override fun reloadCurrentItem(
        server: ReceiverServer,
        subtitleStreamIndex: Int?,
        audioStreamIndex: Int?,
        onResult: (CastLoadResult) -> Unit,
    ) = runOnMain {
        if (reload != null || pendingLoad != null || receiverStarting()) {
            val queued = queuedReload
            queuedReload = if (subtitleStreamIndex == null) {
                // The last quality asked goes, a subtitle waiting with it.
                queued?.onResult?.invoke(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded))
                QueuedReload(server, onResult, namesCap = true, subtitle = queued?.subtitle)
            } else {
                queued?.subtitle?.settle(ReceiverLoadOutcome.Superseded)
                QueuedReload(
                    queued?.server ?: server,
                    queued?.onResult ?: {},
                    namesCap = queued?.namesCap ?: false,
                    subtitle = queuedSubtitle(subtitleStreamIndex, audioStreamIndex, onResult),
                )
            }
            return@runOnMain
        }
        if (subtitleStreamIndex == null) {
            reloadCurrent(onResult, claimCap(server))
            return@runOnMain
        }
        // A subtitle reload names no cap: the TV keeps the one the last load or reload named.
        this.server = server.copy(maxBitrate = server.maxBitrate ?: this.server.maxBitrate)
        reloadWithSubtitle(subtitleStreamIndex, audioStreamIndex, onResult)
    }

    // The caller waits on it, the subtitle sheet showing its download in progress: a receiver that does not play within
    // a load's time answers it, a quality waiting with it left to go.
    private fun queuedSubtitle(index: Int, audio: Int?, onResult: (CastLoadResult) -> Unit): QueuedSubtitle {
        val subtitle = QueuedSubtitle(index, audio, ours?.itemId, onResult)
        subtitle.cancelTimer = schedule(CastEngineConstants.LOAD_TIMEOUT_MS) {
            val queued = queuedReload?.takeIf { it.subtitle === subtitle } ?: return@schedule
            queuedReload = if (queued.namesCap) QueuedReload(queued.server, queued.onResult, namesCap = true) else null
            subtitle.settle(ReceiverLoadOutcome.TimedOut)
        }
        return subtitle
    }

    // The item again where it is with a subtitle the receiver did not load, checked at once. The server numbered its
    // streams again with that file first: [audio] is the receiver's track under its new index, checked at once too.
    private fun reloadWithSubtitle(
        index: Int,
        audio: Int?,
        onResult: (CastLoadResult) -> Unit,
        giveCapBack: () -> Unit = {},
    ) {
        val data = loadedItem() ?: run {
            giveCapBack()
            return onResult(CastLoadResult.NotSent(NOTHING_LOADED_ERROR))
        }
        val previous = chosenSubtitle
        val previousAudio = chosenAudio
        // The reload's play session would drop a pick waiting for the receiver: this subtitle is the one asked.
        subtitleOnceLoaded = null
        chosenSubtitle = index
        if (audio != null) chosenAudio = audio
        updateTracks()
        playAgain(data, currentAudio.takeIf { it >= 0 }, index, onResult, releaseCap = giveCapBack) {
            giveCapBack()
            if (chosenSubtitle == index) chosenSubtitle = previous
            if (audio != null && chosenAudio == audio) chosenAudio = previousAudio
        }
    }

    private fun reloadCurrent(onResult: (CastLoadResult) -> Unit = {}, giveCapBack: () -> Unit = {}) {
        val data = loadedItem() ?: run {
            giveCapBack()
            return onResult(CastLoadResult.NotSent(NOTHING_LOADED_ERROR))
        }
        // A subtitle waiting for the receiver to play goes with the reload, the new stream loads it.
        val waiting = subtitleOnceLoaded
        subtitleOnceLoaded = null
        playAgain(data, currentAudio.takeIf { it >= 0 }, waiting?.index ?: currentSubtitle, onResult, releaseCap = giveCapBack) {
            giveCapBack()
            if (waiting != null && chosenSubtitle == waiting.index) chosenSubtitle = waiting.previous
        }
    }

    // [next] for a quality reload; what it returns puts the cap the receiver plays back, the account in use kept.
    private fun claimCap(next: ReceiverServer): () -> Unit {
        val playedCap = server.maxBitrate
        val owner = Any()
        capOwner = owner
        server = next
        return {
            if (capOwner === owner) {
                capOwner = null
                server = server.copy(maxBitrate = playedCap)
            }
        }
    }

    private fun afterStreamSettled() {
        if (queuedReload != null) schedule(0L) { sendQueuedReload() }
    }

    private fun sendQueuedReload() {
        val queued = queuedReload ?: return
        // Another one on its way since, or a stream not playing yet: the pick waits for a status past it.
        if (reload != null || pendingLoad != null || playerState == LOADING || receiverStarting()) return
        queuedReload = null
        var subtitle = queued.subtitle
        subtitle?.cancelTimer?.invoke()
        // The TV went on to another item, where that index names another track: only a quality goes.
        val loaded = loadedItem()
        if (subtitle != null && loaded != null && loaded.itemId != subtitle.itemId) {
            subtitle.settle(ReceiverLoadOutcome.Superseded)
            if (!queued.namesCap) return
            subtitle = null
        }
        val giveCapBack: () -> Unit
        if (queued.namesCap) {
            giveCapBack = claimCap(queued.server)
        } else {
            // A subtitle alone names no cap: the TV keeps the one the last load or reload named.
            server = queued.server.copy(maxBitrate = queued.server.maxBitrate ?: server.maxBitrate)
            giveCapBack = {}
        }
        if (subtitle == null) return reloadCurrent(queued.onResult, giveCapBack)
        val both: (CastLoadResult) -> Unit = { result ->
            queued.onResult(result)
            subtitle.onResult(result)
        }
        reloadWithSubtitle(subtitle.index, subtitle.audio, both, giveCapBack)
    }

    // A load or a detach drops the reload on its way: it settles as superseded, its undo left alone, as what replaces
    // it owns the tracks now. Its caller waits on it, a subtitle download before it says applied or failed.
    private fun dropReload() {
        val dropped = reload ?: return
        dropped.cancelTimer()
        reload = null
        dropped.onResult(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded))
    }

    private fun dropQueuedReload() {
        val queued = queuedReload ?: return
        queuedReload = null
        queued.onResult(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded))
        queued.subtitle?.settle(ReceiverLoadOutcome.Superseded)
    }

    // Transport

    override fun play() = runOnMain {
        val stopped = stoppedItem()
        if (stopped != null) playStopped(stopped) else media?.play()
    }

    override fun pause() = runOnMain { media?.pause() }

    override fun togglePause() = runOnMain {
        val stopped = stoppedItem()
        if (stopped != null) playStopped(stopped) else media?.togglePlayback()
    }

    // A stop from the TV leaves an idle status that still carries the media, with no media session
    // left to resume: the item plays again where it stopped, or from its start once it ended.
    private fun playStopped(data: ReceiverCustomData) {
        if (idleReason == FINISHED) {
            position = 0.0
            displacedPosition = 0.0
        }
        // Played again: what ended is not the end.
        cancelEndWait()
        playAgain(data, currentAudio.takeIf { it >= 0 }, currentSubtitle)
    }

    override fun seekTo(seconds: Double) = runOnMain { seekToPlace(seconds, null) }

    override fun seekToTracked(seconds: Double, exact: Boolean, requestId: Long) = runOnMain { seekToPlace(seconds, requestId) }

    // While the item sent shows and the TV plays the one before, a place is the sent one's: not sought in the other.
    // The start is the same in both.
    private fun seekToPlace(seconds: Double, requestId: Long?) =
        if (sentAwaitsStatus && seconds != 0.0) refuseSeek(requestId) else seek(seconds, requestId)

    override fun seekBy(seconds: Double) = runOnMain { seek(tvPosition + seconds, null) }

    private fun seek(seconds: Double, requestId: Long?) {
        // A load on its way replaces the item: a seek would reach the old one.
        if (pendingLoad != null) return refuseSeek(requestId)
        val port = media ?: return refuseSeek(requestId)
        val data = ours
        // Nothing loaded, stopped, or live: a Seek by reload would restart a stopped item.
        if (!hasMedia || playerState == IDLE || data?.canSeek == false) return refuseSeek(requestId)
        val target = if (tvDuration > 0) seconds.coerceIn(0.0, tvDuration) else seconds.coerceAtLeast(0.0)
        if (data == null || data.canClientSeek != false) {
            log("seek $target path=media")
            // The receiver's answer is the place now, not the target a reload started at.
            reloadStarting = false
            val sentAt = statusCount
            val generation = queueGeneration
            port.seek((target * 1000).roundToLong()) { succeeded ->
                when {
                    // A load went out meanwhile: the seek was the old item's.
                    generation != queueGeneration -> Unit
                    !succeeded -> delegate?.onPositionChanged(position, itemDuration, 0.0)
                    // The status that answered the seek came first: the position is the seek's already.
                    statusCount > sentAt -> requestId?.let { delegate?.onSeekCompleted(it, position, itemDuration, 0.0) }
                    else -> seekToComplete = requestId
                }
            }
            return
        }
        // The receiver cannot seek in this stream (transcoded music, live TV): Seek reloads it there.
        log("seek $target path=bus")
        startReload(target, requestId, data) { send("Seek", JSONObject().put("position", target), it) }
    }

    // The chrome waits for a tracked seek: one that goes nowhere answers where the engine is.
    private fun refuseSeek(requestId: Long?) {
        requestId?.let { delegate?.onSeekCompleted(it, position, itemDuration, 0.0) }
    }

    // The receiver plays at 1x: it takes no playback rate.
    override val canChangeSpeed = false

    override fun setSpeed(speed: Double) = Unit

    // The receiver announces no PLAYBACK_RATE: the chrome interpolates at 1x.
    override fun getSpeed(): Double = 1.0

    override fun setMute(muted: Boolean) = runOnMain { session?.setMute(muted) }

    // Chapters come from JS, and seekTo reaches them.
    override fun getChapters(): List<Map<String, Any>> = emptyList()

    // Tracks: the ids are Jellyfin MediaStream indexes, the menus come from JS.

    override fun getSubtitleTracks(): List<Map<String, Any>> = emptyList()

    override fun setSubtitleTrack(trackId: Int) = runOnMain { selectSubtitle(trackId) }

    override fun disableSubtitles() = runOnMain { selectSubtitle(-1) }

    override fun getCurrentSubtitleTrack(): Int = currentSubtitle

    // No receiver command takes a URL.
    override fun addSubtitleFile(url: String, select: Boolean) = Unit

    override fun getAudioTracks(): List<Map<String, Any>> = emptyList()

    override fun setAudioTrack(trackId: Int) = runOnMain {
        val data = loadedItem() ?: return@runOnMain
        val previous = chosenAudio
        chosenAudio = trackId
        updateTracks()
        val undo = { if (chosenAudio == trackId) chosenAudio = previous }
        // The new play session plays what its own load named: a subtitle picked while the receiver starts would be
        // lost with the session this change ends, so the item plays again with both.
        val waiting = subtitleOnceLoaded
        if (waiting != null) {
            subtitleOnceLoaded = null
            playAgain(data, trackId, waiting.index, undo = {
                undo()
                if (chosenSubtitle == waiting.index) chosenSubtitle = waiting.previous
            })
            return@runOnMain
        }
        // The receiver always reloads for an audio change, under a new play session.
        startReload(tvPosition, null, data, undo = undo) {
            send("SetAudioStreamIndex", JSONObject().put("index", trackId), it)
        }
    }

    override fun getCurrentAudioTrack(): Int = currentAudio

    private fun selectSubtitle(index: Int) {
        val data = loadedItem() ?: return
        // A later pick while the receiver still loads replaces the one waiting; a failure goes back to before both.
        val waiting = subtitleOnceLoaded
        val previous = if (waiting != null) waiting.previous else chosenSubtitle
        chosenSubtitle = index
        updateTracks()
        if (receiverStarting()) {
            subtitleOnceLoaded = SubtitleOnceLoaded(index, previous)
            notifyState()
            return
        }
        subtitleOnceLoaded = null
        sendSubtitle(data, index, previous)
    }

    private fun sendSubtitle(data: ReceiverCustomData, index: Int, previous: Int?) {
        val undo = { if (chosenSubtitle == index) chosenSubtitle = previous }
        if (index >= 0 && media?.status?.hasTextTracks != true) {
            // No text track loaded, or no status to tell: the receiver would name the index in its
            // reports and show nothing, so the item plays again where it is with that subtitle.
            playAgain(data, currentAudio.takeIf { it >= 0 }, index, undo = undo)
            return
        }
        awaitSubtitleReport(index)
        notifyState()
        send("SetSubtitleStreamIndex", JSONObject().put("index", index)) { error ->
            if (subtitleAsked?.index == index) endSubtitleAsk()
            undo()
            updateTracks()
            notifyState()
            delegate?.onError(error)
        }
    }

    private fun awaitSubtitleReport(index: Int) {
        endSubtitleAsk()
        val asked = SubtitleAsked(index)
        subtitleAsked = asked
        timeSubtitleAsk()
    }

    // Only a TV that plays reports again: paused or stalled, the last report heard can be the one its own mute sent
    // before it took the subtitle, so the wait starts over once it plays.
    private fun timeSubtitleAsk() {
        val asked = subtitleAsked ?: return
        asked.cancelTimer()
        if (playerState != PLAYING) return
        asked.cancelTimer = schedule(CastEngineConstants.SUBTITLE_REPORT_WAIT_MS) {
            if (subtitleAsked !== asked) return@schedule
            subtitleAsked = null
            if (asked.heardAnother) {
                chosenSubtitle = asked.latest
                updateTracks()
                notifyState()
            }
        }
    }

    private fun endSubtitleAsk() {
        subtitleAsked?.cancelTimer?.invoke()
        subtitleAsked = null
    }

    private fun hearSubtitle(reported: Int?) {
        val asked = subtitleAsked
        when {
            asked == null -> chosenSubtitle = reported
            (reported ?: -1) == asked.index -> endSubtitleAsk()
            else -> {
                asked.heardAnother = true
                asked.latest = reported
            }
        }
    }

    // PlayNow replaces the receiver's queue: the one this engine cast goes again from the item the
    // receiver plays, in the window that fits one message, or that item alone when the queue is
    // someone else's.
    private fun playAgain(
        data: ReceiverCustomData,
        audio: Int?,
        subtitle: Int?,
        onResult: (CastLoadResult) -> Unit = {},
        releaseCap: () -> Unit = {},
        undo: () -> Unit = {},
    ) {
        val index = if (queue.getOrNull(playingIndex)?.id == data.itemId) playingIndex else queue.indexOfFirst { it.id == data.itemId }
        // The windows of the enqueues on their way go out before this PlayNow, which drops them: they
        // go again after the queue, as does the tail of a replay before this one.
        // Those a load on its way holds were for the queue it replaced.
        val unsent = if (index >= 0) enqueues.filterKeys { !isHeldByALoad(it) }.values.flatMap { it.taken + it.windows.flatten() } else emptyList()
        val items = if (index >= 0) queue + unsent.map { ReceiverItem(id = it) } else listOf(ReceiverItem(id = data.itemId))
        val window = ReceiverProtocol.queueWindow(items, index.coerceAtLeast(0), CastEngineConstants.MAX_QUEUE_ITEMS)
        // A start offset the receiver reported can put the position past what ticks hold.
        val ticks = tvPosition * ReceiverProtocol.TICKS_PER_SECOND
        if (!(ticks >= Long.MIN_VALUE.toDouble() && ticks < Long.MAX_VALUE.toDouble())) {
            undo()
            updateTracks()
            delegate?.onError(POSITION_ERROR)
            return
        }
        val request = ReceiverPlayRequest(
            items = window.items,
            startIndex = window.startIndex.takeIf { it > 0 },
            startPositionTicks = ticks.roundToLong(),
            mediaSourceId = data.mediaSourceId,
            audioStreamIndex = audio,
            subtitleStreamIndex = subtitle,
            liveStreamId = data.liveStreamId,
        )
        // Once the receiver took it, the window is its whole queue: the engine's queue is that window,
        // and the items after it go again a window at a time.
        val generation = queueGeneration
        val tail = if (index < 0) emptyList() else items.drop(index - window.startIndex + window.items.size).mapNotNull { it.id }
        // Until the channel settles this PlayNow, it holds the enqueues on their way, their windows being its own.
        val replay = ++enqueueCount
        if (index >= 0) replays += replay
        // This PlayNow replaces the one on its way whole, its cap with it: a quality pick that one claimed goes back. A
        // Seek or a track message leaves that PlayNow to the receiver, under its cap.
        reload?.releaseCap?.invoke()
        startReload(tvPosition, null, data, undo, onResult, releaseCap) { failed ->
            val refused = { error: String ->
                // Refused: the receiver keeps the windows taken before it, and the enqueues go on.
                if (replays.remove(replay)) resumeEnqueues()
                failed(error)
            }
            sendMessage("PlayNow", ReceiverProtocol.playNow(server, request), refused) {
                if (index < 0) {
                    // That item alone is the receiver's queue: a list sent before it is gone, its rest with it.
                    enqueues.filterValues { it.untilLoaded }.keys.filter { it < replay }.forEach { dropRest(it) }
                    return@sendMessage
                }
                if (generation != queueGeneration || replay !in replays) return@sendMessage
                // Taken: the receiver's queue is this window, an older replay is past, and the enqueues asked
                // before this one go in its tail, itself held while a newer replay is on its way.
                replays.removeAll { it <= replay }
                enqueues.keys.removeAll { it < replay }
                queue = window.items
                playingIndex = window.startIndex
                enqueues[replay] = Enqueue(generation, boundSessionId, tail.chunked(CastEngineConstants.MAX_QUEUE_ITEMS), waiting = true)
                resumeEnqueues()
            }
        }
    }

    // Local-only processing: the receiver has no such controls.
    override fun setAudioDelay(seconds: Double) = Unit

    override fun setVolumeBoost(percent: Int) = Unit

    override fun setDialogueBoost(enabled: Boolean) = Unit

    override fun setMonoDownmix(enabled: Boolean) = Unit

    // State snapshots

    override val isPausedState: Boolean
        get() = playerState == PAUSED || playerState == IDLE || playerState == UNKNOWN

    override val currentPosition: Double
        get() = position

    override val duration: Double
        get() = itemDuration

    // No Cast on TV.
    override val isTv: Boolean = false

    override val currentItemId: String?
        get() = ours?.itemId

    override val foreign: Boolean
        get() = hasMedia && ours?.itemId == null
    override val mediaTitle: String?
        get() = title
    override val mediaImageUrl: String?
        get() = imageUrl
    override val playMethod: String?
        get() = ours?.playMethod

    // Read on the main thread, where the callbacks that change these run.
    override val phase: RemotePhase
        get() = ReceiverProtocol.phase(
            hasMedia = hasMedia,
            playerState = playerState,
            idleReason = idleReason ?: NO_IDLE_REASON,
            loadPending = pendingLoad != null || reload != null || pendingSkip != null,
            waitingForNext = endWait != null,
            hasQueue = queue.isNotEmpty(),
        )

    override val stopRequested: Boolean
        get() = receiverStopped() && stopWaitStarted && stopHold == null

    private fun receiverStopped() = (phase == RemotePhase.STOPPED || phase == RemotePhase.NONE) && idleReason == CANCELLED

    override val afterFailedLoad: Boolean
        get() = failedLoadLeft

    override val reconnecting: Boolean
        get() = suspended

    // One entry per queued item, so [playingIndex] addresses it: an item without an id stays as "".
    override val queueItemIds: List<String>
        get() = queue.map { it.id.orEmpty() }

    // The queue lives on the receiver, which the sender does not see; it announces no QUEUE_NEXT, so
    // the bus carries these.

    override fun skipToNext() = runOnMain {
        loadedItem()?.let { skip("NextTrack", it) }
    }

    // The receiver never goes back to the start of the item it plays: past the chrome's threshold,
    // the engine seeks there instead, when the item can seek.
    override fun skipToPrevious() = runOnMain {
        val data = loadedItem() ?: return@runOnMain
        if (tvPosition > PlayerConstants.CHAPTER_RESTART_THRESHOLD_SEC && data.canSeek != false) {
            seek(0.0, null)
        } else {
            skip("PreviousTrack", data)
        }
    }

    private fun skip(command: String, from: ReceiverCustomData) {
        endSkip()
        val skip = PendingSkip(from.itemId, from.playSessionId)
        pendingSkip = skip
        skip.cancelTimer = schedule(CastEngineConstants.LOAD_TIMEOUT_MS) {
            if (pendingSkip === skip) {
                pendingSkip = null
                notifyState()
            }
        }
        // A load on its way from now: said as it goes, not at the receiver's next status.
        notifyState()
        send(command, JSONObject()) { error ->
            if (pendingSkip === skip) {
                endSkip()
                notifyState()
            }
            delegate?.onError(error)
        }
    }

    private fun endSkip() {
        pendingSkip?.cancelTimer?.invoke()
        pendingSkip = null
    }

    // A Cast message holds 64 KB: the items go a window at a time, once the windows asked before them went.
    override fun enqueue(itemIds: List<String>) = runOnMain {
        if (session == null) return@runOnMain
        val id = ++enqueueCount
        enqueues[id] = Enqueue(queueGeneration, boundSessionId, itemIds.chunked(CastEngineConstants.MAX_QUEUE_ITEMS), waiting = true)
        resumeEnqueues()
    }

    // Each window once the channel took the one before: the queue then holds them in the order the
    // receiver does, a window refused ends the enqueue with no gap, and so does the end of the binding
    // it was sent on: the rest was for that receiver.
    // A replay holds it: a window taken waits for the replay, which carries the rest once the receiver
    // takes it, and lets the enqueue go on otherwise. A load holds it the same way: taken, its PlayNow
    // replaced the queue the rest was for, and the enqueue ends.
    private fun sendWindow(id: Long) {
        val entry = enqueues[id] ?: return
        val window = entry.windows.firstOrNull()
        if (window == null) {
            enqueues.remove(id)
            resumeEnqueues()
            return
        }
        sendMessage(
            "PlayLast",
            ReceiverProtocol.playLast(server, window),
            failed = {
                // Ended meanwhile: a taken replay sent it again, or a load or the binding's end dropped what it was for.
                if (enqueues[id] !== entry) return@sendMessage
                if (isHeld(id)) {
                    // The replay or the load settles it: taken, the window went again or its queue was replaced;
                    // refused, the enqueue ends on this error.
                    entry.error = it
                    entry.waiting = true
                } else {
                    enqueues.remove(id)
                    delegate?.onError(it)
                    resumeEnqueues()
                }
            },
            sent = {
                if (enqueues[id] !== entry) return@sendMessage
                if (!isCurrent(entry) && !isHeld(id)) {
                    enqueues.remove(id)
                    resumeEnqueues()
                    return@sendMessage
                }
                entry.windows = entry.windows.drop(1)
                if (isHeld(id)) {
                    entry.waiting = true
                    entry.taken = window
                } else {
                    queue = queue + window.map { ReceiverItem(id = it) }
                    notifyState()
                    sendWindow(id)
                }
            },
        )
    }

    // One enqueue at a time, in the order asked, so the receiver queues them in that order: the first one
    // goes on once nothing holds it, from the window taken meanwhile, and after a replay on its way, whose
    // tail goes before it.
    private fun resumeEnqueues() {
        for ((id, entry) in enqueues.entries.toList()) {
            if (!entry.waiting || isHeld(id) || replays.any { it < id }) return
            if (entry.error != null || !isCurrent(entry)) {
                enqueues.remove(id)
                entry.error?.let { delegate?.onError(it) }
                continue
            }
            if (entry.untilLoaded) return
            queue = queue + entry.taken.map { ReceiverItem(id = it) }
            entry.waiting = false
            entry.taken = emptyList()
            sendWindow(id)
            return
        }
    }

    // The receiver took the load: its rest goes, then what was enqueued since.
    private fun releaseRest(hold: Long) {
        enqueues[hold]?.untilLoaded = false
        resumeEnqueues()
    }

    // The load played nothing: its rest goes nowhere, and what was enqueued since goes on.
    private fun dropRest(hold: Long) {
        if (enqueues[hold]?.untilLoaded == true) enqueues.remove(hold)
        resumeEnqueues()
    }

    private fun isHeld(id: Long) = replays.any { it > id } || isHeldByALoad(id)

    private fun isHeldByALoad(id: Long) = loads.values.any { it > id }

    private fun isCurrent(entry: Enqueue) = entry.generation == queueGeneration && session != null && boundSessionId == entry.binding

    override val targetVolume: Double?
        get() = volume

    override fun setTargetVolume(level: Double) = runOnMain { session?.setVolume(level.coerceIn(0.0, 1.0)) }

    // What the receiver reports

    private fun onStatus(port: CastMediaPort) {
        statusCount += 1
        val status = port.status
        if (status == null || !status.hasMedia) {
            val finished = status?.playerState == IDLE && status.idleReason == FINISHED
            if (finished && !(playerState == IDLE && idleReason == FINISHED)) armEndWait()
            clearMedia(status?.playerState ?: IDLE)
            idleReason = status?.idleReason
            notifyState()
            // Nothing loaded: a pick waiting for the stream is answered now (nothing sent), no status would. One
            // waiting for a reload on its way keeps waiting.
            sendQueuedReload()
            return
        }
        val data = status.customData?.let(ReceiverProtocol::parseCustomData)
        // The skip's load reported: what follows is the TV's own.
        pendingSkip?.let { skip ->
            if (data?.itemId != skip.fromItemId || data?.playSessionId != skip.fromPlaySession) endSkip()
        }
        // The receiver moved to another item (a skip, the queue going on, another sender): a reload of
        // the old one never settles on its statuses, and held the position for thirty seconds.
        reload?.let { pending ->
            if (data?.itemId != null && data.itemId != pending.itemId) settleReload(pending, ReceiverLoadOutcome.Superseded, recompute = false, publish = false)
        }
        // Until a load settles, its start is the place: a status of what played before is not the queue moving.
        // A new play session after an end is the queue going on, to the next copy of an item queued twice.
        val wentOn = endWait != null && data?.playSessionId != null && data.playSessionId != playSessionId
        if (pendingLoad == null) followQueue(data?.itemId, wentOn)
        // Settled at the end, once this status is the engine's: the host acts on the result from it.
        val loaded = pendingLoad?.let { load -> load.tracker.onMediaStatus(data, status.playerState)?.let { load to it } }
        val lateLoaded = enqueues.filterValues { it.lateLoad?.onMediaStatus(data, status.playerState) == ReceiverLoadOutcome.Loaded }.keys
        val settled = reload?.let { pending -> pending.tracker.onMediaStatus(data, status.playerState)?.let { pending to it } }
        settled?.let { (pending, outcome) -> settleReload(pending, outcome, recompute = false, publish = false) }
        data?.playSessionId?.let { playSession ->
            val ownLoad = loaded?.second == ReceiverLoadOutcome.Loaded || settled?.second == ReceiverLoadOutcome.Loaded
            val ownQueueWentOn = wentOn && ownPlaySession != null && finishedPlaySession == ownPlaySession &&
                queue.getOrNull(playingIndex)?.id == data.itemId
            if (ownLoad || ownQueueWentOn) ownPlaySession = playSession
        }
        val newPlaySession = data?.playSessionId != playSessionId
        if (newPlaySession) {
            playSessionId = data?.playSessionId
            chosenAudio = null
            chosenSubtitle = null
            // That session plays what its own load named.
            subtitleOnceLoaded = null
            endSubtitleAsk()
            sessionPlayed = false
            reloadStarting = false
            // The next item: what ended was not the end.
            if (data?.playSessionId != null) cancelEndWait()
        }
        if (settled?.second == ReceiverLoadOutcome.Loaded) reloadStarting = true
        if (status.playerState == PLAYING || status.playerState == PAUSED) {
            sessionPlayed = true
            reloadStarting = false
        }
        ours = data
        hasMedia = true
        sentAwaitsStatus = false
        title = status.title
        imageUrl = status.imageUrl
        itemDuration = durationOf(data, status.streamDurationMs)
        updateTracks()
        if (!holdsPosition(status.playerState)) {
            position = ReceiverProtocol.positionInItem(port.approximatePositionMs / 1000.0, data ?: ReceiverCustomData())
        }
        if (newPlaySession || status.playerState != playerState) {
            val reason = if (status.playerState == IDLE) " ${status.idleReason}" else ""
            log("status ${status.playerState}$reason playSession=${data?.playSessionId} playMethod=${data?.playMethod} canClientSeek=${data?.canClientSeek}")
        }
        reportState(status.playerState, status.idleReason, data)
        // A load on its way carries the envelope of its own server: the reclaim waits for it to settle.
        if (reclaimPending && pendingLoad == null && data?.playSessionId != null && data.playSessionId == ownPlaySession) {
            reclaimPending = false
            val binding = boundSessionId
            // Not taken: nothing was reclaimed, and the next status of that playback tries again.
            send("SetVolume", JSONObject()) { if (session != null && boundSessionId == binding) reclaimPending = true }
        }
        delegate?.onPositionChanged(position, itemDuration, 0.0)
        val completed = settled?.takeIf { it.second == ReceiverLoadOutcome.Loaded }?.first?.requestId ?: seekToComplete
        seekToComplete = null
        completed?.let { delegate?.onSeekCompleted(it, position, itemDuration, 0.0) }
        loaded?.let { (load, outcome) -> settleLoad(load, outcome) }
        lateLoaded.forEach { releaseRest(it) }
        // A reload that goes now takes the subtitle waiting with it.
        sendQueuedReload()
        subtitleOnceLoaded?.takeIf { !receiverStarting() }?.let { waiting ->
            subtitleOnceLoaded = null
            // Stopped, or replaced by a load on its way: nothing takes the command.
            loadedItem()?.let { item -> sendSubtitle(item, waiting.index, waiting.previous) }
        }
        notifyState()
    }

    // The position stays on its target through a reload until the receiver plays its stream, and where it was on
    // an idle status: the SDK reports the stream at 0 once the receiver stopped (Task 14, run 12), and the status
    // that interrupts a stream for another of the same item carries the old customData with the new stream's time.
    private fun holdsPosition(state: String) = reload != null || reloadStarting || state == IDLE

    // The receiver starts the stream of its play session: loading, or buffering before it has played.
    private fun receiverStarting() = hasMedia && playerState != IDLE && (playerState == LOADING || !sessionPlayed)

    private fun onTick(positionMs: Long) {
        if (!hasMedia) return
        // A load on its way, or one with no status since: the media still there is the item before, the position stays
        // where the load was sent.
        if (!holdsPosition(playerState)) {
            val played = ReceiverProtocol.positionInItem(positionMs / 1000.0, ours ?: ReceiverCustomData())
            if (sentAwaitsStatus) displacedPosition = played else if (pendingLoad == null) position = played
        }
        delegate?.onPositionChanged(position, itemDuration, 0.0)
    }

    private fun onBusMessage(message: ReceiverMessage) {
        playStateOf(message)?.let { state ->
            if (state.has("AudioStreamIndex")) chosenAudio = intOrNull(state.opt("AudioStreamIndex"))
            // While a pick waits, the receiver still reports the subtitle its load named, and during a reload the one of
            // the stream it replaces.
            if (state.has("SubtitleStreamIndex") && subtitleOnceLoaded == null && reload == null) {
                hearSubtitle(intOrNull(state.opt("SubtitleStreamIndex")))
            }
            updateTracks()
            notifyState()
        }
        val error = ReceiverProtocol.loadErrorOf(message) ?: return
        // A late list the receiver refuses plays nothing. A load on its way makes no doubt of it: taken, it drops that rest.
        enqueues.filterValues { it.lateLoad?.onMessage(message) != null }.keys.forEach { dropRest(it) }
        pendingLoad?.let { load ->
            load.tracker.onMessage(message)?.let { outcome ->
                settleLoad(load, outcome)
                return
            }
        }
        reload?.let { pending ->
            pending.tracker.onMessage(message)?.let { outcome ->
                settleReload(pending, outcome, recompute = true)
                return
            }
        }
        // The receiver reports each failure once: an error that follows another is a failure of its own.
        delegate?.onError(error.wireName)
    }

    private fun clearMedia(state: String) {
        hasMedia = false
        ours = null
        title = null
        imageUrl = null
        playerState = state
        playSessionId = null
        chosenAudio = null
        chosenSubtitle = null
        subtitleOnceLoaded = null
        endSubtitleAsk()
        sessionPlayed = false
        reloadStarting = false
        updateTracks()
        setPause(true)
        setLoading(awaitingReceiver())
    }

    private fun reportState(state: String, reason: String, data: ReceiverCustomData?) {
        val wasError = playerState == IDLE && idleReason == ERROR
        val wasFinished = playerState == IDLE && idleReason == FINISHED
        val changed = playerState != state
        playerState = state
        idleReason = reason
        if (changed) timeSubtitleAsk()
        // The TV plays or loads something again: what it shows is no longer what a failed load left.
        if (state != IDLE) failedLoadLeft = false
        when (state) {
            PLAYING -> {
                setPause(false)
                setLoading(awaitingReceiver())
            }
            PAUSED -> {
                setPause(true)
                setLoading(awaitingReceiver())
            }
            BUFFERING, LOADING -> setLoading(true)
            IDLE -> {
                setPause(true)
                when (reason) {
                    ERROR -> if (!wasError) delegate?.onError(PLAYBACK_ERROR)
                    FINISHED -> if (!wasFinished) armEndWait()
                }
                // A stream change for the same item: a new play session follows. Any other idle is a stop.
                setLoading(reason == INTERRUPTED || awaitingReceiver())
            }
        }
        val playSession = data?.playSessionId
        if (data?.canSeek == true && playSession != null && playSession != readyToSeekFor) {
            readyToSeekFor = playSession
            delegate?.onReadyToSeek()
        }
    }

    private fun awaitingReceiver() = reload != null || pendingLoad != null || suspended

    private fun isBuffering() = playerState == BUFFERING || playerState == LOADING || awaitingReceiver()

    // After the last item of the queue this engine cast the receiver fetches nothing: the end comes on
    // the next turn, once this status is the engine's, not a spinner fifteen seconds later.
    private fun armEndWait() {
        cancelEndWait()
        finishedPlaySession = playSessionId
        val lastOfOurQueue = castQueueEndsHere()
        log(if (lastOfOurQueue) "idle finished, end of the queue" else "idle finished, waiting for the next item")
        endWait = schedule(if (lastOfOurQueue) 0L else CastEngineConstants.NEXT_ITEM_WAIT_MS) {
            endWait = null
            delegate?.onPlaybackEnded()
            notifyState()
        }
    }

    private fun cancelEndWait() {
        endWait?.invoke()
        endWait = null
    }

    private fun settleLoad(load: PendingLoad, outcome: ReceiverLoadOutcome) {
        log("load settled ${outcome.wireName}")
        load.cancelTimer()
        if (pendingLoad === load) pendingLoad = null
        // Refused or never started: the stop or the end the TV still shows is from before the send (an item it held).
        if (outcome is ReceiverLoadOutcome.Failed || outcome == ReceiverLoadOutcome.TimedOut) failedLoadLeft = true
        setLoading(isBuffering())
        notifyState()
        load.onResult(CastLoadResult.Settled(outcome))
        afterStreamSettled()
    }

    private fun setPause(paused: Boolean) {
        if (paused == reportedPause) return
        reportedPause = paused
        delegate?.onPauseChanged(paused)
    }

    private fun setLoading(loading: Boolean) {
        if (loading == reportedLoading) return
        reportedLoading = loading
        delegate?.onLoadingChanged(loading)
    }

    // Reloads

    private fun startReload(
        target: Double,
        requestId: Long?,
        data: ReceiverCustomData,
        undo: () -> Unit = {},
        onResult: (CastLoadResult) -> Unit = {},
        releaseCap: () -> Unit = {},
        send: (failed: (String) -> Unit) -> Unit,
    ) {
        val previous = reload
        previous?.cancelTimer?.invoke()
        // Replaced before the receiver answered: that request did not settle on its own.
        previous?.onResult?.invoke(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded))
        // A reload the receiver has not answered: when this one fails, what that one chose goes too.
        val undoAll = if (previous == null) undo else ({ undo(); previous.undo() })
        val tracker = ReceiverLoadTracker(ReceiverPlayRequest(items = listOf(ReceiverItem(id = data.itemId))), data.playSessionId)
        val cancelTimer = schedule(CastEngineConstants.LOAD_TIMEOUT_MS) {
            reload?.takeIf { it.tracker === tracker }?.let { pending -> pending.tracker.timeOut()?.let { settleReload(pending, it, recompute = true) } }
        }
        reload = Reload(tracker, target, requestId, cancelTimer, undoAll, data.itemId, onResult, releaseCap)
        failedLoadLeft = false
        endSubtitleAsk()
        // The TV's item is the one shown again.
        itemDuration = tvDuration
        sentAwaitsStatus = false
        position = target
        setLoading(true)
        notifyState()
        delegate?.onPositionChanged(position, itemDuration, 0.0)
        send { error ->
            // Never sent: nothing will reload, so the position goes back to what the receiver reports.
            reload?.takeIf { it.tracker === tracker }?.let { pending ->
                pending.cancelTimer()
                reload = null
                pending.undo()
                updateTracks()
                notifyState()
                delegate?.onError(error)
                pending.onResult(CastLoadResult.NotSent(error))
                recomputePosition()
                afterStreamSettled()
            }
        }
    }

    // Inside a status, `publish` is false: the state goes out once that status is the engine's. Published before, it
    // held the old stream's state with no reload on its way, a stop when the receiver ended that stream as cancelled,
    // and the remote player closed on a quality change (bench, 09/12).
    private fun settleReload(pending: Reload, outcome: ReceiverLoadOutcome, recompute: Boolean, publish: Boolean = true) {
        log("reload settled ${outcome.wireName}")
        pending.cancelTimer()
        reload = null
        if (outcome is ReceiverLoadOutcome.Failed || outcome == ReceiverLoadOutcome.TimedOut) {
            // Nothing reloaded: the tracks go back to what the receiver plays.
            pending.undo()
            updateTracks()
        }
        when (outcome) {
            is ReceiverLoadOutcome.Failed -> delegate?.onError(outcome.error.wireName)
            ReceiverLoadOutcome.TimedOut -> delegate?.onError(outcome.wireName)
            ReceiverLoadOutcome.Loaded, ReceiverLoadOutcome.Superseded -> Unit
        }
        if (recompute) recomputePosition()
        if (publish) notifyState()
        pending.onResult(CastLoadResult.Settled(outcome))
        afterStreamSettled()
    }

    // Outside a status: back to the formula of the last one, with the media channel's own estimate.
    // Stopped, the SDK reports the stream at 0: the position stays where the item stopped.
    private fun recomputePosition() {
        val port = media
        if (port == null || !hasMedia || playerState == IDLE) {
            setLoading(isBuffering())
            return
        }
        position = ReceiverProtocol.positionInItem(port.approximatePositionMs / 1000.0, ours ?: ReceiverCustomData())
        setLoading(isBuffering())
        delegate?.onPositionChanged(position, itemDuration, 0.0)
    }

    // Sending, never logged: every message carries the access token.

    private fun send(command: String, options: JSONObject, failed: (String) -> Unit = {}) =
        sendMessage(command, ReceiverProtocol.message(command, server, options), failed)

    private fun sendMessage(command: String, message: JSONObject, failed: (String) -> Unit = {}, sent: () -> Unit = {}) {
        log("send $command")
        hub.send(ReceiverProtocol.NAMESPACE, message.toString()) { error ->
            if (error == null) {
                sent()
                return@send
            }
            log("$command not sent: $error")
            failed(error)
        }
    }

    // Helpers

    // Our item, loaded and not stopped: the receiver's commands need one (spec §4).
    // A load on its way replaces it: a command would act on the old item.
    private fun loadedItem(): ReceiverCustomData? = ours?.takeIf { hasMedia && playerState != IDLE && it.itemId != null && pendingLoad == null }

    // Our item, stopped with its media still in the status, and nothing on its way to replace it.
    private fun stoppedItem(): ReceiverCustomData? = ours?.takeIf {
        hasMedia && playerState == IDLE && idleReason != INTERRUPTED && it.itemId != null && !awaitingReceiver() && !nextItemComing()
    }

    // A finished item the receiver goes on from: the queue this engine cast has one after it, which the
    // receiver fetches while the end waits. Play then would race it with the finished item.
    private fun nextItemComing() = endWait != null && playingIndex in 0 until queue.size - 1

    // The receiver unfolds a lone typed episode into its series: that queue goes on past its one item.
    private fun castQueueEndsHere() =
        playingIndex >= 0 && playingIndex == queue.lastIndex && !(queue.size == 1 && queue[0].type == "Episode")

    // The receiver names the item it plays, not which copy of one queued twice: the copy where the
    // engine is in the queue, else the one after it (the queue went on), else the one before (it went
    // back), else the first. After an end the queue went on: the one after it comes first.
    private fun followQueue(itemId: String?, wentOn: Boolean) {
        if (itemId == null) return
        val near = if (wentOn) listOf(playingIndex + 1, playingIndex, playingIndex - 1) else listOf(playingIndex, playingIndex + 1, playingIndex - 1)
        playingIndex = near.firstOrNull { queue.getOrNull(it)?.id == itemId } ?: queue.indexOfFirst { it.id == itemId }
    }

    private fun notifyState() {
        holdStop()
        val state = HeardState(
            phase, suspended, ours?.itemId, queueItemIds, playingIndex, currentAudio, currentSubtitle, foreign, title, imageUrl,
            ours?.playMethod, stopRequested,
        )
        if (state == heardState) return
        heardState = state
        onStateChanged?.invoke()
    }

    // Before the state goes out: the first state that shows a stop starts its wait, one that shows none ends it.
    private fun holdStop() {
        if (!receiverStopped()) {
            endStopHold()
            return
        }
        if (stopWaitStarted) return
        stopWaitStarted = true
        stopHold = schedule(CastEngineConstants.STOP_HOLD_MS) {
            stopHold = null
            notifyState()
        }
    }

    private fun endStopHold() {
        stopHold?.invoke()
        stopHold = null
        stopWaitStarted = false
    }

    private fun updateTracks() {
        val data = ours
        currentAudio = if (data == null) -1 else chosenAudio ?: data.audioStreamIndex ?: -1
        currentSubtitle = if (data == null) -1 else chosenSubtitle ?: data.subtitleStreamIndex ?: -1
    }

    private fun durationOf(data: ReceiverCustomData?, streamDurationMs: Long): Double {
        val runtimeTicks = data?.runtimeTicks ?: 0L
        return when {
            runtimeTicks > 0 -> runtimeTicks.toDouble() / ReceiverProtocol.TICKS_PER_SECOND
            streamDurationMs > 0 -> streamDurationMs / 1000.0
            else -> 0.0
        }
    }

    // The reporting messages carry data.PlayState, as an object or as the JSON text of one.
    private fun playStateOf(message: ReceiverMessage): JSONObject? {
        val json = (message as? ReceiverMessage.Parsed)?.json ?: return null
        val data = when (val value = json.opt("data")) {
            is JSONObject -> value
            is String -> runCatching { JSONObject(value) }.getOrNull()
            else -> null
        }
        return data?.optJSONObject("PlayState")
    }

    private fun intOrNull(value: Any?): Int? = (value as? Number)?.toInt()

    companion object {
        const val NO_SESSION_ERROR = "No connected Cast session"
        const val NOTHING_LOADED_ERROR = "The receiver has no item of ours loaded to play again"
        const val URL_LOAD_ERROR = "The Cast engine plays Jellyfin items, not URLs"
        const val PLAYBACK_ERROR = "The receiver stopped on a playback error"
        const val SESSION_REPLACED_ERROR = "The Cast session was replaced"
        const val POSITION_ERROR = "The position is out of the receiver's range"
        private const val CONTAINER_ERROR = "Cannot cast a container"

        // CastMapping's names for the player state and the idle reason.
        private const val PLAYING = "playing"
        private const val PAUSED = "paused"
        private const val BUFFERING = "buffering"
        private const val LOADING = "loading"
        private const val IDLE = "idle"
        private const val UNKNOWN = "unknown"
        private const val ERROR = "error"
        private const val CANCELLED = "cancelled"
        private const val INTERRUPTED = "interrupted"
        private const val FINISHED = "finished"
        private const val NO_IDLE_REASON = "none"
    }
}
