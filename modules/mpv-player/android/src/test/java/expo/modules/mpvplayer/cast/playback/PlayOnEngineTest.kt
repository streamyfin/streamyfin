package expo.modules.mpvplayer.cast.playback

import expo.modules.mpvplayer.cast.ReceiverChannelHub
import expo.modules.mpvplayer.cast.engine.CastLoadResult
import expo.modules.mpvplayer.cast.engine.ManualScheduler
import expo.modules.mpvplayer.cast.engine.RecordingDelegate
import expo.modules.mpvplayer.cast.receiver.ReceiverItem
import expo.modules.mpvplayer.cast.receiver.ReceiverLoadError
import expo.modules.mpvplayer.cast.receiver.ReceiverLoadOutcome
import expo.modules.mpvplayer.cast.receiver.ReceiverPlayRequest
import expo.modules.mpvplayer.cast.receiver.ReceiverServer
import expo.modules.mpvplayer.cast.target.PlayOnTargetPort
import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import expo.modules.mpvplayer.nativeplayer.engine.RemotePhase
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// The engine of another Jellyfin client: it holds what JS publishes and turns each press into one action.
class PlayOnEngineTest {
    private var now = 0.0
    private val scheduler = ManualScheduler()
    private val actions = mutableListOf<PlayOnAction>()
    private val delegate = RecordingDelegate()
    private val results = mutableListOf<CastLoadResult>()
    private val engine = PlayOnEngine("playon:web", { now }, scheduler.schedule) { actions += it }.also { it.delegate = delegate }
    private val server = ReceiverServer("https://jellyfin.example.test", "tok-123", "user-1", "Bench TV")
    private val request = ReceiverPlayRequest(listOf(ReceiverItem("film")), startPositionTicks = 0)

    private fun record(
        phase: String = "playing",
        at: Double = 10.0,
        item: String? = "film",
        seek: Boolean = true,
    ) = PlayOnPlaybackRecord().also {
        it.deviceId = "playon:web"
        it.phase = phase
        it.positionSec = at
        it.durationSec = 240.0
        it.itemId = item
        it.title = "Film"
        it.audioIndex = 1
        it.capabilities = PlayOnCapabilitiesRecord().also { capabilities ->
            capabilities.seek = seek
            capabilities.skip = true
            capabilities.subtitleTracks = true
            capabilities.audioTracks = true
            capabilities.navigate = true
            capabilities.text = true
            capabilities.message = true
        }
    }

    @Test
    fun beforeTheFirstRecordItOffersNothing() {
        assertEquals(PlayOnCapabilities(), engine.capabilities)
        assertEquals(RemotePhase.NONE, engine.phase)
        assertTrue(engine.isPausedState)
    }

    @Test
    fun itShowsWhatJsPublished() {
        var changes = 0
        engine.onStateChanged = { changes += 1 }

        engine.publish(record())

        assertEquals(RemotePhase.PLAYING, engine.phase)
        assertEquals("film", engine.currentItemId)
        assertEquals("Film", engine.mediaTitle)
        assertEquals(1, engine.getCurrentAudioTrack())
        assertFalse(engine.isPausedState)
        assertEquals(listOf(10.0), delegate.positions)
        assertEquals(1, delegate.readyToSeek)
        assertEquals(1, changes)
    }

    @Test
    fun aPressSendsOneActionAndChangesNothing() {
        engine.publish(record())

        engine.togglePause()
        engine.skipToNext()
        engine.disableSubtitles()
        engine.setAudioTrack(2)
        engine.command("Select")
        engine.sendText("a")
        engine.sendMessage("b")

        assertEquals(
            listOf(
                PlayOnAction.Pause,
                PlayOnAction.Next,
                PlayOnAction.Subtitle(-1),
                PlayOnAction.Audio(2),
                PlayOnAction.Command("Select"),
                PlayOnAction.Text("a"),
                PlayOnAction.Message("b"),
            ),
            actions,
        )
        assertFalse(engine.isPausedState)
    }

    @Test
    fun aPressTheDeviceLeavesOutSendsNothing() {
        engine.publish(record().also { it.capabilities = PlayOnCapabilitiesRecord() })

        engine.skipToNext()
        engine.skipToPrevious()
        engine.setAudioTrack(2)
        engine.disableSubtitles()
        engine.setMute(true)
        engine.setTargetVolume(0.5)
        engine.command("Select")
        engine.command("ToggleShuffle")
        engine.sendText("a")
        engine.sendMessage("b")

        assertTrue(actions.isEmpty())
    }

    @Test
    fun aSeekIsHeldUntilTheDeviceReportsNearIt() {
        engine.publish(record())

        engine.seekToTracked(90.0, exact = false, requestId = 7)
        engine.publish(record(at = 11.0))

        assertEquals(90.0, engine.currentPosition, 0.0)
        engine.publish(record(at = 90.0 + PlayerConstants.PLAY_ON_SEEK_SETTLE_SEC))
        assertEquals(listOf(7L to 95.0), delegate.seeksCompleted)
        assertEquals(95.0, engine.currentPosition, 0.0)
    }

    @Test
    fun aSeekNobodyAnswersIsGivenUp() {
        engine.publish(record())
        engine.seekTo(90.0)

        now = PlayerConstants.PLAY_ON_SEEK_HOLD_MS.toDouble()

        assertEquals(10.0, engine.currentPosition, 0.0)
    }

    @Test
    fun aDeviceThatTakesNoSeekGetsNone() {
        engine.publish(record(seek = false))

        engine.seekToTracked(90.0, exact = false, requestId = 3)

        assertTrue(actions.isEmpty())
        assertEquals(listOf(3L to 10.0), delegate.seeksCompleted)
    }

    @Test
    fun aLoadIsSettledByJsUnderItsRequestId() {
        engine.load(server, request, null) { results += it }
        val load = actions.single() as PlayOnAction.Load

        engine.answer("another", CastLoadResult.Settled(ReceiverLoadOutcome.Loaded))
        assertTrue(results.isEmpty())
        engine.answer(load.requestId, CastLoadResult.Settled(ReceiverLoadOutcome.Loaded))
        engine.answer(load.requestId, CastLoadResult.Settled(ReceiverLoadOutcome.Loaded))

        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.Loaded)), results)
        assertEquals(0, scheduler.pending)
    }

    @Test
    fun aNewerLoadSupersedesAndAnUnansweredOneTimesOut() {
        engine.load(server, request, null) { results += it }
        engine.load(server, request, null) { results += it }
        scheduler.advance(PlayerConstants.PLAY_ON_LOAD_TIMEOUT_MS)

        assertEquals(
            listOf<CastLoadResult>(
                CastLoadResult.Settled(ReceiverLoadOutcome.Superseded),
                CastLoadResult.Settled(ReceiverLoadOutcome.TimedOut),
            ),
            results,
        )
    }

    @Test
    fun aLoadMeantForACastSessionIsNotSent() {
        engine.load(server, request, "cast-session") { results += it }

        assertTrue(actions.isEmpty())
        assertEquals(listOf<CastLoadResult>(CastLoadResult.NotSent(ReceiverChannelHub.OTHER_SESSION_ERROR)), results)
    }

    @Test
    fun stoppedItSendsNothing() {
        engine.load(server, request, null) { results += it }
        actions.clear()

        engine.stop()
        engine.play()
        engine.publish(record())

        assertTrue(actions.isEmpty())
        assertEquals(listOf<CastLoadResult>(CastLoadResult.Settled(ReceiverLoadOutcome.Superseded)), results)
        assertTrue(delegate.positions.isEmpty())
    }

    @Test
    fun theActionsReadAsTheJsUnion() {
        val load = PlayOnAction.Load("r1", ReceiverPlayRequest(listOf(ReceiverItem("film", name = "Film")), startPositionTicks = 0))

        assertEquals(
            mapOf(
                "type" to "load",
                "requestId" to "r1",
                "request" to mapOf(
                    "items" to listOf(mapOf("id" to "film", "name" to "Film", "isFolder" to false)),
                    "startPositionTicks" to 0.0,
                ),
            ),
            load.body(),
        )
        assertEquals(mapOf("type" to "seek", "positionSec" to 5.0), PlayOnAction.Seek(5.0).body())
        assertEquals(mapOf("type" to "command", "name" to "GoHome"), PlayOnAction.Command("GoHome").body())
    }

    @Test
    fun jsAnswersReadAsLoadResults() {
        fun result(outcome: String, error: String? = null) =
            RemoteLoadResultRecord().also { it.outcome = outcome; it.error = error }.toResult()

        for (outcome in listOf("loaded", "superseded", "timedOut")) {
            assertEquals(outcome, RemotePlayback.resultForJs(result(outcome))["outcome"])
        }
        assertEquals(mapOf("outcome" to "notSent", "error" to "offline"), RemotePlayback.resultForJs(result("notSent", "offline")))
        assertEquals(
            mapOf("outcome" to "failed", "error" to ReceiverLoadError.PLAYBACK_FAILED.wireName),
            RemotePlayback.resultForJs(result("failed", "playback_failed")),
        )
    }

    // The holder: a Play On device's engine needs no server, and stays when the account's changes.
    @Test
    fun theHolderPicksTheEngineByTheTargetsKind() {
        val made = mutableListOf<String>()
        val playback = RemotePlayback(engineFactory = { error("a Cast engine") })
        playback.usePlayOnFactory { id -> PlayOnEngine(id, { now }, scheduler.schedule) {}.also { made += id } }

        playback.targetChanged(connected = true, suspended = false, playOnId = "playon:web")
        val first = playback.engine
        playback.setServer(server)
        playback.setServer(null)

        assertTrue(playback.snapshot.connected)
        assertEquals(first, playback.engine)
        assertEquals(PlayOnCapabilities().toMap(), playback.snapshot.toMap()["capabilities"])

        playback.targetChanged(connected = true, suspended = false, playOnId = "playon:box")
        assertEquals(listOf("playon:web", "playon:box"), made)

        playback.targetChanged(connected = false, suspended = false)
        assertEquals(null, playback.engine)
        assertEquals(null, playback.snapshot.capabilities)
    }

    @Test
    fun aDiscoveryAlreadyRunningIsSaidToAListenerThatComesLater() {
        val port = PlayOnTargetPort()
        port.startDiscovery()

        port.onAction = { _, action -> actions += action }

        assertEquals(listOf<PlayOnAction>(PlayOnAction.Discover(true)), actions)
    }
}
