package expo.modules.mpvplayer.nativeplayer.audio

import androidx.activity.ComponentActivity
import expo.modules.mpvplayer.cast.target.RemoteTargetHub
import expo.modules.mpvplayer.nativeplayer.AudioPlayerConfigRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerMenuLineRecord
import expo.modules.mpvplayer.nativeplayer.MetadataRecord
import expo.modules.mpvplayer.nativeplayer.PlayerTestLooper
import expo.modules.mpvplayer.nativeplayer.RemoteTechnicalLineRecord
import expo.modules.mpvplayer.nativeplayer.jsTransportTarget
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// The audio screen draws what JS publishes of the session and sends each press back, marked audio. A config goes out
// each second while the sleep timer runs: only what differs reaches the view model and the screen.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AudioPlayerSessionTest {
    private val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
    private val events = mutableListOf<Pair<String, Map<String, Any?>>>()
    private var tornDown = 0
    private val session = AudioPlayerSession(
        emit = { name, body -> events += name to body },
        onTornDown = { tornDown++ },
        screenContent = { _, _ -> },
        hub = RemoteTargetHub(),
    )
    private val actions get() = events.filter { it.first == "onAudioPlayerAction" }.map { it.second }

    // A new metadata record each time, as each config JS sends brings one.
    private fun config(change: AudioPlayerConfigRecord.() -> Unit = {}) = AudioPlayerConfigRecord().apply {
        metadata = MetadataRecord().also {
            it.itemId = "a"
            it.title = "Blue in Green"
        }
        positionSec = 10.0
        durationSec = 240.0
        capabilities.sleepTimer = true
        change()
    }

    @Before
    fun present() {
        PlayerTestLooper.holdFrames()
        session.present(activity, config())
        PlayerTestLooper.run()
    }

    @After
    fun close() {
        session.teardownImmediately()
        PlayerTestLooper.run()
        PlayerTestLooper.releaseFrames()
    }

    @Test
    fun itOpensOnWhatTheSessionPublished() {
        assertEquals("Blue in Green", session.viewModel.metadata?.title)
        assertEquals(10.0, session.viewModel.displayPosition, 0.0)
        assertEquals(240.0, session.viewModel.duration, 0.0)
        assertFalse(session.viewModel.isPlaying)
        // A server command for the phone's video never drives the music's screen.
        assertNull(jsTransportTarget(session))
    }

    @Test
    fun aSecondOfTheTimerChangesItsLabelAlone() {
        session.update(config { sleepTimerLabel = "12:40" })
        val metadata = session.viewModel.metadata
        val content = session.screenState?.audio
        session.update(config { sleepTimerLabel = "12:39" })
        assertEquals("12:39", session.screenState?.audioTimerLabel)
        assertSame(metadata, session.viewModel.metadata)
        assertSame(content, session.screenState?.audio)
    }

    private fun menuLine(id: String, group: String) = AudioPlayerMenuLineRecord().also {
        it.id = id
        it.group = group
    }

    @Test
    fun aMenuLineOfAnUnknownButtonIsLeftOut() {
        session.update(config { menu = listOf(menuLine("later", "lyrics"), menuLine("playNext", "more")) })
        val content = session.screenState!!.audio!!
        assertEquals(listOf("playNext"), content.more.lines.map { it.id })
        assertTrue(content.sleepTimer.lines.isEmpty() && content.speed.lines.isEmpty())
    }

    @Test
    fun theTechnicalLinesAreThoseOfTheLastConfig() {
        val codec = RemoteTechnicalLineRecord().also {
            it.label = "Audio codec"
            it.value = "AAC"
        }
        session.update(config { technicalLines = listOf(codec) })
        assertEquals(listOf("Audio codec" to "AAC"), session.viewModel.technicalLines)
        // The view model empties them as the panel opens; the next config fills them again.
        session.viewModel.technicalInfoShown(true)
        session.update(config { technicalLines = listOf(codec) })
        assertEquals(listOf("Audio codec" to "AAC"), session.viewModel.technicalLines)
        session.update(config())
        assertTrue(session.viewModel.technicalLines.isEmpty())
    }

    @Test
    fun anotherTrackReachesTheViewModel() {
        val before = session.viewModel.metadata
        session.update(config {
            metadata?.itemId = "b"
            metadata?.title = "So What"
            positionSec = 0.0
            playing = true
            rate = 1.25
        })
        assertNotSame(before, session.viewModel.metadata)
        assertEquals("So What", session.viewModel.metadata?.title)
        assertEquals(0.0, session.viewModel.displayPosition, 0.0)
        assertEquals(1.25, session.viewModel.speed, 0.0)
        assertTrue(session.viewModel.isPlaying)
    }

    @Test
    fun aDraggedBarStaysOnItsTargetWhenTheTitlesChange() {
        session.viewModel.seekTo(90.0)
        session.update(config { metadata?.title = "Blue in Green (Remastered)" })
        assertEquals(90.0, session.viewModel.displayPosition, 0.0)
        session.updatePosition(90.2, 240.0)
        assertEquals(90.2, session.viewModel.displayPosition, 0.0)
    }

    @Test
    fun eachPressGoesBackOnceMarkedAudio() {
        session.viewModel.togglePlayPause()
        session.viewModel.seekTo(90.0)
        session.viewModel.engine?.skipToNext()
        session.screenState?.sendAudio?.invoke(mapOf("type" to "favorite"))
        assertEquals(
            listOf(
                mapOf("type" to "play", "audio" to true),
                mapOf("type" to "seek", "positionSec" to 90.0, "audio" to true),
                mapOf("type" to "next", "audio" to true),
                mapOf("type" to "favorite", "audio" to true),
            ),
            actions,
        )
        assertTrue(events.all { it.second["audio"] == true })
    }

    @Test
    fun closingSaysSoOnceAndSendsNoAction() {
        session.viewModel.close()
        PlayerTestLooper.run()
        session.dismiss("programmatic")
        session.screenState?.sendAudio?.invoke(mapOf("type" to "favorite"))
        assertEquals(listOf("closeButton"), events.filter { it.first == "onDismiss" }.map { it.second["reason"] })
        assertEquals(1, tornDown)
        assertFalse(session.update(config()))
        assertTrue(actions.isEmpty())
    }
}
