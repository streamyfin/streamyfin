package expo.modules.mpvplayer.cast.target

import androidx.mediarouter.media.MediaRouter
import expo.modules.mpvplayer.cast.engine.ManualScheduler
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// The SDK half of the hub's port: the SDK calls come in as functions, so what the port asks of
// MediaRouter and the session manager, and what it reports back, is checked without a receiver.
class GoogleCastTargetPortTest {
    private val livingRoom = TargetDevice("device-a", "Living room", "Chromecast")
    private val bedroom = TargetDevice("device-b", "Bedroom", "Google TV Streamer")

    private class Events : TargetPortEvents {
        val sessions = mutableListOf<Triple<String, TargetDevice?, String?>>()
        val deviceLists = mutableListOf<List<TargetDevice>>()
        val volumes = mutableListOf<Pair<Double, Boolean>>()
        val codes = mutableListOf<Int?>()
        val stopping = mutableListOf<TargetDevice>()

        override fun receiverStopping(device: TargetDevice) {
            stopping += device
        }

        override fun sessionEvent(event: String, device: TargetDevice?, error: String?) {
            sessions += Triple(event, device, error)
        }

        override fun sessionEvent(event: String, device: TargetDevice?, error: String?, code: Int?) {
            sessionEvent(event, device, error)
            codes += code
        }

        val deviceMutes = mutableListOf<Boolean>()

        override fun volumeChanged(level: Double, muted: Boolean) {
            volumes += level to muted
        }

        override fun volumeChanged(level: Double, muted: Boolean, deviceMuted: Boolean) {
            volumeChanged(level, muted)
            deviceMutes += deviceMuted
        }

        override fun devicesChanged(devices: List<TargetDevice>) {
            deviceLists += devices
        }
    }

    private class Sdk {
        val scheduler = ManualScheduler()
        var routes = listOf<TargetDevice>()
        var disabled = setOf<String>()
        var running: RunningSession? = null
        val selected = mutableListOf<TargetDevice>()
        val ended = mutableListOf<Boolean>()
        var unselects = 0
        val sessionWatches = mutableListOf<((String, TargetDevice?, String?, Int?) -> Unit)?>()
        val routeWatches = mutableListOf<(() -> Unit)?>()
        var scanRenewals = 0
        var onRenew: () -> Unit = {}
        var volume: Pair<Double, Boolean>? = null
        var deviceMuted = false
        val volumesSet = mutableListOf<Double>()
        val mutesSet = mutableListOf<Boolean>()
        val volumeWatches = mutableListOf<((Double, Boolean) -> Unit)?>()
        // The receiver plays media a Stop has to stop first, and what the port asked of the SDK, in order.
        var playing = false
        val asked = mutableListOf<String>()

        fun port() = GoogleCastTargetPort(
            routes = { routes.map { device -> CastRoute(device, enabled = device.id !in disabled) { selected += device } } },
            runningSession = { running },
            endSession = { stopPlayback ->
                ended += stopPlayback
                asked += "end $stopPlayback"
            },
            stopMedia = {
                if (playing) asked += "stop media"
                playing
            },
            unselectRoute = { unselects += 1 },
            watchSessions = { relay -> sessionWatches += relay },
            watchRoutes = { onChange -> routeWatches += onChange },
            renewActiveScan = {
                scanRenewals += 1
                onRenew()
            },
            schedule = scheduler.schedule,
            sessionVolume = { volume },
            setSessionVolume = { level -> volumesSet += level },
            setSessionMuted = { muted -> mutesSet += muted },
            watchVolume = { relay -> volumeWatches += relay },
            deviceMuted = { deviceMuted },
        )

        fun report(event: String, device: TargetDevice?, error: String? = null, code: Int? = null) =
            sessionWatches.last()?.invoke(event, device, error, code)
    }

    // A launch on its way to the living room: its route selected, the SDK's session still starting.
    private fun launching(sdk: Sdk, events: Events): GoogleCastTargetPort {
        sdk.routes = listOf(livingRoom, bedroom)
        val port = sdk.port()
        port.start(events)
        port.connect(livingRoom)
        sdk.running = RunningSession(livingRoom, connected = false)
        sdk.report("starting", livingRoom)
        return port
    }

    // Asked back while its session ends, the old route is selected only after the SDK has finished with
    // that session: its cleanup selects the default route when the ended session's route is selected at
    // that moment, after the listeners, so a route selected before, or inside the end callback, lost to
    // it and nothing started (seen on the bench, 04/11). The selection waits for the next main loop turn.
    @Test
    fun aSwitchBackWaitsForTheOldSessionToEndBeforeSelectingItsRoute() {
        val sdk = Sdk().apply {
            routes = listOf(livingRoom, bedroom)
            running = RunningSession(livingRoom, connected = true)
        }
        val port = sdk.port()
        port.start(Events())

        port.connect(bedroom)
        port.connect(livingRoom)
        val beforeTheEnd = sdk.selected.toList()
        sdk.running = null
        sdk.sessionWatches.last()?.invoke("ended", livingRoom, "Cast session status code 2155 (2155)", 2155)
        val inTheEndCallback = sdk.selected.toList()
        sdk.scheduler.advance(0)

        assertEquals(listOf(bedroom), beforeTheEnd)
        assertEquals(listOf(bedroom), inTheEndCallback)
        assertEquals(listOf(bedroom, livingRoom), sdk.selected)
    }

    @Test
    fun aDisconnectDropsASwitchBackStillWaiting() {
        val sdk = Sdk().apply {
            routes = listOf(livingRoom, bedroom)
            running = RunningSession(livingRoom, connected = true)
        }
        val port = sdk.port()
        port.start(Events())

        port.connect(bedroom)
        port.connect(livingRoom)
        sdk.running = null
        sdk.sessionWatches.last()?.invoke("ended", livingRoom, null, null)
        port.disconnect(stopPlayback = true)
        sdk.scheduler.advance(0)

        assertEquals(listOf(bedroom), sdk.selected)
    }

    @Test
    fun theSessionVolumeIsReadAtStart() {
        val sdk = Sdk().apply {
            running = RunningSession(livingRoom, connected = true)
            volume = 0.3 to false
        }
        val events = Events()

        sdk.port().start(events)

        assertEquals(listOf(0.3 to false), events.volumes)
    }

    @Test
    fun aStartedSessionReportsItsVolume() {
        val sdk = Sdk()
        val events = Events()
        sdk.port().start(events)

        sdk.volume = 0.8 to true
        sdk.sessionWatches.last()?.invoke("started", livingRoom, null, null)

        assertEquals(listOf(0.8 to true), events.volumes)
    }

    @Test
    fun aVolumeChangeFromTheSdkIsForwarded() {
        val sdk = Sdk()
        val events = Events()
        sdk.port().start(events)

        sdk.volumeWatches.last()?.invoke(0.7, true)

        assertEquals(listOf(0.7 to true), events.volumes)
    }

    // Android only: Google Home can mute the device itself, a mute the app's stream mute cannot lift; the level
    // carries it apart.
    @Test
    fun aDeviceMuteIsReportedApartFromTheStream() {
        val sdk = Sdk().apply {
            running = RunningSession(livingRoom, connected = true)
            volume = 0.5 to true
            deviceMuted = true
        }
        val events = Events()
        sdk.port().start(events)

        sdk.deviceMuted = false
        sdk.volumeWatches.last()?.invoke(0.5, false)

        assertEquals(listOf(0.5 to true, 0.5 to false), events.volumes)
        assertEquals(listOf(true, false), events.deviceMutes)
    }

    @Test
    fun aVolumeSetReachesTheSession() {
        val sdk = Sdk().apply { running = RunningSession(livingRoom, connected = true) }
        val port = sdk.port()
        port.start(Events())

        port.setVolume(0.4)
        port.setMuted(true)

        assertEquals(listOf(0.4), sdk.volumesSet)
        assertEquals(listOf(true), sdk.mutesSet)
    }

    @Test
    fun anEndCarriesTheSdkCode() {
        val sdk = Sdk()
        val events = Events()
        sdk.port().start(events)

        sdk.sessionWatches.last()?.invoke("ended", livingRoom, "Cast session status code 2155 (2155)", 2155)

        assertEquals(listOf<Int?>(2155), events.codes)
    }

    // The sheet's icon: a TV for a receiver with a screen, a speaker for one without.
    // The level goes through the selected MediaRouter route, which counts it in steps (20 on a Chromecast).
    @Test
    fun aLevelGoesToTheRoutesNearestStep() {
        assertEquals(7, GoogleCastTargetPort.routeStep(0.37, 20))
        assertEquals(0, GoogleCastTargetPort.routeStep(0.0, 20))
        assertEquals(20, GoogleCastTargetPort.routeStep(1.0, 20))
        assertEquals(20, GoogleCastTargetPort.routeStep(1.4, 20))
        assertEquals(0, GoogleCastTargetPort.routeStep(-0.2, 20))
    }

    // On a switch MediaRouter selects the new route before the old session ends: the level goes to the
    // route of the session's receiver, never to the selected one.
    @Test
    fun theLevelGoesToTheSessionsRoute() {
        val routes = listOf("device-b" to "route b", "device-a" to "route a", null to "route without a device")

        assertEquals("route a", GoogleCastTargetPort.sessionRoute("device-a", routes))
        assertEquals(null, GoogleCastTargetPort.sessionRoute("device-c", routes))
        assertEquals(null, GoogleCastTargetPort.sessionRoute(null, routes))
    }

    // The app mutes the playing stream, as the device's mute through the session would freeze it. Another sender may
    // mute the device.
    @Test
    fun aMutedStreamOrDeviceMutesTheReceiver() {
        assertTrue(GoogleCastTargetPort.receiverMuted(device = false, stream = true))
        assertTrue(GoogleCastTargetPort.receiverMuted(device = true, stream = null))
        assertFalse(GoogleCastTargetPort.receiverMuted(device = false, stream = null))
        assertFalse(GoogleCastTargetPort.receiverMuted(device = false, stream = false))
    }

    // MediaRouter lets a route report no maximum: a step would then be 0 and silence the TV, so no request.
    @Test
    fun aRouteWithoutAMaximumTakesNoLevel() {
        assertNull(GoogleCastTargetPort.volumeRequest(0.6, 0))
        assertEquals(12, GoogleCastTargetPort.volumeRequest(0.6, 20))
    }

    // A Google TV whose sound the TV sets through HDMI-CEC reports 0 on a route MediaRouter marks fixed: that
    // is no level, and nothing for the sheet's slider (bench, 04/11: the Streamer fixed, the Chromecast variable
    // from its session's start).
    @Test
    fun aFixedVolumeReceiverReportsNoLevel() {
        assertNull(GoogleCastTargetPort.reportedLevel(0.0, false, MediaRouter.RouteInfo.PLAYBACK_VOLUME_FIXED))
        assertEquals(0.86 to true, GoogleCastTargetPort.reportedLevel(0.86, true, MediaRouter.RouteInfo.PLAYBACK_VOLUME_VARIABLE))
        // No route found for the session: its level still counts, as before.
        assertEquals(0.4 to false, GoogleCastTargetPort.reportedLevel(0.4, false, null))
    }

    @Test
    fun aDeviceWithoutVideoOutSaysSo() {
        val speaker = GoogleCastTargetPort.device("id-s", null, "Google Home", videoOut = false)

        assertEquals(false, speaker.videoOut)
        assertEquals("", speaker.name)
        assertEquals(false, speaker.toMap()["videoOut"])
    }

    @Test
    fun aSessionRunningAtStartIsReportedAsResumed() {
        val sdk = Sdk().apply { running = RunningSession(livingRoom, connected = true) }
        val events = Events()

        sdk.port().start(events)

        assertEquals(listOf(Triple("resumed", livingRoom, null)), events.sessions)
    }

    @Test
    fun aSessionStillConnectingAtStartIsReportedAsResuming() {
        val sdk = Sdk().apply { running = RunningSession(livingRoom, connected = false) }
        val events = Events()

        sdk.port().start(events)

        assertEquals(listOf(Triple("resuming", livingRoom, null)), events.sessions)
    }

    @Test
    fun noSessionAtStartReportsNothing() {
        val events = Events()

        Sdk().port().start(events)

        assertTrue(events.sessions.isEmpty())
    }

    @Test
    fun theSdkSessionCallbacksReachTheHub() {
        val sdk = Sdk()
        val events = Events()
        sdk.port().start(events)

        val relay = sdk.sessionWatches.single()
        assertNotNull(relay)
        relay!!.invoke("ending", livingRoom, null, null)

        assertEquals(listOf(Triple("ending", livingRoom, null)), events.sessions)
    }

    @Test
    fun connectSelectsTheRouteOfThatDevice() {
        val sdk = Sdk().apply { routes = listOf(livingRoom, bedroom) }
        val port = sdk.port()
        port.start(Events())

        port.connect(bedroom)

        assertEquals(listOf(bedroom), sdk.selected)
    }

    @Test
    fun aDeviceNoLongerRoutedEndsInStartFailed() {
        val sdk = Sdk()
        val events = Events()
        val port = sdk.port()
        port.start(events)

        port.connect(livingRoom)

        assertTrue(sdk.selected.isEmpty())
        assertEquals(listOf(Triple("startFailed", livingRoom, GoogleCastTargetPort.RECEIVER_GONE)), events.sessions)
    }

    // MediaRouter ignores select() on a disabled route: without an answer the hub would stay connecting.
    @Test
    fun aDisabledRouteEndsInStartFailed() {
        val sdk = Sdk().apply {
            routes = listOf(livingRoom)
            disabled = setOf(livingRoom.id)
        }
        val events = Events()
        val port = sdk.port()
        port.start(events)

        port.connect(livingRoom)

        assertTrue(sdk.selected.isEmpty())
        assertEquals(listOf(Triple("startFailed", livingRoom, GoogleCastTargetPort.RECEIVER_BUSY)), events.sessions)
    }

    @Test
    fun disconnectEndsTheRunningSession() {
        val sdk = Sdk().apply { running = RunningSession(livingRoom, connected = true) }
        val events = Events()
        val port = sdk.port()
        port.start(events)

        port.disconnect(stopPlayback = true)

        assertEquals(listOf(true), sdk.ended)
        assertEquals(0, sdk.unselects)
        assertEquals(listOf(Triple("resumed", livingRoom, null)), events.sessions)
    }

    // A session up whose receiver plays something.
    private fun playing(sdk: Sdk, events: Events): GoogleCastTargetPort {
        sdk.routes = listOf(livingRoom, bedroom)
        sdk.running = RunningSession(livingRoom, connected = true)
        sdk.playing = true
        val port = sdk.port()
        port.start(events)
        return port
    }

    // On the Google TV Streamer the receiver's page goes 10 to 20 ms after its app is closed, before the stop it
    // reports can leave (bench, 15/12): the Stop stops the media first, and closes the app once the server has the
    // receiver's stop, which JS reads there.
    @Test
    fun aStopStopsTheMediaBeforeItClosesTheReceiverApp() {
        val sdk = Sdk()
        val port = playing(sdk, Events())

        port.disconnect(stopPlayback = true)
        val beforeTheReport = sdk.asked.toList()
        port.receiverStopReported(livingRoom.id)

        assertEquals(listOf("stop media"), beforeTheReport)
        assertEquals(listOf("stop media", "end true"), sdk.asked)
    }

    // The receiver app closes from the Stop on: the hub reads the session as ending, not as one a play could go to,
    // and hears which receiver's stop to look for.
    @Test
    fun aStopTellsTheHubTheSessionIsEnding() {
        val events = Events()
        val port = playing(Sdk(), events)

        port.disconnect(stopPlayback = true)

        assertEquals(listOf("resumed" to livingRoom, "ending" to livingRoom), events.sessions.map { it.first to it.second })
        assertEquals(listOf(livingRoom), events.stopping)
    }

    @Test
    fun aStopReportedForAnotherReceiverLeavesTheWaitAlone() {
        val sdk = Sdk()
        val port = playing(sdk, Events())

        port.disconnect(stopPlayback = true)
        port.receiverStopReported(bedroom.id)

        assertEquals(listOf("stop media"), sdk.asked)
    }

    // A stop reported with no Stop waiting (one the SDK ended at once, a late report) ends nothing.
    @Test
    fun aStopReportedWithoutAWaitEndsNothing() {
        val sdk = Sdk()
        val port = playing(sdk, Events())

        port.receiverStopReported(livingRoom.id)

        assertTrue(sdk.asked.isEmpty())
    }

    // A receiver that says nothing (another receiver app, a slow network) still has its app closed.
    @Test
    fun aStopClosesTheReceiverAppOnceItsWaitIsOver() {
        val sdk = Sdk()
        val port = playing(sdk, Events())

        port.disconnect(stopPlayback = true)
        sdk.scheduler.advance(RemoteTargetConstants.RECEIVER_STOP_WAIT_MS - 1)
        val beforeTheEnd = sdk.ended.toList()
        sdk.scheduler.advance(1)

        assertEquals(emptyList<Boolean>(), beforeTheEnd)
        assertEquals(listOf(true), sdk.ended)
    }

    @Test
    fun aStopEndsTheSessionOnceWhateverComesLate() {
        val sdk = Sdk()
        val port = playing(sdk, Events())

        port.disconnect(stopPlayback = true)
        port.disconnect(stopPlayback = true)
        port.receiverStopReported(livingRoom.id)
        sdk.scheduler.advance(RemoteTargetConstants.RECEIVER_STOP_WAIT_MS)
        port.receiverStopReported(livingRoom.id)

        assertEquals(listOf("stop media", "end true"), sdk.asked)
    }

    @Test
    fun aDisconnectWithoutStopLeavesTheMediaPlaying() {
        val sdk = Sdk()
        val port = playing(sdk, Events())

        port.disconnect(stopPlayback = false)

        assertEquals(listOf("end false"), sdk.asked)
    }

    // The TV closed the app itself meanwhile (its own remote, another phone): there is nothing left to end.
    @Test
    fun aSessionThatEndsDuringTheWaitIsLeftAlone() {
        val sdk = Sdk()
        val events = Events()
        val port = playing(sdk, events)

        port.disconnect(stopPlayback = true)
        sdk.running = null
        sdk.report("ended", livingRoom)
        port.receiverStopReported(livingRoom.id)
        sdk.scheduler.advance(RemoteTargetConstants.RECEIVER_STOP_WAIT_MS)

        assertTrue(sdk.ended.isEmpty())
        assertEquals(0, sdk.unselects)
        assertEquals(listOf("resumed", "ending", "ended"), events.sessions.map { it.first })
    }

    // Lost during the wait, the session gets its stop once it is back, as a Stop asked while it is lost.
    @Test
    fun aSessionLostDuringTheWaitIsStoppedOnceItIsBack() {
        val sdk = Sdk()
        val port = playing(sdk, Events())

        port.disconnect(stopPlayback = true)
        sdk.running = RunningSession(livingRoom, connected = false)
        sdk.report("suspended", livingRoom)
        sdk.scheduler.advance(RemoteTargetConstants.RECEIVER_STOP_WAIT_MS)
        val whileLost = sdk.ended.toList()
        sdk.running = RunningSession(livingRoom, connected = true)
        sdk.report("resumed", livingRoom)

        assertEquals(emptyList<Boolean>(), whileLost)
        assertEquals(listOf(true), sdk.ended)
    }

    // Lost and back within the wait, the session is still the one the Stop ends: told it was connected again, the hub
    // took a play for a receiver about to close.
    @Test
    fun aSessionLostAndBackDuringTheWaitStaysEnding() {
        val sdk = Sdk()
        val hub = RemoteTargetHub()
        val port = playing(sdk, Events())
        hub.install(port)
        hub.disconnect(stopPlayback = true)
        val phases = mutableListOf(hub.snapshot.phase)
        sdk.running = RunningSession(livingRoom, connected = false)
        for (event in listOf("suspended", "resuming")) {
            sdk.report(event, livingRoom)
            phases += hub.snapshot.phase
        }
        sdk.running = RunningSession(livingRoom, connected = true)
        sdk.report("resumed", livingRoom)
        phases += hub.snapshot.phase
        hub.receiverStopReported(livingRoom.id)
        sdk.running = null
        sdk.report("ended", livingRoom)

        assertEquals(List(4) { TargetPhase.ENDING }, phases)
        assertEquals(listOf("stop media", "end true"), sdk.asked)
        assertEquals(TargetPhase.NONE, hub.snapshot.phase)
    }

    // Still lost at the end of the wait, it ends for the hub as a Stop asked while it is lost does.
    @Test
    fun aSessionStillLostAtTheEndOfTheWaitEndsForTheHub() {
        val sdk = Sdk()
        val events = Events()
        val port = playing(sdk, events)

        port.disconnect(stopPlayback = true)
        sdk.running = RunningSession(livingRoom, connected = false)
        sdk.report("suspended", livingRoom)
        sdk.scheduler.advance(RemoteTargetConstants.RECEIVER_STOP_WAIT_MS)

        assertEquals(listOf("resumed", "ending", "ended"), events.sessions.map { it.first })
    }

    // Asked again while its session is lost, the receiver is the SDK's to bring back: told that session ended, the hub
    // showed no receiver, then one connected out of nowhere.
    @Test
    fun aReceiverAskedAgainWhileItsSessionIsLostReadsReconnecting() {
        for (lost in listOf(listOf("suspended"), listOf("suspended", "resuming"))) {
            val sdk = Sdk()
            val hub = RemoteTargetHub()
            hub.install(playing(sdk, Events()))
            hub.disconnect(stopPlayback = true)
            sdk.running = RunningSession(livingRoom, connected = false)
            lost.forEach { sdk.report(it, livingRoom) }
            hub.connect(livingRoom.id)
            val asked = hub.snapshot
            sdk.scheduler.advance(RemoteTargetConstants.RECEIVER_STOP_WAIT_MS)
            sdk.running = RunningSession(livingRoom, connected = true)
            sdk.report("resumed", livingRoom)

            assertEquals(TargetPhase.CONNECTING, asked.phase)
            assertTrue(asked.reconnecting)
            assertEquals(TargetPhase.CONNECTED, hub.snapshot.phase)
            assertEquals(listOf("stop media"), sdk.asked)
        }
    }

    // Another receiver asked during the wait is selected at once: its route ends this session, with the stop.
    @Test
    fun anotherReceiverAskedDuringTheWaitIsSelectedAtOnce() {
        val sdk = Sdk()
        val port = playing(sdk, Events())

        port.disconnect(stopPlayback = true)
        port.connect(bedroom)
        sdk.scheduler.advance(RemoteTargetConstants.RECEIVER_STOP_WAIT_MS)

        assertEquals(listOf(bedroom), sdk.selected)
        assertTrue(sdk.ended.isEmpty())
    }

    // A receiver MediaRouter refuses, busy or gone, ends no session: the Stop asked before still closes the receiver app,
    // at the receiver's own stop or once the wait is over. Without it that session stayed Ending for good.
    @Test
    fun aReceiverRefusedDuringTheWaitLeavesTheStopDue() {
        for (refuse in listOf<Sdk.() -> Unit>({ disabled = setOf(bedroom.id) }, { routes = listOf(livingRoom) })) {
            val reported = Sdk()
            val port = playing(reported, Events())
            port.disconnect(stopPlayback = true)
            reported.refuse()
            port.connect(bedroom)
            assertEquals(listOf("stop media"), reported.asked)
            port.receiverStopReported(livingRoom.id)
            assertEquals(listOf("stop media", "end true"), reported.asked)

            val silent = Sdk()
            val other = playing(silent, Events())
            other.disconnect(stopPlayback = true)
            silent.refuse()
            other.connect(bedroom)
            silent.scheduler.advance(RemoteTargetConstants.RECEIVER_STOP_WAIT_MS)
            assertEquals(listOf("stop media", "end true"), silent.asked)
            assertTrue(silent.selected.isEmpty())
        }
    }

    // The same receiver asked again during the wait: its session ends now, and its route is selected again once that
    // end has come, as for a switch back.
    @Test
    fun theSameReceiverAskedDuringTheWaitComesBackOnceItsSessionEnded() {
        val sdk = Sdk()
        val port = playing(sdk, Events())

        port.disconnect(stopPlayback = true)
        port.connect(livingRoom)
        val endedAtTheConnect = sdk.ended.toList()
        val selectedAtTheConnect = sdk.selected.toList()
        sdk.running = null
        sdk.report("ended", livingRoom)
        sdk.scheduler.advance(0)
        sdk.scheduler.advance(RemoteTargetConstants.RECEIVER_STOP_WAIT_MS)

        assertEquals(listOf(true), endedAtTheConnect)
        assertEquals(emptyList<TargetDevice>(), selectedAtTheConnect)
        assertEquals(listOf(true), sdk.ended)
        assertEquals(listOf(livingRoom), sdk.selected)
    }

    // A port let go during the wait (another one installed) still closes the receiver app it was asked to close.
    @Test
    fun aPortStoppedDuringTheWaitClosesTheReceiverAppAtOnce() {
        val sdk = Sdk()
        val port = playing(sdk, Events())

        port.disconnect(stopPlayback = true)
        port.stop()
        sdk.scheduler.advance(RemoteTargetConstants.RECEIVER_STOP_WAIT_MS)

        assertEquals(listOf("stop media", "end true"), sdk.asked)
    }

    @Test
    fun disconnectBeforeASessionStartedEndsTheRequest() {
        val sdk = Sdk()
        val events = Events()
        val port = sdk.port()
        port.start(events)

        port.disconnect(stopPlayback = false)

        assertTrue(sdk.ended.isEmpty())
        assertEquals(1, sdk.unselects)
        assertEquals(listOf(Triple("ended", null, null)), events.sessions)
    }

    // A Cancel while the receiver app launches. Ending a session still starting lets the launch go on, and the app
    // stayed open on the TV (bench, 04/11): the session is ended once it is up, which closes the app.
    @Test
    fun aCancelBeforeTheSessionIsUpStopsTheReceiverOnceItIs() {
        val sdk = Sdk()
        val port = launching(sdk, Events())

        port.disconnect(stopPlayback = true)
        val atTheCancel = sdk.ended.toList()
        sdk.running = RunningSession(livingRoom, connected = true)
        sdk.report("started", livingRoom)

        assertEquals(emptyList<Boolean>(), atTheCancel)
        // The route stays selected for the launch to finish: unselected, the SDK would end the session at once.
        assertEquals(0, sdk.unselects)
        assertEquals(listOf(true), sdk.ended)
    }

    // The hub hears the end at once: the rest of that launch is the port's own.
    @Test
    fun theCancelledLaunchNeverReachesTheHub() {
        val sdk = Sdk()
        val events = Events()
        val port = launching(sdk, events)

        port.disconnect(stopPlayback = true)
        sdk.running = RunningSession(livingRoom, connected = true)
        sdk.report("started", livingRoom)
        sdk.report("ending", livingRoom)
        sdk.running = null
        sdk.report("ended", livingRoom)

        assertEquals(listOf(Triple("starting", livingRoom, null), Triple("ended", livingRoom, null)), events.sessions)
        assertEquals(listOf(true), sdk.ended)
    }

    // Cancel, then another receiver at once: its route ends the first launch, whose end neither stops nor disturbs
    // the new connection.
    @Test
    fun aConnectionAfterACancelIsNotStopped() {
        val sdk = Sdk()
        val events = Events()
        val port = launching(sdk, events)

        port.disconnect(stopPlayback = true)
        port.connect(bedroom)
        sdk.report("started", livingRoom)
        sdk.report("ending", livingRoom)
        sdk.running = null
        sdk.report("ended", livingRoom, "Cast session status code 2155 (2155)", 2155)
        sdk.running = RunningSession(bedroom, connected = false)
        sdk.report("starting", bedroom)
        sdk.running = RunningSession(bedroom, connected = true)
        sdk.report("started", bedroom)

        assertEquals(listOf(livingRoom, bedroom), sdk.selected)
        assertTrue(sdk.ended.isEmpty())
        assertEquals(
            listOf("starting" to livingRoom, "ended" to livingRoom, "starting" to bedroom, "started" to bedroom),
            events.sessions.map { it.first to it.second },
        )
    }

    // Another receiver asked while the launch is on its way, then a Disconnect before that launch is up: its route is
    // let go, so the SDK starts nothing once the first launch has ended, and the hub hears only the end.
    @Test
    fun aDisconnectDuringASwitchFromALaunchLetsTheNextReceiverGo() {
        val sdk = Sdk()
        val events = Events()
        val port = launching(sdk, events)

        port.connect(bedroom)
        port.disconnect(stopPlayback = true)
        sdk.running = null
        sdk.report("ended", livingRoom, "Cast session status code 2155 (2155)", 2155)
        sdk.scheduler.advance(0)

        assertEquals(1, sdk.unselects)
        assertEquals(listOf(livingRoom, bedroom), sdk.selected)
        assertEquals(listOf("starting" to livingRoom, "ended" to livingRoom), events.sessions.map { it.first to it.second })
    }

    @Test
    fun aCancelledLaunchThatFailsLeavesNothingBehind() {
        val sdk = Sdk()
        val events = Events()
        val port = launching(sdk, events)

        port.disconnect(stopPlayback = true)
        sdk.running = null
        sdk.report("startFailed", livingRoom, "Cast session status code 2005 (2005)", 2005)
        // A later session on that receiver, from the SDK's own dialog say, is the hub's again, and it stays.
        sdk.running = RunningSession(livingRoom, connected = true)
        sdk.report("started", livingRoom)

        assertTrue(sdk.ended.isEmpty())
        assertEquals(
            listOf("starting" to livingRoom, "ended" to livingRoom, "started" to livingRoom),
            events.sessions.map { it.first to it.second },
        )
    }

    // Asked again before it was up, the launch goes on: the hub follows it again and nothing stops it.
    @Test
    fun aConnectionBackBeforeTheLaunchIsUpKeepsIt() {
        val sdk = Sdk()
        val events = Events()
        val port = launching(sdk, events)

        port.disconnect(stopPlayback = true)
        port.connect(livingRoom)
        sdk.running = RunningSession(livingRoom, connected = true)
        sdk.report("started", livingRoom)

        assertTrue(sdk.ended.isEmpty())
        assertEquals(Triple("started", livingRoom, null), events.sessions.last())
    }

    // Asked again while that session is being ended: its route is selected again after the end, as for a switch
    // back, and the end itself stays away from the hub.
    @Test
    fun aConnectionBackWhileTheCancelledSessionEndsWaitsForItsEnd() {
        val sdk = Sdk()
        val events = Events()
        val port = launching(sdk, events)

        port.disconnect(stopPlayback = true)
        sdk.running = RunningSession(livingRoom, connected = true)
        sdk.report("started", livingRoom)
        port.connect(livingRoom)
        val whileEnding = sdk.selected.toList()
        sdk.report("ending", livingRoom)
        sdk.running = null
        sdk.report("ended", livingRoom)
        sdk.scheduler.advance(0)

        assertEquals(listOf(livingRoom), whileEnding)
        assertEquals(listOf(livingRoom, livingRoom), sdk.selected)
        assertEquals(listOf(Triple("starting", livingRoom, null), Triple("ended", livingRoom, null)), events.sessions)
    }

    // A stop while the session is suspended reaches no receiver: ended then, the session left the TV playing (bench,
    // 05/11). It is sent once the session is back.
    @Test
    fun aStopWhileSuspendedReachesTheReceiverOnceItIsBack() {
        val sdk = Sdk().apply { running = RunningSession(livingRoom, connected = true) }
        val events = Events()
        val port = sdk.port()
        port.start(events)
        sdk.running = RunningSession(livingRoom, connected = false)
        sdk.report("suspended", livingRoom)

        port.disconnect(stopPlayback = true)
        val whileSuspended = sdk.ended.toList()
        sdk.running = RunningSession(livingRoom, connected = true)
        sdk.report("resumed", livingRoom)

        assertEquals(emptyList<Boolean>(), whileSuspended)
        assertEquals(listOf(true), sdk.ended)
        assertEquals(listOf("resumed", "suspended", "ended"), events.sessions.map { it.first })
    }

    // A receiver whose route is refused selects nothing, so nothing ends the cancelled launch either: its stop stays due.
    @Test
    fun aRefusedReceiverAfterACancelLeavesTheStopDue() {
        val sdk = Sdk()
        val events = Events()
        val port = launching(sdk, events)
        sdk.disabled = setOf(bedroom.id)

        port.disconnect(stopPlayback = true)
        port.connect(bedroom)
        sdk.running = RunningSession(livingRoom, connected = true)
        sdk.report("started", livingRoom)

        assertEquals(listOf(livingRoom), sdk.selected)
        assertEquals(Triple("startFailed", bedroom, GoogleCastTargetPort.RECEIVER_BUSY), events.sessions.last())
        assertEquals(listOf(true), sdk.ended)
    }

    // A receiver whose route is refused during a launch, then a Disconnect: the launch's route was let go as if the
    // switch had selected the other one, which ended the launch early and left the receiver app open on the TV.
    @Test
    fun aRefusedSwitchDuringALaunchLeavesTheStopDue() {
        val sdk = Sdk()
        val events = Events()
        val port = launching(sdk, events)
        sdk.disabled = setOf(bedroom.id)

        port.connect(bedroom)
        port.disconnect(stopPlayback = true)
        sdk.running = RunningSession(livingRoom, connected = true)
        sdk.report("started", livingRoom)

        assertEquals(0, sdk.unselects)
        assertEquals(listOf(true), sdk.ended)
    }

    // A disconnect without stop keeps its word once the session is up: an app this launch started closes at the
    // session's end anyway, one it joined goes on playing.
    @Test
    fun aCancelWithoutStopEndsTheSessionWithoutStop() {
        val sdk = Sdk()
        val port = launching(sdk, Events())

        port.disconnect(stopPlayback = false)
        val atTheCancel = sdk.ended.toList()
        sdk.running = RunningSession(livingRoom, connected = true)
        sdk.report("started", livingRoom)

        assertEquals(emptyList<Boolean>(), atTheCancel)
        assertEquals(listOf(false), sdk.ended)
    }

    @Test
    fun discoveryListsTheRoutesAndFollowsThem() {
        val sdk = Sdk().apply { routes = listOf(livingRoom) }
        val events = Events()
        val port = sdk.port()
        port.start(events)

        port.startDiscovery()
        port.startDiscovery()
        sdk.routes = listOf(livingRoom, bedroom)
        sdk.routeWatches.single()!!.invoke()

        assertEquals(listOf(listOf(livingRoom), listOf(livingRoom, bedroom)), events.deviceLists)
        assertEquals(listOf(livingRoom, bedroom), port.devices())
    }

    // Past MediaRouter's 30 s of active scan, Google Play services let the receivers it found go stale and dropped
    // the one a switch selected: a sheet left open 100 s stayed Connecting (bench, 02/12).
    @Test
    fun discoveryAsksForTheActiveScanAgainUntilItStops() {
        val sdk = Sdk()
        val port = sdk.port()
        port.start(Events())
        port.startDiscovery()

        sdk.scheduler.advance(RemoteTargetConstants.ACTIVE_SCAN_RENEW_MS)
        sdk.scheduler.advance(RemoteTargetConstants.ACTIVE_SCAN_RENEW_MS)
        assertEquals(2, sdk.scanRenewals)

        port.stopDiscovery()
        sdk.scheduler.advance(RemoteTargetConstants.ACTIVE_SCAN_RENEW_MS)
        assertEquals(2, sdk.scanRenewals)
        assertEquals(0, sdk.scheduler.pending)
    }

    // A stop reached from inside a renewal leaves none behind, which nothing would cancel any more.
    @Test
    fun discoveryStoppedDuringARenewalAsksNoMore() {
        val sdk = Sdk()
        val port = sdk.port()
        port.start(Events())
        port.startDiscovery()
        sdk.onRenew = { port.stopDiscovery() }

        sdk.scheduler.advance(RemoteTargetConstants.ACTIVE_SCAN_RENEW_MS)

        assertEquals(1, sdk.scanRenewals)
        assertEquals(0, sdk.scheduler.pending)
    }

    @Test
    fun stopLetsGoOfTheSdk() {
        val sdk = Sdk()
        val port = sdk.port()
        port.start(Events())
        port.startDiscovery()

        port.stop()

        assertNull(sdk.sessionWatches.last())
        assertNull(sdk.routeWatches.last())
        assertNull(sdk.volumeWatches.last())
    }
}
