package expo.modules.mpvplayer.nativeplayer.audio

import androidx.activity.ComponentActivity
import expo.modules.mpvplayer.cast.engine.ManualScheduler
import expo.modules.mpvplayer.nativeplayer.PlayerTestLooper
import expo.modules.mpvplayer.nativeplayer.remote.TargetLabel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// The debug probe of the audio screen: it opens the screen on three made up tracks, answers each press as the app's
// session would, and logs what the device proof reads.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AudioPlayerProbeTest {
    private val scheduler = ManualScheduler()
    private val logs = mutableListOf<String>()
    private val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
    private var session: AudioPlayerSession? = null

    @Before
    fun holdFrames() = PlayerTestLooper.holdFrames()

    @After
    fun closeLeftovers() {
        session?.teardownImmediately()
        PlayerTestLooper.run()
        PlayerTestLooper.releaseFrames()
    }

    private fun probe(look: AudioPlayerProbe.Look = AudioPlayerProbe.Look()): AudioPlayerSession? =
        AudioPlayerProbe.run(activity, scheduler.schedule, logs::add, look) { _, _ -> }
            .also { PlayerTestLooper.run() }

    private fun open(look: AudioPlayerProbe.Look = AudioPlayerProbe.Look()) = probe(look)!!.also { session = it }

    private fun AudioPlayerSession.press(vararg body: Pair<String, Any?>) {
        screenState!!.sendAudio(mapOf(*body))
        scheduler.advance(0)
    }

    private fun AudioPlayerSession.titles() = viewModel.metadata?.title

    @Test
    fun aPressIsLoggedThenAnswered() {
        val session = open()
        assertFalse(session.viewModel.isPlaying)

        session.viewModel.togglePlayPause()
        scheduler.advance(0)
        session.viewModel.seekTo(90.0)
        scheduler.advance(0)

        assertEquals(
            listOf("action play", "published 0.0, playing", "action seek 90.0", "published 90.0, playing"),
            logs.takeLast(4),
        )
        assertTrue(session.viewModel.isPlaying)
        assertEquals(90.0, session.viewModel.displayPosition, 0.0)

        scheduler.advance(1_000)
        assertEquals(91.0, session.viewModel.engine!!.currentPosition, 0.0)
    }

    @Test
    fun aSecondProbeWhileOneIsUpDoesNothing() {
        open()

        assertNull(probe())
        assertEquals("already presented", logs.last())
    }

    @Test
    fun aClosedProbeStopsItsClockAndOpensAgain() {
        open().dismiss("closeButton")
        PlayerTestLooper.run()

        assertEquals("dismissed: closeButton", logs.last())
        scheduler.advance(1_000)
        assertEquals(0, scheduler.pending)
        assertNotNull(open())
    }

    @Test
    fun nextAndPreviousMoveInTheThreeTracks() {
        val session = open()
        val first = session.titles()

        repeat(2) {
            session.viewModel.engine!!.skipToNext()
            scheduler.advance(0)
        }
        assertEquals("Bench track 3", session.titles())
        assertTrue(AudioTransportSlot.Next(enabled = false) in session.screenState!!.audio!!.transport)

        repeat(3) {
            session.viewModel.engine!!.skipToPrevious()
            scheduler.advance(0)
        }
        assertEquals(first, session.titles())
    }

    @Test
    fun eachSwitchShowsOnceAnswered() {
        val session = open()

        session.press("type" to "shuffle")
        session.press("type" to "repeat")
        session.press("type" to "favorite")

        val content = session.screenState!!.audio!!
        assertTrue(AudioTransportSlot.Shuffle(on = true, enabled = true) in content.transport)
        assertTrue(AudioTransportSlot.Repeat(AudioRepeat.ALL) in content.transport)
        assertEquals(AudioTrailing.Favorite(on = true), content.trailing)
    }

    private fun AudioPlayerSession.checkedSleep() =
        screenState!!.audio!!.sleepTimer.lines.filter { it.checked }.map { it.id }

    @Test
    fun aSleepLengthRunsUntilOff() {
        val session = open()
        assertEquals(listOf("sleep.off"), session.checkedSleep())

        session.press("type" to "menu", "id" to "sleep.30")
        assertTrue("action menu sleep.30" in logs)
        assertEquals("30:00", session.screenState!!.audioTimerLabel)
        assertEquals(listOf("sleep.30"), session.checkedSleep())

        // Paused too: the bench reads a countdown without starting a track.
        scheduler.advance(1_000)
        assertEquals("29:59", session.screenState!!.audioTimerLabel)

        session.press("type" to "menu", "id" to "sleep.off")
        assertNull(session.screenState!!.audioTimerLabel)
        assertEquals(listOf("sleep.off"), session.checkedSleep())
    }

    @Test
    fun theMoreMenuShowsEachStateOfALine() {
        val lines = open().screenState!!.audio!!.more.lines

        assertEquals(4, lines.size)
        assertTrue(lines.first().icon != null)
        assertEquals(1, lines.count { it.checked })
        assertEquals(1, lines.count { !it.enabled })
        assertTrue(lines.single { it.destructive }.separatorBefore)
    }

    @Test
    fun theTechnicalInfoFillsWhileItIsOpen() {
        val session = open()

        session.viewModel.technicalInfoShown(true)
        scheduler.advance(0)
        assertEquals(3, session.viewModel.technicalLines.size)

        session.viewModel.technicalInfoShown(false)
        scheduler.advance(0)
        assertTrue(session.viewModel.technicalLines.isEmpty())
    }

    @Test
    fun aReconnectingTvDimsTheControls() {
        val model = open(AudioPlayerProbe.Look(output = "Living room TV", reconnecting = true)).screenState!!.audio!!.screenModel

        assertEquals(TargetLabel.Reconnecting, model.targetLabel)
        assertFalse(model.transportEnabled)
    }

    @Test
    fun aLateAnswerLeavesTheBarOnItsTarget() {
        val session = open(AudioPlayerProbe.Look(delayMs = 1_500))
        session.viewModel.togglePlayPause()
        scheduler.advance(1_500)

        session.viewModel.seekTo(90.0)
        scheduler.advance(1_000)
        assertEquals(90.0, session.viewModel.displayPosition, 0.0)
        assertEquals("action seek 90.0", logs.last())

        scheduler.advance(500)
        assertEquals("published 90.0, playing", logs.last())
    }

    @Test
    fun aTvCannotShuffleNorSleep() {
        val session = open(AudioPlayerProbe.Look(output = "Living room TV", title = "A title of its own"))

        val content = session.screenState!!.audio!!
        assertEquals("Living room TV", content.outputName)
        assertTrue(AudioTransportSlot.Shuffle(on = false, enabled = false) in content.transport)
        assertEquals(listOf(AudioBottomItem.Queue), content.bottom)
        assertEquals("A title of its own", session.titles())
    }
}
