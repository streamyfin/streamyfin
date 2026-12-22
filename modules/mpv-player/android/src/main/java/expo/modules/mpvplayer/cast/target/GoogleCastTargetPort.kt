package expo.modules.mpvplayer.cast.target

import android.content.Context
import android.util.Log
import androidx.annotation.MainThread
import androidx.mediarouter.media.MediaRouteSelector
import androidx.mediarouter.media.MediaRouter
import com.google.android.gms.cast.Cast
import com.google.android.gms.cast.CastDevice
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.SessionManagerListener
import com.google.android.gms.cast.framework.media.RemoteMediaClient
import expo.modules.mpvplayer.cast.CastMapping
import expo.modules.mpvplayer.cast.engine.mainLooperSchedule
import kotlin.math.roundToInt

/** A Cast route as the port uses it: the receiver it reaches, whether MediaRouter takes it now, and how to select it. */
internal class CastRoute(val device: TargetDevice, val enabled: Boolean = true, val select: () -> Unit)

/** The SDK's current session when the port starts: connected, or still connecting. */
internal class RunningSession(val device: TargetDevice?, val connected: Boolean)

/**
 * The Cast SDK as the hub sees it. The SDK calls come in as functions so that a test can stand in
 * for MediaRouter and the session manager, and [of] wires the real ones. Main thread only.
 */
internal class GoogleCastTargetPort(
    private val routes: () -> List<CastRoute>,
    private val runningSession: () -> RunningSession?,
    private val endSession: (stopPlayback: Boolean) -> Unit,
    /** Asks the current session's receiver to stop the media it plays: false, with nothing asked, when it plays nothing. */
    private val stopMedia: () -> Boolean,
    private val unselectRoute: () -> Unit,
    private val watchSessions: (((String, TargetDevice?, String?, Int?) -> Unit)?) -> Unit,
    private val watchRoutes: ((() -> Unit)?) -> Unit,
    /** Asks MediaRouter again for the active scan of the routes watched: it stops one 30 s after it was asked for. */
    private val renewActiveScan: () -> Unit,
    /** The main loop, for what has to wait until the SDK has finished the callback it is in. */
    private val schedule: (Long, () -> Unit) -> (() -> Unit),
    /** The current session's receiver volume and mute, null without a session. */
    private val sessionVolume: () -> Pair<Double, Boolean>?,
    private val setSessionVolume: (Double) -> Unit,
    private val setSessionMuted: (Boolean) -> Unit,
    private val watchVolume: (((Double, Boolean) -> Unit)?) -> Unit,
    /** The current session's device muted itself, apart from its stream: another sender did it. False without one. */
    private val deviceMuted: () -> Boolean,
) : TargetPort {
    private var events: TargetPortEvents? = null
    private var discovering = false
    private var cancelScanRenewal: (() -> Unit)? = null
    // The receiver a switch is taking the session from, until the SDK reports that session's end, and the
    // one asked back meanwhile. Its route is selected on the main loop turn after that end: the SDK's
    // cleanup of an ended session selects the default route when that session's route is selected at that
    // moment, after the listeners have run, so a route selected before, or inside the callback, lost to it.
    private var leaving: TargetDevice? = null
    private var afterLeaving: TargetDevice? = null
    // A session ended before it was up, a launch or a suspended session reconnecting, which the hub was told ended at
    // once. Ending it then reaches no receiver: a launch goes on and leaves the receiver app open on the TV (bench,
    // 04/11), and a suspended session's stop never arrives, the TV goes on playing (bench, 05/11). The session is
    // ended once it is up instead, which closes the app. Its events stay away from the hub until that end.
    private var endedEarly: EndedEarly? = null

    // A Stop that stopped the receiver's media first, until the server has the receiver's own stop of it or the wait is
    // over: the receiver app closes then. On the Google TV Streamer the receiver's page goes 10 to 20 ms after its app
    // is closed, before the stop it reports can leave (bench, 15/12).
    private var stoppingMedia: StoppingMedia? = null

    /** [stopWhenUp] is the stop asked, null once none is due: sent already, or another route ends the session. */
    private class EndedEarly(val device: TargetDevice, var stopWhenUp: Boolean?)

    /** [lostAs] is the event the wait keeps from the hub while its session is lost, null once it is back. */
    private class StoppingMedia(val device: TargetDevice?, val cancelWait: () -> Unit) {
        var lostAs: String? = null
    }

    override fun start(events: TargetPortEvents) {
        this.events = events
        watchSessions { event, device, error, code ->
            if (!stoppingSessionEvent(event, device) && !endedEarlyEvent(event, device)) {
                this.events?.sessionEvent(event, device, error, code)
                // A session's volume is the receiver's: read once it is up, then followed.
                if (event == "started" || event == "resumed") reportVolume()
            }
            sessionChanged(event, device)
        }
        watchVolume { level, muted -> this.events?.volumeChanged(level, muted, deviceMuted()) }
        // A session that was there before the port (a JS reload, the SDK's own reconnection at launch).
        runningSession()?.let { session ->
            events.sessionEvent(if (session.connected) "resumed" else "resuming", session.device, null)
            reportVolume()
        }
    }

    private fun reportVolume() {
        sessionVolume()?.let { (level, muted) -> events?.volumeChanged(level, muted, deviceMuted()) }
    }

    override fun setVolume(level: Double) = setSessionVolume(level)

    override fun setMuted(muted: Boolean) = setSessionMuted(muted)

    override fun stop() {
        // No port would end that session later.
        endStoppedMedia()
        leaving = null
        afterLeaving = null
        endedEarly = null
        stopDiscovery()
        watchSessions(null)
        watchVolume(null)
        events = null
    }

    override fun devices(): List<TargetDevice> = routes().map { it.device }

    override fun startDiscovery() {
        if (discovering) return
        discovering = true
        watchRoutes { events?.devicesChanged(devices()) }
        renewActiveScanLater()
        events?.devicesChanged(devices())
    }

    override fun stopDiscovery() {
        if (!discovering) return
        discovering = false
        cancelScanRenewal?.invoke()
        cancelScanRenewal = null
        watchRoutes(null)
    }

    // Past MediaRouter's 30 s of active scan, Google Play services let the receivers it found go stale: selected, a
    // TV was dropped from its routes at once, and a sheet left open 100 s stayed Connecting (bench, 02/12).
    private fun renewActiveScanLater() {
        cancelScanRenewal = schedule(RemoteTargetConstants.ACTIVE_SCAN_RENEW_MS) {
            renewActiveScan()
            // A stop reached from the renewal: nothing would cancel the next one.
            if (discovering) renewActiveScanLater()
        }
    }

    override fun connect(device: TargetDevice) {
        stoppingMedia?.takeIf { it.device?.id == device.id }?.let { stopping ->
            // Asked during a Stop's wait: the same receiver comes back once its session has ended, as for a switch back.
            dropStoppingMedia()
            val connected = runningSession()?.connected == true
            // Lost meanwhile, it is the SDK's to bring back or end: the hub hears it is reconnecting, as it is.
            stopping.lostAs?.takeIf { !connected }?.let { lost ->
                events?.sessionEvent(lost, device, null)
                return
            }
            if (connected) leaving = device
            endRunning(stopPlayback = true)
        }
        endedEarly?.takeIf { it.device.id == device.id }?.let { early ->
            // Asked again before it was up, the session goes on and the hub follows it again; asked again while it is
            // being ended, it is selected again once it has, as for a switch back.
            if (early.stopWhenUp != null) endedEarly = null else leaving = early.device
        }
        if (device.id == leaving?.id) {
            afterLeaving = device
            return
        }
        afterLeaving = null
        select(device, from = runningSession()?.device?.takeIf { it.id != device.id })
    }

    // [from] is the receiver a switch leaves: left only once this route can be selected, so a refused one leaves
    // nothing behind for a Disconnect to take for a switch.
    private fun select(device: TargetDevice, from: TargetDevice? = null) {
        val route = routes().firstOrNull { it.device.id == device.id }
        if (route == null) {
            events?.sessionEvent("startFailed", device, RECEIVER_GONE)
            return
        }
        // MediaRouter ignores a disabled route's select(), so no session event would ever come.
        if (!route.enabled) {
            events?.sessionEvent("startFailed", device, RECEIVER_BUSY)
            return
        }
        // Asked during a Stop's wait, this route ends that session itself, with the stop. A refused one ends nothing, and
        // the Stop stays due.
        dropStoppingMedia()
        from?.let { leaving = it }
        // Another receiver's route ends a session ended early: no stop is due once it is selected, and that session's
        // end still stays away from the hub. A refused route selects nothing, and the stop stays due.
        endedEarly?.takeIf { it.device.id != device.id }?.stopWhenUp = null
        // The SDK's session manager follows the selected route: it ends a session on another one first.
        route.select()
    }

    override fun disconnect(stopPlayback: Boolean) {
        afterLeaving = null
        // That session's end is on its way already.
        if (stoppingMedia != null) return
        val session = runningSession()
        if (stopPlayback && session?.connected == true && stopMedia()) {
            val device = session.device
            stoppingMedia = StoppingMedia(device, schedule(RemoteTargetConstants.RECEIVER_STOP_WAIT_MS) { endStoppedMedia() })
            events?.sessionEvent("ending", device, null)
            device?.let { events?.receiverStopping(it) }
            return
        }
        endRunning(stopPlayback)
    }

    override fun receiverStopReported(deviceId: String) {
        if (stoppingMedia?.device?.id == deviceId) endStoppedMedia()
    }

    // The server has the receiver's stop, or the wait for it is over: the session ends as the Stop asked.
    private fun endStoppedMedia() {
        if (dropStoppingMedia()) endRunning(stopPlayback = true)
    }

    private fun dropStoppingMedia(): Boolean {
        val stopping = stoppingMedia ?: return false
        stoppingMedia = null
        stopping.cancelWait()
        return true
    }

    // Whether the hub is not to hear the event: a session lost, or back, during a Stop's wait is still the one that
    // Stop ends. Gone meanwhile (the TV closed its app, another sender stopped it), it leaves nothing to end.
    private fun stoppingSessionEvent(event: String, device: TargetDevice?): Boolean {
        val stopping = stoppingMedia ?: return false
        if (device != null && device.id != stopping.device?.id) return false
        if (event == "ended" || event == "startFailed") dropStoppingMedia()
        stopping.lostAs = event.takeIf { it == "suspended" || it == "resuming" }
        return event in LOST_OR_BACK
    }

    private fun endRunning(stopPlayback: Boolean) {
        val session = runningSession()
        // Not up: a launch, or a suspended session reconnecting.
        val notUp = session?.device?.takeIf { !session.connected }
        if (notUp != null) {
            // A switch from it had the next receiver's route selected: let go, or the SDK starts that receiver once
            // this session has ended, after the user left.
            if (leaving != null) unselectRoute()
            endedEarly = EndedEarly(notUp, stopPlayback)
            events?.sessionEvent("ended", notUp, null)
            return
        }
        if (session != null) {
            endSession(stopPlayback)
            return
        }
        // Asked before the SDK started a session: nothing would end, so the request ends here.
        unselectRoute()
        events?.sessionEvent("ended", null, null)
    }

    // Whether the event is the early-ended session's, which the hub no longer follows; once that session is up, it is
    // ended with the stop asked.
    private fun endedEarlyEvent(event: String, device: TargetDevice?): Boolean {
        val early = endedEarly ?: return false
        if (device != null && device.id != early.device.id) return false
        when (event) {
            "started", "resumed" -> early.stopWhenUp?.let { stop ->
                early.stopWhenUp = null
                endSession(stop)
            }
            "ended", "startFailed" -> endedEarly = null
        }
        return true
    }

    private fun sessionChanged(event: String, device: TargetDevice?) {
        val left = leaving ?: return
        if (event != "ended" && event != "startFailed") return
        if (device != null && device.id != left.id) return
        leaving = null
        if (afterLeaving == null) return
        // A disconnect meanwhile drops the request: it clears afterLeaving before this runs.
        schedule(0) {
            val next = afterLeaving ?: return@schedule
            afterLeaving = null
            select(next)
        }
    }

    companion object {
        const val RECEIVER_GONE = "The receiver is no longer on the network"
        const val RECEIVER_BUSY = "The receiver cannot take a session now"

        private const val TAG = "GoogleCastTargetPort"

        private val LOST_OR_BACK = setOf("suspended", "resuming", "resumed")

        /** Active scan finds the receivers a passive one misses; the library needed a mounted button for this. */
        const val DISCOVERY_FLAGS = MediaRouter.CALLBACK_FLAG_REQUEST_DISCOVERY or MediaRouter.CALLBACK_FLAG_PERFORM_ACTIVE_SCAN

        /**
         * Asks again for the active scan of [callback]. The provider service keeps one 30 s from the last discovery
         * request that changed, and MediaRouter drops the same request again on its way (androidx mediarouter 1.8):
         * renewed as is, the scan stopped at 30 s all the same (bench, 03/12). The request goes out passive first,
         * then active again from [later], once the passive one is delivered. Discovery goes on in between, routes and all.
         */
        @MainThread
        fun renewActiveScan(router: MediaRouter, selector: MediaRouteSelector, callback: MediaRouter.Callback, later: (() -> Unit) -> Unit) {
            router.addCallback(selector, callback, MediaRouter.CALLBACK_FLAG_REQUEST_DISCOVERY)
            later { router.addCallback(selector, callback, DISCOVERY_FLAGS) }
        }

        fun device(device: CastDevice?): TargetDevice? =
            device?.let { device(it.deviceId, it.friendlyName, it.modelName, it.hasCapability(CastDevice.CAPABILITY_VIDEO_OUT)) }

        fun device(id: String, name: String?, model: String?, videoOut: Boolean) = TargetDevice(id, name ?: "", model, videoOut)

        /** The selected route's volume step closest to [level]: MediaRouter counts in steps, 20 on a Chromecast. */
        fun routeStep(level: Double, max: Int) = (level.coerceIn(0.0, 1.0) * max).roundToInt()

        /** The step to ask a route for, or none on a route that reports no maximum: MediaRouter allows it. */
        fun volumeRequest(level: Double, max: Int): Int? = if (max > 0) routeStep(level, max) else null

        /** The app mutes the playing stream; another sender may have muted the device itself. */
        fun receiverMuted(device: Boolean, stream: Boolean?) = device || stream == true

        /**
         * The receiver's level, or none on a route MediaRouter marks fixed: a Google TV whose sound the TV sets
         * through HDMI-CEC reports 0 there, which is no level a sender can set.
         */
        fun reportedLevel(level: Double, muted: Boolean, volumeHandling: Int?): Pair<Double, Boolean>? =
            if (volumeHandling == MediaRouter.RouteInfo.PLAYBACK_VOLUME_FIXED) null else level to muted

        /** The route of the session's receiver, by its device id: on a switch the selected route is the next one. */
        fun <R> sessionRoute(sessionDeviceId: String?, routes: List<Pair<String?, R>>): R? =
            sessionDeviceId?.let { id -> routes.firstOrNull { it.first == id }?.second }

        @MainThread
        fun of(context: Context, cast: CastContext): GoogleCastTargetPort {
            val router = MediaRouter.getInstance(context.applicationContext)
            val sessions = cast.sessionManager
            var sessionListener: SessionManagerListener<CastSession>? = null
            var routerCallback: MediaRouter.Callback? = null
            var volumeRelay: ((Double, Boolean) -> Unit)? = null
            val mainLoop = mainLooperSchedule()
            // The session's own setters are not used: after CastSession.setVolume or setMute the session no longer
            // follows the receiver, a level or a mute set elsewhere never reaches it (bench, 04/11). The level goes
            // through the route, as the Cast dialog's slider does; the app mutes the stream, as the route has no mute.
            // The SDK's own mute toggle, in its expanded controls, mutes the device instead (reference and bench, 05/11).
            // MediaRouter selects a switch's next route before the old session has ended: the level goes to the
            // route of the session's own receiver.
            fun sessionCastRoute(): MediaRouter.RouteInfo? {
                val selector = cast.mergedSelector ?: return null
                // A route with no maximum stays: a fixed one still has to hide its level.
                val routes = router.routes
                    .filter { it.matchesSelector(selector) }
                    .map { CastDevice.getFromBundle(it.extras)?.deviceId to it }
                return sessionRoute(sessions.currentCastSession?.castDevice?.deviceId, routes)
            }
            // The route is variable from the session's start on a Chromecast, and fixed for good on a Google TV that
            // leaves its sound to the TV (bench, 04/11).
            fun levelOf(session: CastSession) =
                reportedLevel(
                    session.volume,
                    receiverMuted(session.isMute, session.remoteMediaClient?.mediaStatus?.isMute),
                    sessionCastRoute()?.volumeHandling,
                )
            fun relayVolume() {
                sessions.currentCastSession?.let(::levelOf)?.let { (level, muted) -> volumeRelay?.invoke(level, muted) }
            }
            // The device's level and mute come through the session's Cast.Listener, the stream's mute through its
            // media client: one of each per session.
            val volumeListener = object : Cast.Listener() {
                override fun onVolumeChanged() = relayVolume()
            }
            val streamListener = object : RemoteMediaClient.Callback() {
                override fun onStatusUpdated() = relayVolume()
            }
            fun listenToVolume(session: CastSession) {
                session.removeCastListener(volumeListener)
                session.addCastListener(volumeListener)
                session.remoteMediaClient?.let {
                    it.unregisterCallback(streamListener)
                    it.registerCallback(streamListener)
                }
            }
            fun stopListeningToVolume(session: CastSession) {
                session.removeCastListener(volumeListener)
                session.remoteMediaClient?.unregisterCallback(streamListener)
            }
            fun castRoutes(): List<CastRoute> {
                val selector = cast.mergedSelector ?: return emptyList()
                return router.routes
                    .filter { route -> !route.isDefault && route.matchesSelector(selector) }
                    .mapNotNull { route ->
                        device(CastDevice.getFromBundle(route.extras))?.let { CastRoute(it, route.isEnabled, route::select) }
                    }
            }

            // The SDK reports "Stop casting" under a status code of its own, which only the context resolves.
            fun endError(error: Int): String? = CastMapping.sessionEndError(error, cast.getCastReasonCodeForCastStatusCode(error))

            return GoogleCastTargetPort(
                routes = ::castRoutes,
                runningSession = {
                    sessions.currentCastSession?.let { session -> RunningSession(device(session.castDevice), session.isConnected) }
                },
                endSession = sessions::endCurrentSession,
                // Only media that plays: one the TV stopped keeps its idle status, and has nothing left to report.
                stopMedia = {
                    val client = sessions.currentCastSession?.remoteMediaClient
                    val playing = client?.mediaStatus?.let { CastMapping.isPlaying(it.playerState) } == true
                    if (playing) client?.stop()
                    playing
                },
                unselectRoute = { router.unselect(MediaRouter.UNSELECT_REASON_STOPPED) },
                watchSessions = { relay ->
                    sessionListener?.let { sessions.removeSessionManagerListener(it, CastSession::class.java) }
                    sessionListener = relay?.let { report ->
                        sessionListener(report, ::endError, onUp = ::listenToVolume, onGone = ::stopListeningToVolume)
                    }
                    sessionListener?.let { sessions.addSessionManagerListener(it, CastSession::class.java) }
                },
                watchRoutes = { onChange ->
                    routerCallback?.let(router::removeCallback)
                    routerCallback = null
                    val selector = cast.mergedSelector
                    if (onChange != null && selector != null) {
                        val callback = object : MediaRouter.Callback() {
                            override fun onRouteAdded(router: MediaRouter, route: MediaRouter.RouteInfo) = onChange()
                            override fun onRouteRemoved(router: MediaRouter, route: MediaRouter.RouteInfo) = onChange()
                            override fun onRouteChanged(router: MediaRouter, route: MediaRouter.RouteInfo) = onChange()
                        }
                        router.addCallback(selector, callback, DISCOVERY_FLAGS)
                        routerCallback = callback
                    }
                },
                renewActiveScan = {
                    val callback = routerCallback
                    val selector = cast.mergedSelector
                    if (callback != null && selector != null) {
                        // A main loop turn queues behind the passive request's delivery. A discovery stopped
                        // meanwhile took its callback away, which must not come back.
                        renewActiveScan(router, selector, callback) { active -> mainLoop(0) { if (routerCallback === callback) active() } }
                    }
                },
                schedule = mainLoop,
                sessionVolume = { sessions.currentCastSession?.let(::levelOf) },
                setSessionVolume = { level ->
                    val route = sessionCastRoute()
                    val step = route?.let { volumeRequest(level, it.volumeMax) }
                    if (step != null) route.requestSetVolume(step) else Log.w(TAG, "setVolume: no route with a volume for the session's receiver")
                },
                // Only a stream can be muted this way: without one loaded, the receiver plays nothing to mute.
                setSessionMuted = { muted ->
                    val client = sessions.currentCastSession?.remoteMediaClient?.takeIf { it.hasMediaSession() }
                    if (client != null) client.setStreamMute(muted) else Log.w(TAG, "setMute: no media playing to mute")
                },
                watchVolume = { relay ->
                    volumeRelay = relay
                    sessions.currentCastSession?.let { session ->
                        if (relay != null) listenToVolume(session) else stopListeningToVolume(session)
                    }
                },
                deviceMuted = { sessions.currentCastSession?.isMute == true },
            )
        }

        // The same event names and errors as the module's own listener, which onSessionEvent publishes; an
        // error comes with the SDK's status code. [onUp] and [onGone] follow the session for its volume.
        private fun sessionListener(
            report: (String, TargetDevice?, String?, Int?) -> Unit,
            endError: (Int) -> String?,
            onUp: (CastSession) -> Unit,
            onGone: (CastSession) -> Unit,
        ) = object : SessionManagerListener<CastSession> {
            fun failure(event: String, session: CastSession, error: Int) {
                val message = endError(error)
                report(event, device(session.castDevice), message, if (message != null) error else null)
            }

            override fun onSessionStarting(session: CastSession) = report("starting", device(session.castDevice), null, null)

            override fun onSessionStarted(session: CastSession, sessionId: String) {
                onUp(session)
                report("started", device(session.castDevice), null, null)
            }

            override fun onSessionStartFailed(session: CastSession, error: Int) = failure("startFailed", session, error)

            // A resume can come with another media client: the listeners go with the suspension and come back
            // with the resume.
            override fun onSessionSuspended(session: CastSession, reason: Int) {
                onGone(session)
                report("suspended", device(session.castDevice), null, null)
            }

            override fun onSessionResuming(session: CastSession, sessionId: String) =
                report("resuming", device(session.castDevice), null, null)

            override fun onSessionResumed(session: CastSession, wasSuspended: Boolean) {
                onUp(session)
                report("resumed", device(session.castDevice), null, null)
            }

            override fun onSessionResumeFailed(session: CastSession, error: Int) = failure("startFailed", session, error)

            override fun onSessionEnding(session: CastSession) = report("ending", device(session.castDevice), null, null)

            override fun onSessionEnded(session: CastSession, error: Int) {
                onGone(session)
                failure("ended", session, error)
            }
        }
    }
}
