package expo.modules.mpvplayer.cast.target

import expo.modules.mpvplayer.cast.engine.ManualScheduler
import expo.modules.mpvplayer.cast.playback.PlayOnAction
import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// The hub's one port over the Cast receivers and the Play On devices: one session between them, and a switch in the
// order the state machine expects.
class CombinedTargetPortTest {
    private val tv = TargetDevice("tv", "TV")
    private val web = TargetDevice("playon:web", "Browser", "Jellyfin Web", kind = TargetDevice.KIND_PLAYON)
    private val box = TargetDevice("playon:box", "Box", kind = TargetDevice.KIND_PLAYON, volume = false)

    private val scheduler = ManualScheduler()
    private val actions = mutableListOf<Pair<String?, PlayOnAction>>()
    private var now = 0L
    private val playOn = PlayOnTargetPort { now }.also { port -> port.onAction = { id, action -> actions += id to action } }
    private val cast = FakeTargetPort(known = listOf(tv))
    private val combined = CombinedTargetPort(playOn, scheduler.schedule)
    private val states = mutableListOf<Pair<TargetPhase, String?>>()
    private val hub = RemoteTargetHub().also { hub ->
        hub.install(combined)
        hub.addListener(object : RemoteTargetListener {
            override fun targetChanged(snapshot: RemoteTargetSnapshot) {
                states += snapshot.phase to snapshot.target?.id
            }

            override fun devicesChanged(devices: List<TargetDevice>) = Unit
        })
    }

    private fun setUp(withCast: Boolean = true) {
        playOn.setDevices(listOf(web, box))
        if (withCast) {
            combined.attachCast(cast)
            cast.discover(listOf(tv))
        }
    }

    private fun castUp() {
        hub.connect(tv.id)
        cast.emit("starting", tv)
        cast.emit("started", tv)
        states.clear()
    }

    @Test
    fun aPlayOnDeviceConnectsAtOnceWithoutCast() {
        setUp(withCast = false)

        assertTrue(hub.connect(web.id))

        assertEquals(TargetPhase.CONNECTED, hub.snapshot.phase)
        assertEquals(RemoteTarget(TargetDevice.KIND_PLAYON, web.id, "Browser", volume = true), hub.snapshot.target)
        assertEquals(listOf(web, box), hub.devices)
    }

    @Test
    fun theListsAreMerged() {
        setUp()

        assertEquals(listOf(tv, web, box), hub.devices)
    }

    @Test
    fun discoveryAsksBothAndACastPortThatJoinsLate() {
        hub.startDiscovery(RemoteTargetHub.APP_DISCOVERY)
        combined.attachCast(cast)

        assertEquals(listOf(null to PlayOnAction.Discover(true)), actions)
        assertTrue(cast.discovering)

        hub.stopDiscovery(RemoteTargetHub.APP_DISCOVERY)
        assertEquals(PlayOnAction.Discover(false), actions.last().second)
        assertTrue(!cast.discovering)
    }

    @Test
    fun aDisconnectLeavesThePlayOnDevicePlayingAndAStopStopsIt() {
        setUp()
        hub.connect(web.id)

        hub.disconnect(stopPlayback = false)

        assertTrue(actions.isEmpty())
        assertEquals(TargetPhase.NONE, hub.snapshot.phase)

        hub.connect(web.id)
        hub.disconnect(stopPlayback = true)

        assertEquals(listOf(web.id to PlayOnAction.Stop), actions)
    }

    // The receiver's session ends first: the state goes from it to the device, never to none.
    @Test
    fun aSwitchFromCastToPlayOnWaitsForTheCastSessionsEnd() {
        setUp()
        castUp()

        hub.connect(web.id)

        assertEquals(listOf(true), cast.disconnects)
        assertEquals(tv.id, hub.snapshot.target?.id)

        cast.emit("ending", tv)
        cast.emit("ended", tv)

        assertEquals(TargetPhase.CONNECTED, hub.snapshot.phase)
        assertEquals(web.id, hub.snapshot.target?.id)
        assertTrue(states.none { it.first == TargetPhase.NONE })
    }

    @Test
    fun aSwitchFromPlayOnToCastLeavesTheDevicePlaying() {
        setUp()
        hub.connect(web.id)

        hub.connect(tv.id)
        cast.emit("starting", tv)
        cast.emit("started", tv)

        assertTrue(actions.isEmpty())
        assertEquals(listOf(tv), cast.connects)
        assertEquals(tv.id, hub.snapshot.target?.id)
        assertEquals(TargetPhase.CONNECTED, hub.snapshot.phase)
        assertNull(playOn.current)
    }

    @Test
    fun aSwitchBetweenPlayOnDevicesLeavesTheFirstPlaying() {
        setUp()
        hub.connect(web.id)

        hub.connect(box.id)

        assertTrue(actions.isEmpty())
        assertEquals(box.id, hub.snapshot.target?.id)
        assertEquals(TargetPhase.CONNECTED, hub.snapshot.phase)
    }

    // The SDK takes the old route back only after its own cleanup of the session: a main loop turn later.
    @Test
    fun askedBackWhileTheCastSessionEndsItConnectsAgainATurnLater() {
        setUp()
        castUp()
        hub.connect(web.id)

        hub.connect(tv.id)
        cast.emit("ended", tv)

        assertEquals(listOf(tv), cast.connects)
        scheduler.advance(0)
        assertEquals(listOf(tv, tv), cast.connects)
        assertNull(playOn.current)
    }

    @Test
    fun aCancelDuringTheSwitchDropsTheDeviceAsked() {
        setUp()
        castUp()
        hub.connect(web.id)

        hub.disconnect(stopPlayback = true)
        cast.emit("ended", tv)

        assertEquals(TargetPhase.NONE, hub.snapshot.phase)
        assertNull(playOn.current)
    }

    // Nothing promises the SDK reports the end: the switch is given up, and the session stays.
    @Test
    fun aCastSessionThatNeverEndsGivesTheSwitchUp() {
        setUp()
        castUp()
        hub.connect(web.id)

        scheduler.advance(RemoteTargetConstants.SESSION_END_WAIT_MS + RemoteTargetConstants.RECEIVER_STOP_WAIT_MS)

        assertEquals(tv.id, hub.snapshot.target?.id)
        assertEquals(CombinedTargetPort.END_NEVER_CAME, hub.snapshot.error)
        assertEquals(web.id, hub.snapshot.failedTarget?.id)
        cast.emit("ended", tv)
        assertNull(playOn.current)
    }

    // Left at its end, the session would take no volume and no mute.
    @Test
    fun aCastSessionThatOnlySaysItEndsIsUpAgainOnceTheSwitchIsGivenUp() {
        setUp()
        castUp()
        hub.connect(web.id)
        cast.emit("ending", tv)

        scheduler.advance(RemoteTargetConstants.SESSION_END_WAIT_MS + RemoteTargetConstants.RECEIVER_STOP_WAIT_MS)

        assertEquals(TargetPhase.CONNECTED, hub.snapshot.phase)
        assertEquals(tv.id, hub.snapshot.target?.id)
        assertEquals(web.id, hub.snapshot.failedTarget?.id)
    }

    @Test
    fun aDeviceGoneDuringTheSwitchFails() {
        setUp()
        castUp()
        hub.connect(web.id)
        playOn.setDevices(emptyList())

        cast.emit("ended", tv)

        assertEquals(TargetPhase.NONE, hub.snapshot.phase)
        assertEquals(PlayOnTargetPort.DEVICE_GONE, hub.snapshot.error)
        assertEquals(web.id, hub.snapshot.failedTarget?.id)
    }

    // A refused switch keeps the receiver that holds, and that one is still ended for a Play On device.
    @Test
    fun aRefusedCastSwitchStillLeavesTheSessionToEnd() {
        val other = TargetDevice("other", "Other")
        setUp()
        cast.discover(listOf(tv, other))
        castUp()
        hub.connect(other.id)
        cast.emit("startFailed", other, "refused")

        hub.connect(web.id)

        assertEquals(listOf(true), cast.disconnects)
    }

    @Test
    fun aCastSessionTheSdkResumesTakesTheTargetOver() {
        setUp()
        hub.connect(web.id)

        cast.emit("resumed", tv)

        assertNull(playOn.current)
        assertEquals(tv.id, hub.snapshot.target?.id)
        assertTrue(actions.isEmpty())
    }

    @Test
    fun aLostDeviceEndsItsSessionAsALostOne() {
        setUp()
        hub.connect(web.id)

        playOn.endSession(box.id, "gone")
        assertEquals(TargetPhase.CONNECTED, hub.snapshot.phase)

        playOn.endSession(web.id, "gone")

        assertEquals(TargetPhase.NONE, hub.snapshot.phase)
        assertEquals("gone", hub.snapshot.error)
        assertTrue(hub.snapshot.lost)
    }

    @Test
    fun volumeGoesToThePortThatHoldsTheSession() {
        setUp()
        hub.connect(web.id)

        hub.setVolume(0.4)
        hub.setMuted(true)

        assertEquals(listOf(web.id to PlayOnAction.Volume(0.4), web.id to PlayOnAction.Mute(true)), actions)
        assertTrue(cast.volumes.isEmpty())
        playOn.volumeReported(box.id, 0.9, false)
        assertNull(hub.snapshot.volume)
        playOn.volumeReported(web.id, 0.4, true)
        assertEquals(0.4, hub.snapshot.volume)
        assertTrue(hub.snapshot.muted)
    }

    // A key held down presses faster than JS says each level back.
    @Test
    fun aVolumePressStartsFromTheLevelOfTheOneBefore() {
        setUp()
        hub.connect(web.id)
        playOn.volumeReported(web.id, 0.5, false)

        hub.setVolume(0.55)
        assertEquals(0.55, hub.snapshot.volume)
        hub.setVolume(0.6)
        playOn.volumeReported(web.id, 0.55, false)
        assertEquals(0.6, hub.snapshot.volume)

        playOn.volumeReported(web.id, 0.6, false)
        // Changed on the device itself.
        playOn.volumeReported(web.id, 0.3, false)
        assertEquals(0.3, hub.snapshot.volume)
    }

    @Test
    fun aLevelTheDeviceDoesNotTakeGivesWayToItsOwn() {
        setUp()
        hub.connect(web.id)
        playOn.volumeReported(web.id, 0.5, false)

        hub.setVolume(0.9)
        now += PlayerConstants.PLAY_ON_VOLUME_ECHO_MS
        playOn.volumeReported(web.id, 0.5, false)

        assertEquals(0.5, hub.snapshot.volume)
    }
}
