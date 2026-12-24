package expo.modules.mpvplayer.cast.target

import expo.modules.mpvplayer.cast.engine.ManualScheduler
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// The hub holds the target for the whole process and talks to the SDK through a port: what it
// publishes and what it asks the port are the contract the module, the probe and the fake devices
// rely on. The same cases as RemoteTargetTests.swift.
class RemoteTargetHubTest {
    private val livingRoom = TargetDevice("device-a", "Living room")
    private val bedroom = TargetDevice("device-b", "Bedroom")

    private class Recording : RemoteTargetListener {
        val targets = mutableListOf<RemoteTargetSnapshot>()
        val deviceLists = mutableListOf<List<TargetDevice>>()
        val stopping = mutableListOf<TargetDevice>()
        var onTarget: (RemoteTargetSnapshot) -> Unit = {}

        override fun receiverStopping(device: TargetDevice) {
            stopping += device
        }

        override fun targetChanged(snapshot: RemoteTargetSnapshot) {
            targets += snapshot
            onTarget(snapshot)
        }

        override fun devicesChanged(devices: List<TargetDevice>) {
            deviceLists += devices
        }
    }

    private fun connected(port: FakeTargetPort): RemoteTargetHub {
        val hub = RemoteTargetHub()
        hub.install(port)
        port.emit("started", livingRoom)
        return hub
    }

    @Test
    fun aSessionAlreadyRunningAtInstallIsConnected() {
        val hub = RemoteTargetHub()

        hub.install(FakeTargetPort(atStart = listOf(Triple("resumed", livingRoom, null))))

        assertEquals(TargetPhase.CONNECTED, hub.snapshot.phase)
        assertEquals(RemoteTarget.cast(livingRoom), hub.snapshot.target)
    }

    // The sheet reads a cause by its family; the SDK's own text goes to the log.
    @Test
    fun aFailureIsLoggedWithItsCause() {
        val port = FakeTargetPort(known = listOf(livingRoom))
        val hub = connected(port)
        val lines = mutableListOf<String>()
        hub.log = { lines += it }

        port.emit("ended", livingRoom, "Cast session status code 2155 (2155)")
        port.emit("started", livingRoom)

        assertEquals(1, lines.size)
        assertTrue(lines.single().contains("Cast session status code 2155 (2155)"))
    }

    @Test
    fun aClearedFailureIsPublished() {
        val port = FakeTargetPort(known = listOf(livingRoom))
        val hub = connected(port)
        port.emit("ended", livingRoom, "lost")
        val listener = Recording()
        hub.addListener(listener)

        hub.clearFailure()

        assertEquals(listOf(RemoteTargetSnapshot.NONE), listener.targets)
        assertNull(hub.snapshot.error)
    }

    @Test
    fun anUnknownDeviceIsRefusedWithoutAStateChange() {
        val hub = RemoteTargetHub()
        val port = FakeTargetPort(known = listOf(livingRoom))
        hub.install(port)
        val listener = Recording()
        hub.addListener(listener)

        assertFalse(hub.connect("missing"))
        assertTrue(port.connects.isEmpty())
        assertTrue(listener.targets.isEmpty())
        assertEquals(RemoteTargetSnapshot.NONE, hub.snapshot)
    }

    @Test
    fun connectingAKnownDeviceAnnouncesItThenAsksThePort() {
        val hub = RemoteTargetHub()
        val port = FakeTargetPort(known = listOf(livingRoom, bedroom))
        hub.install(port)
        val listener = Recording()
        val askedBeforeTheAnnounce = mutableListOf<Int>()
        listener.onTarget = { askedBeforeTheAnnounce += port.connects.size }
        hub.addListener(listener)

        assertTrue(hub.connect(bedroom.id))

        assertEquals(listOf(RemoteTargetSnapshot(TargetPhase.CONNECTING, RemoteTarget.cast(bedroom), false, null)), listener.targets)
        assertEquals(listOf(0), askedBeforeTheAnnounce)
        assertEquals(listOf(bedroom), port.connects)
    }

    @Test
    fun anotherDeviceWhileConnectedGoesToThePortAndTheSdkEventsFollow() {
        val port = FakeTargetPort(known = listOf(livingRoom, bedroom))
        val hub = connected(port)

        assertTrue(hub.connect(bedroom.id))

        assertEquals(listOf(bedroom), port.connects)
        assertEquals(RemoteTarget.cast(livingRoom), hub.snapshot.target)
    }

    // Focus 4 on the order nothing guarantees: the old session's end lands after the new one started.
    @Test
    fun aSwitchWhoseOldEndArrivesLateLandsOnTheNewDevice() {
        val port = FakeTargetPort(known = listOf(livingRoom, bedroom))
        val hub = connected(port)
        val listener = Recording()
        hub.addListener(listener)

        port.emit("ending", livingRoom)
        port.emit("starting", bedroom)
        port.emit("ended", livingRoom)
        port.emit("started", bedroom)

        assertEquals(
            listOf(TargetPhase.ENDING, TargetPhase.CONNECTING, TargetPhase.CONNECTED),
            listener.targets.map { it.phase },
        )
        assertEquals(listOf(RemoteTarget.cast(livingRoom), RemoteTarget.cast(bedroom), RemoteTarget.cast(bedroom)), listener.targets.map { it.target })
    }

    // What a device does on a switch (Android, status 2155 on the old session): no none in between.
    @Test
    fun aSwitchPublishesNoNoneBetweenTheReceivers() {
        val port = FakeTargetPort(known = listOf(livingRoom, bedroom))
        val hub = connected(port)
        val listener = Recording()
        hub.addListener(listener)

        assertTrue(hub.connect(bedroom.id))
        port.emit("ending", livingRoom)
        port.emit("ended", livingRoom, "Cast session status code 2155 (2155)")
        port.emit("starting", bedroom)
        port.emit("started", bedroom)

        assertEquals(listOf(TargetPhase.ENDING, TargetPhase.CONNECTING, TargetPhase.CONNECTED), listener.targets.map { it.phase })
        assertTrue(listener.targets.all { it.error == null })
    }

    @Test
    fun aDisconnectDuringASwitchEndsForGood() {
        val port = FakeTargetPort(known = listOf(livingRoom, bedroom))
        val hub = connected(port)

        hub.connect(bedroom.id)
        hub.disconnect(stopPlayback = true)
        port.emit("ended", livingRoom)

        assertEquals(RemoteTargetSnapshot.NONE, hub.snapshot)
    }

    @Test
    fun theDeviceAlreadyConnectedAsksNothing() {
        val port = FakeTargetPort(known = listOf(livingRoom))
        val hub = connected(port)

        assertTrue(hub.connect(livingRoom.id))

        assertTrue(port.connects.isEmpty())
    }

    // The Android SDK selects the asked route back; the iOS port starts it once its session has ended.
    @Test
    fun askingTheConnectedReceiverAgainDuringASwitchReachesThePort() {
        val port = FakeTargetPort(known = listOf(livingRoom, bedroom))
        val hub = connected(port)

        hub.connect(bedroom.id)
        assertTrue(hub.connect(livingRoom.id))

        assertEquals(listOf(bedroom, livingRoom), port.connects)
    }

    // Asked back while a switch waited for its session's end, which never came: the port gave up with a
    // start failure, and the state claimed a new start the port no longer had.
    @Test
    fun aSwitchBackWhoseEndNeverCameKeepsTheSessionWithTheCause() {
        val port = FakeTargetPort(known = listOf(livingRoom, bedroom))
        val hub = connected(port)

        hub.connect(bedroom.id)
        hub.connect(livingRoom.id)
        port.emit("startFailed", livingRoom, error = "no end")

        assertEquals(TargetPhase.CONNECTED, hub.snapshot.phase)
        assertEquals(livingRoom.id, hub.snapshot.target?.id)
        assertEquals("no end", hub.snapshot.error)
    }

    // The same once the old session said it was ending: the state stayed on that end, with the cause, for a session
    // that never ended.
    @Test
    fun aSwitchBackAfterItsEndingWhoseEndNeverCameKeepsTheSessionWithTheCause() {
        val port = FakeTargetPort(known = listOf(livingRoom, bedroom))
        val hub = connected(port)

        hub.connect(bedroom.id)
        port.emit("ending", livingRoom)
        hub.connect(livingRoom.id)
        port.emit("startFailed", livingRoom, error = "no end")

        assertEquals(TargetPhase.CONNECTED, hub.snapshot.phase)
        assertEquals(livingRoom.id, hub.snapshot.target?.id)
        assertEquals("no end", hub.snapshot.error)
    }

    @Test
    fun aReplacedPortForgetsTheOldPortsDevices() {
        val hub = RemoteTargetHub()
        val first = FakeTargetPort()
        hub.install(first)
        first.discover(listOf(livingRoom))
        val heard = Recording().also { hub.addListener(it) }

        hub.install(FakeTargetPort())

        assertTrue(hub.devices.isEmpty())
        assertEquals(listOf(emptyList<TargetDevice>()), heard.deviceLists)
    }

    // The module tells JS the end came from a disconnect that asked to keep the receiver: whether the TV still
    // plays depends on who launched it, so the stop reporter checks before it reports.
    @Test
    fun aDisconnectWithoutStopMarksTheEnd() {
        val port = FakeTargetPort(known = listOf(livingRoom))
        val hub = connected(port)

        hub.disconnect(stopPlayback = false)
        port.emit("ending", livingRoom)
        port.emit("ended", livingRoom)
        val afterTheEnd = hub.disconnectedWithoutStop

        assertEquals(listOf(false), port.disconnects)
        assertTrue(afterTheEnd)
    }

    @Test
    fun theNextConnectClearsTheMark() {
        val port = FakeTargetPort(known = listOf(livingRoom))
        val hub = connected(port)
        hub.disconnect(stopPlayback = false)
        port.emit("ended", livingRoom)

        hub.connect(livingRoom.id)
        val afterConnect = hub.disconnectedWithoutStop
        hub.disconnect(stopPlayback = false)
        port.emit("ended", livingRoom)
        // A session the SDK's own dialog starts clears it too.
        port.emit("starting", livingRoom)

        assertFalse(afterConnect)
        assertFalse(hub.disconnectedWithoutStop)
    }

    // A disconnect the SDK refused, or a session that came back, is no end of that disconnect any more.
    @Test
    fun aKeptOrResumedSessionClearsTheMark() {
        val port = FakeTargetPort(known = listOf(livingRoom))
        val hub = connected(port)

        hub.disconnect(stopPlayback = false)
        port.emit("endRefused", livingRoom, "kept")
        val afterTheRefusal = hub.disconnectedWithoutStop
        hub.disconnect(stopPlayback = false)
        port.emit("suspended", livingRoom)
        port.emit("resumed", livingRoom)

        assertFalse(afterTheRefusal)
        assertFalse(hub.disconnectedWithoutStop)
    }

    // A connection back before the end that disconnect asked for: that end still carries the mark, since the receiver
    // may still play the session; the connection after it clears it.
    @Test
    fun aConnectionBeforeTheEndLeavesTheMarkToThatEnd() {
        val port = FakeTargetPort(known = listOf(livingRoom))
        val hub = connected(port)

        hub.disconnect(stopPlayback = false)
        hub.connect(livingRoom.id)
        port.emit("ended", livingRoom)
        val atTheEnd = hub.disconnectedWithoutStop
        hub.connect(livingRoom.id)

        assertTrue(atTheEnd)
        assertFalse(hub.disconnectedWithoutStop)
    }

    // A connection to another receiver before that end: the port ends the session with a stop on its way to it, and
    // that end still carried the mark.
    @Test
    fun aConnectionToAnotherReceiverBeforeTheEndClearsTheMark() {
        val port = FakeTargetPort(known = listOf(livingRoom, bedroom))
        val hub = connected(port)

        hub.disconnect(stopPlayback = false)
        hub.connect(bedroom.id)
        port.emit("ended", livingRoom)

        assertFalse(hub.disconnectedWithoutStop)
    }

    @Test
    fun aStopLeavesNoMark() {
        val port = FakeTargetPort(known = listOf(livingRoom))
        val hub = connected(port)

        hub.disconnect(stopPlayback = true)
        port.emit("ended", livingRoom)

        assertFalse(hub.disconnectedWithoutStop)
    }

    @Test
    fun theHubBoundsTheLevelItSends() {
        val port = FakeTargetPort(known = listOf(livingRoom))
        val hub = connected(port)

        hub.setVolume(-0.2)
        hub.setVolume(1.4)
        hub.setMuted(true)

        assertEquals(listOf(0.0, 1.0), port.volumes)
        assertEquals(listOf(true), port.mutes)
    }

    @Test
    fun aVolumeAskedWithNoTargetReachesNoPort() {
        val port = FakeTargetPort(known = listOf(livingRoom))
        val hub = RemoteTargetHub().also { it.install(port) }

        hub.setVolume(0.5)
        hub.setMuted(true)

        assertTrue(port.volumes.isEmpty())
        assertTrue(port.mutes.isEmpty())
    }

    @Test
    fun aVolumeThePortReportsIsPublished() {
        val port = FakeTargetPort(known = listOf(livingRoom))
        val hub = connected(port)

        port.events?.volumeChanged(0.3, true)

        assertEquals(0.3, hub.snapshot.volume)
        assertTrue(hub.snapshot.muted)
    }

    // Android only: a mute another sender set on the device is one the app's stream mute cannot lift, so the sheet
    // needs to know.
    @Test
    fun theSnapshotKeepsTheDeviceMute() {
        val port = FakeTargetPort(known = listOf(livingRoom))
        val hub = connected(port)

        port.events?.volumeChanged(0.5, true, deviceMuted = true)

        assertTrue(hub.snapshot.deviceMuted)
        assertTrue(hub.snapshot.muted)
    }

    @Test
    fun onlyChangesReachTheListeners() {
        val hub = RemoteTargetHub()
        val port = FakeTargetPort()
        hub.install(port)
        val listener = Recording()
        hub.addListener(listener)

        port.emit("starting", livingRoom)
        port.emit("starting", livingRoom)

        assertEquals(1, listener.targets.size)
    }

    @Test
    fun devicesFollowThePort() {
        val hub = RemoteTargetHub()
        val port = FakeTargetPort()
        hub.install(port)
        val listener = Recording()
        hub.addListener(listener)

        port.discover(listOf(livingRoom, bedroom))
        port.discover(listOf(livingRoom, bedroom))

        assertEquals(listOf(livingRoom, bedroom), hub.devices)
        assertEquals(listOf(listOf(livingRoom, bedroom)), listener.deviceLists)
    }

    // getDevices answered nothing before discovery ran, and still does.
    @Test
    fun noDeviceIsListedBeforeDiscovery() {
        val hub = RemoteTargetHub()

        hub.install(FakeTargetPort(known = listOf(livingRoom)))

        assertTrue(hub.devices.isEmpty())
    }

    // A Stop's wait on the receiver: JS hears which receiver's stop to look for on the server, and tells it back.
    @Test
    fun aReceiverStopGoesBothWaysThroughTheHub() {
        val port = FakeTargetPort()
        val hub = connected(port)
        val heard = Recording()
        hub.addListener(heard)

        port.events?.receiverStopping(livingRoom)
        hub.receiverStopReported(livingRoom.id)

        assertEquals(listOf(livingRoom), heard.stopping)
        assertEquals(listOf(livingRoom.id), port.stopReports)
    }

    // A port the hub replaced has no wait the module could be told about.
    @Test
    fun aReplacedPortsReceiverStopIsNotHeard() {
        val first = FakeTargetPort()
        val hub = connected(first)
        val heard = Recording()
        hub.addListener(heard)
        val stale = first.events

        hub.install(FakeTargetPort())
        stale?.receiverStopping(livingRoom)

        assertTrue(heard.stopping.isEmpty())
    }

    @Test
    fun disconnectGoesToThePortAndWaitsForItsEvents() {
        val port = FakeTargetPort(known = listOf(livingRoom))
        val hub = connected(port)

        hub.disconnect(stopPlayback = true)

        assertEquals(listOf(true), port.disconnects)
        assertEquals(TargetPhase.CONNECTED, hub.snapshot.phase)
    }

    @Test
    fun discoveryGoesToThePort() {
        val hub = RemoteTargetHub()
        val port = FakeTargetPort()
        hub.install(port)

        hub.startDiscovery(RemoteTargetHub.APP_DISCOVERY)
        assertTrue(port.discovering)
        hub.stopDiscovery(RemoteTargetHub.APP_DISCOVERY)
        assertFalse(port.discovering)
    }

    // The probe used to stop the discovery the header's Cast button had started, and nothing started it again.
    @Test
    fun aStopFromOneOwnerKeepsAnotherOwnersDiscovery() {
        val hub = RemoteTargetHub()
        val port = FakeTargetPort()
        hub.install(port)

        hub.startDiscovery(RemoteTargetHub.APP_DISCOVERY)
        hub.startDiscovery(RemoteTargetHub.PROBE_DISCOVERY)
        hub.stopDiscovery(RemoteTargetHub.PROBE_DISCOVERY)
        assertTrue(port.discovering)
        hub.stopDiscovery(RemoteTargetHub.APP_DISCOVERY)
        assertFalse(port.discovering)
    }

    // A scan keeps the route selector it started with: after a receiver change it starts again under the new one.
    @Test
    fun aReceiverChangeRestartsTheDiscoveryInProgress() {
        val hub = RemoteTargetHub()
        val port = FakeTargetPort()
        hub.install(port)

        hub.startDiscovery(RemoteTargetHub.APP_DISCOVERY)
        hub.restartDiscovery()
        assertTrue(port.discovering)
        // The SDK port ignores a start while it discovers: a restart without the stop keeps the old selector.
        assertEquals(listOf("start", "stop", "start"), port.discoveryCalls)
    }

    @Test
    fun aReceiverChangeStartsNoDiscoveryNobodyAsked() {
        val hub = RemoteTargetHub()
        val port = FakeTargetPort()
        hub.install(port)

        hub.restartDiscovery()
        assertFalse(port.discovering)
        assertEquals(0, port.discoveryStarts)
    }

    @Test
    fun anOwnerAskingTwiceStopsOnce() {
        val hub = RemoteTargetHub()
        val port = FakeTargetPort()
        hub.install(port)

        hub.startDiscovery(RemoteTargetHub.APP_DISCOVERY)
        hub.startDiscovery(RemoteTargetHub.APP_DISCOVERY)
        hub.stopDiscovery(RemoteTargetHub.APP_DISCOVERY)
        assertFalse(port.discovering)
    }

    @Test
    fun aNewPortRunsTheDiscoveryStillAsked() {
        val hub = RemoteTargetHub()
        hub.install(FakeTargetPort())
        hub.startDiscovery(RemoteTargetHub.APP_DISCOVERY)
        val next = FakeTargetPort()

        hub.install(next)

        assertTrue(next.discovering)
    }

    @Test
    fun aRemovedListenerHearsNothing() {
        val hub = RemoteTargetHub()
        val port = FakeTargetPort()
        hub.install(port)
        val listener = Recording()
        val remove = hub.addListener(listener)

        remove()
        port.emit("started", livingRoom)

        assertTrue(listener.targets.isEmpty())
    }

    @Test
    fun theSamePortInstalledTwiceStartsOnce() {
        val hub = RemoteTargetHub()
        val port = FakeTargetPort()

        hub.install(port)
        hub.install(port)

        assertEquals(1, port.starts)
    }

    @Test
    fun aNewPortReplacesTheOldOneAndItsTarget() {
        val first = FakeTargetPort(atStart = listOf(Triple("started", livingRoom, null)))
        val second = FakeTargetPort()
        val hub = RemoteTargetHub()
        hub.install(first)
        val listener = Recording()
        hub.addListener(listener)
        val stale = first.events

        hub.install(second)
        stale?.sessionEvent("started", bedroom, null)

        assertTrue(first.stopped)
        assertEquals(1, second.starts)
        assertEquals(RemoteTargetSnapshot.NONE, hub.snapshot)
        assertEquals(listOf(RemoteTargetSnapshot.NONE), listener.targets)
    }

    private fun bounded(port: FakeTargetPort, hub: RemoteTargetHub = RemoteTargetHub().also { it.install(port) }) =
        ManualScheduler().also { hub.schedule = it.schedule } to hub

    // A connection the SDK leaves without an answer read Connecting for good: a TV gone at the touch (bench, 02/12).
    // Past the bound the hub gives it up, the port's end and the cause landing as one change, so a Play waiting on
    // the connection reads the cause and not a cancel.
    @Test
    fun aConnectionWithNoAnswerIsGivenUpWithItsCause() {
        val port = FakeTargetPort(known = listOf(livingRoom), endsOnDisconnect = true)
        val (scheduler, hub) = bounded(port)
        val listener = Recording()
        hub.addListener(listener)

        hub.connect(livingRoom.id)
        scheduler.advance(RemoteTargetConstants.CONNECT_TIMEOUT_MS / 2)
        // The SDK saying it starts is no answer: the bound still counts from the request.
        port.emit("starting", livingRoom)
        scheduler.advance(RemoteTargetConstants.CONNECT_TIMEOUT_MS / 2 - 1)
        assertEquals(TargetPhase.CONNECTING, hub.snapshot.phase)
        scheduler.advance(1)

        assertEquals(listOf(true), port.disconnects)
        assertEquals(TargetPhase.NONE, hub.snapshot.phase)
        assertEquals(RemoteTargetHub.CONNECT_TIMED_OUT, hub.snapshot.error)
        assertEquals(RemoteTarget.cast(livingRoom), hub.snapshot.failedTarget)
        assertEquals(listOf(TargetPhase.CONNECTING, TargetPhase.NONE), listener.targets.map { it.phase })
    }

    // The bench case: the switch ended the session it left, and the TV it went to never answered.
    @Test
    fun aSwitchWithNoAnswerAfterTheOldEndIsGivenUp() {
        val port = FakeTargetPort(known = listOf(livingRoom, bedroom), endsOnDisconnect = true)
        val (scheduler, hub) = bounded(port, connected(port))

        hub.connect(bedroom.id)
        port.emit("ended", livingRoom, "Cast session status code 2155 (2155)")
        assertEquals(TargetPhase.CONNECTING, hub.snapshot.phase)
        scheduler.advance(RemoteTargetConstants.CONNECT_TIMEOUT_MS)

        assertEquals(listOf(true), port.disconnects)
        assertEquals(TargetPhase.NONE, hub.snapshot.phase)
        assertEquals(RemoteTargetHub.CONNECT_TIMED_OUT, hub.snapshot.error)
        assertEquals(RemoteTarget.cast(bedroom), hub.snapshot.failedTarget)
    }

    // A session the SDK already holds ends in its own time, or not at all: the hub says no TV only once that end came.
    @Test
    fun aGiveUpThePortDoesNotEndAtOnceFollowsThePort() {
        val port = FakeTargetPort(known = listOf(livingRoom))
        val (scheduler, hub) = bounded(port)

        hub.connect(livingRoom.id)
        scheduler.advance(RemoteTargetConstants.CONNECT_TIMEOUT_MS)

        assertEquals(listOf(true), port.disconnects)
        assertEquals(TargetPhase.CONNECTING, hub.snapshot.phase)
        assertNull(hub.snapshot.error)
        port.emit("ended", livingRoom)
        assertEquals(TargetPhase.NONE, hub.snapshot.phase)
    }

    // Each request gets the whole bound: a TV asked while another still connects is not cut short by the first's.
    @Test
    fun aRequestWhileAnotherConnectsRestartsTheBound() {
        val port = FakeTargetPort(known = listOf(livingRoom, bedroom), endsOnDisconnect = true)
        val (scheduler, hub) = bounded(port)

        hub.connect(livingRoom.id)
        scheduler.advance(RemoteTargetConstants.CONNECT_TIMEOUT_MS - 5_000)
        hub.connect(bedroom.id)
        scheduler.advance(RemoteTargetConstants.CONNECT_TIMEOUT_MS - 1)
        assertTrue(port.disconnects.isEmpty())
        scheduler.advance(1)

        assertEquals(listOf(true), port.disconnects)
        assertEquals(TargetPhase.NONE, hub.snapshot.phase)
    }

    @Test
    fun aSlowConnectionThatComesInTimeIsLeftAlone() {
        val port = FakeTargetPort(known = listOf(livingRoom), endsOnDisconnect = true)
        val (scheduler, hub) = bounded(port)

        hub.connect(livingRoom.id)
        scheduler.advance(RemoteTargetConstants.CONNECT_TIMEOUT_MS - 1)
        port.emit("started", livingRoom)
        scheduler.advance(RemoteTargetConstants.CONNECT_TIMEOUT_MS)

        assertTrue(port.disconnects.isEmpty())
        assertEquals(TargetPhase.CONNECTED, hub.snapshot.phase)
        assertEquals(0, scheduler.pending)
    }

    // A suspended session is the SDK's to bring back or end: it ends one itself 26 to 28 s after a TV is unplugged.
    @Test
    fun aSessionReconnectingIsLeftToTheSdk() {
        val port = FakeTargetPort(known = listOf(livingRoom), endsOnDisconnect = true)
        val (scheduler, hub) = bounded(port, connected(port))

        port.emit("suspended", livingRoom)
        scheduler.advance(RemoteTargetConstants.CONNECT_TIMEOUT_MS * 2)

        assertTrue(port.disconnects.isEmpty())
        assertTrue(hub.snapshot.reconnecting)
    }
}
