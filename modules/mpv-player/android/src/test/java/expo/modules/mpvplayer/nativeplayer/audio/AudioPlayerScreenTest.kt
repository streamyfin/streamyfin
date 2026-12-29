package expo.modules.mpvplayer.nativeplayer.audio

import android.graphics.Rect
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.TextLayoutResult
import expo.modules.mpvplayer.cast.output.OutputPickerPresenter
import expo.modules.mpvplayer.cast.target.RemoteTargetHub
import expo.modules.mpvplayer.nativeplayer.AudioPlayerBookRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerConfigRecord
import expo.modules.mpvplayer.nativeplayer.MetadataRecord
import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import expo.modules.mpvplayer.nativeplayer.PlayerTestLooper
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.RemoteTechnicalLineRecord
import expo.modules.mpvplayer.nativeplayer.TalkBackCursor
import expo.modules.mpvplayer.nativeplayer.ui.PlayerBottomBar
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

// The audio screen as it is drawn, read as TalkBack reads it. Native graphics, for real text heights, and for a sandbox
// apart: Compose has one dispatcher per sandbox, and a test that ends with a frame pending there leaves it stuck, so
// nothing recomposes in the tests after it.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class AudioPlayerScreenTest {
    private val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
    private val session = AudioPlayerSession(emit = { _, _ -> }, onTornDown = {}, hub = RemoteTargetHub())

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
        OutputPickerPresenter.dismiss()
        OutputPickerPresenter.openRemote = {}
        PlayerTestLooper.run()
        PlayerTestLooper.releaseFrames()
    }

    private fun everyView(root: View): List<View> =
        if (root is ViewGroup) listOf(root) + (0 until root.childCount).flatMap { everyView(root.getChildAt(it)) } else listOf(root)

    private fun root(): RootForTest =
        everyView(activity.findViewById(android.R.id.content)).filterIsInstance<ViewRootForTest>().first()

    private fun nodes(): List<SemanticsNode> {
        val root = root()
        fun walk(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::walk)
        return walk(root.semanticsOwner.rootSemanticsNode)
    }

    private fun node(description: String) =
        nodes().first { description in it.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() }

    private fun moonSays() = node("Sleep timer").config.getOrNull(SemanticsProperties.StateDescription)

    @Test
    fun theMoonSaysTheMinutesLeftNotTheSeconds() {
        val said = (0..11).map { second ->
            session.update(config {
                sleepTimerLabel = "29:%02d".format(11 - second)
                sleepTimerSpoken = "30 minutes"
            })
            PlayerTestLooper.run()
            moonSays()
        }
        assertEquals(setOf<String?>("30 minutes"), said.toSet())
        // The label under it still counts each second.
        assertEquals("29:00", session.screenState?.audioTimerLabel)

        session.update(config())
        PlayerTestLooper.run()
        assertEquals(null, moonSays())
    }

    private fun bar() = node(session.viewModel.playbackPositionLabel).config

    /** What TalkBack holds of the bar, then of each of the two times under it: a change under its cursor is read out. */
    private fun barSays() = listOf(
        listOf(bar().getOrNull(SemanticsProperties.StateDescription), bar().getOrNull(SemanticsProperties.ProgressBarRangeInfo)?.current),
    ) + times().map { it.config[SemanticsProperties.Text].map { text -> text.text } }

    private fun times() = nodes().filter { node ->
        node.config.getOrNull(SemanticsProperties.Text).orEmpty().any { Regex("-?[\\d:]+").matches(it.text) }
    }

    private fun cursorTo(node: SemanticsNode) = TalkBackCursor.moveTo(root() as ViewRootForTest, node)

    private fun at(positionSec: Double, playing: Boolean = true) {
        session.update(config {
            this.playing = playing
            this.positionSec = positionSec
        })
        PlayerTestLooper.run()
    }

    // Someone who comes to the bar hears where the playback is, not where it was up to a minute ago.
    @Test
    fun theBarAndItsTimesFollowThePlaybackUntilTheCursorComes() {
        at(10.0)
        cursorTo(node("Pause"))
        for (second in 11..47) at(second.toDouble())
        assertEquals(listOf(listOf<Any?>("0:47", 47f), listOf("0:47"), listOf("-3:13")), barSays())
    }

    // TalkBack's voice pauses a book: a time read again each second under its cursor kept the book from moving on.
    @Test
    fun whatIsUnderTheCursorSaysNothingNewWhileItPlaysOn() {
        repeat(3) { index ->
            at(100.0)
            at(10.0)
            cursorTo(if (index == 0) node(session.viewModel.playbackPositionLabel) else times()[index - 1])
            val first = barSays()
            assertEquals(listOf(listOf<Any?>("0:10", 10f), listOf("0:10"), listOf("-3:50")), first)
            // The position steps back a little as the book resumes.
            for (second in listOf(11.0, 12.0, 13.0, 12.4, 14.0, 16.0, 17.0, 18.0)) {
                at(second)
                assertEquals("$index at $second", first[index], barSays()[index])
            }
            // The two others are not under it.
            assertEquals(listOf(listOf<Any?>("0:18", 18f), listOf("0:18"), listOf("-3:42")).filterIndexed { i, _ -> i != index },
                barSays().filterIndexed { i, _ -> i != index })
        }
    }

    // Naming the bar takes a voice longer than the delay that makes a pause a real one: the time was then said again, twice.
    @Test
    fun theBarSaysNothingNewWhileAVoiceNamesIt() {
        at(10.0)
        cursorTo(node(session.viewModel.playbackPositionLabel))
        val first = barSays().first()
        at(11.2)
        at(11.2, playing = false)
        pass(2 * PlayerConstants.SPOKEN_PAUSE_DELAY_MS)
        assertEquals(first, barSays().first())
        at(10.9)
        assertEquals(first, barSays().first())
        at(12.0)
        assertEquals(first, barSays().first())
    }

    // The voice that names the next element pauses the book: nothing moves any more, and the bar must still catch up.
    @Test
    fun theBarCatchesUpWhenTheCursorLeavesIt() {
        at(10.0)
        cursorTo(node(session.viewModel.playbackPositionLabel))
        for (second in 11..50) at(second.toDouble())
        cursorTo(node("Pause"))
        at(50.0, playing = false)
        pass(500)
        PlayerTestLooper.run()
        assertEquals("0:50", barSays().first().first())
    }

    @Test
    fun theBarSaysANewTimeUnderTheCursorOnceAMinute() {
        at(10.0)
        cursorTo(node(session.viewModel.playbackPositionLabel))
        val said = (11..135).map {
            at(it.toDouble())
            barSays().first().first()
        }
        assertEquals(listOf<Any?>("0:10", "1:10", "2:10"), said.distinct())
    }

    @Test
    fun theBarSaysUnderTheCursorWhereASkipOrAPauseLeftIt() {
        at(10.0)
        cursorTo(node(session.viewModel.playbackPositionLabel))
        at(40.0)
        assertEquals("0:40", bar()[SemanticsProperties.StateDescription])
        // A pause asked for: at once.
        at(42.0)
        session.viewModel.togglePlayPause()
        PlayerTestLooper.run()
        assertEquals("0:42", bar()[SemanticsProperties.StateDescription])
        // One from elsewhere, long after what was said: once it has lasted.
        at(42.0, playing = false)
        for (second in 43..52) at(second.toDouble())
        at(52.0, playing = false)
        assertEquals("0:42", bar()[SemanticsProperties.StateDescription])
        pass(PlayerConstants.SPOKEN_PAUSE_DELAY_MS)
        PlayerTestLooper.run()
        assertEquals("0:52", bar()[SemanticsProperties.StateDescription])
    }

    private fun timeLeftSays() = nodes().first { it.config.getOrNull(SemanticsProperties.TestTag) == "player-remaining" }
        .config[SemanticsProperties.Text].single().text

    /** The open screen moves on to something of another length: the next track, or a book's next chapter. */
    private fun next(itemId: String, positionSec: Double, durationSec: Double) {
        session.update(config {
            metadata?.itemId = itemId
            playing = true
            this.positionSec = positionSec
            this.durationSec = durationSec
        })
        PlayerTestLooper.run()
    }

    @Test
    fun theTimeLeftIsTheOneOfWhatPlaysNow() {
        for (underTheCursor in listOf(false, true)) {
            next("a", 10.0, 240.0)
            cursorTo(if (underTheCursor) times().last() else node("Pause"))
            assertEquals("-3:50", timeLeftSays())
            next("b", 0.0, 105.0)
            assertEquals("next track, under the cursor: $underTheCursor", "-1:45", timeLeftSays())
            // The same book, its next chapter.
            next("b", 0.0, 1977.0)
            assertEquals("next chapter, under the cursor: $underTheCursor", "-32:57", timeLeftSays())
        }
    }

    // The video player's bar has the whole length there.
    @Test
    fun theWholeLengthIsTheOneOfWhatPlaysNow() {
        val film = PlayerViewModel().apply {
            onPositionChanged(10.0, duration = 600.0, cacheSeconds = 0.0)
        }
        activity.setContentView(ComposeView(activity).apply { setContent { PlayerBottomBar(film) } })
        PlayerTestLooper.run()
        assertEquals("10:00", timeLeftSays())
        film.onPositionChanged(10.0, duration = 1500.0, cacheSeconds = 0.0)
        PlayerTestLooper.run()
        assertEquals("25:00", timeLeftSays())
    }

    private fun playButtonSays() = nodes().flatMap { it.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() }
        .filter { it == "Play" || it == "Pause" }

    // TalkBack naming the button takes the sound from the book for that long: the name must not follow, it would be
    // read again, and so on.
    @Test
    fun thePlayButtonKeepsItsNameWhileAVoiceSpeaks() {
        at(10.0)
        repeat(3) {
            at(10.5, playing = false)
            pass(1_400)
            assertEquals(listOf("Pause"), playButtonSays())
            at(10.5)
            assertEquals(listOf("Pause"), playButtonSays())
            pass(300)
        }
    }

    // Its texts said it a second time after the line's own name.
    @Test
    fun theChapterLineIsSaidOnce() {
        session.update(config {
            book = AudioPlayerBookRecord().also {
                it.chapterTitle = "Down the hole"
                it.chapterCount = "1 of 12"
            }
        })
        PlayerTestLooper.run()
        val line = node("Chapters, Down the hole, 1 of 12")
        assertEquals(null, line.config.getOrNull(SemanticsProperties.Text))
        assertTrue(SemanticsActions.OnClick in line.config)
    }

    @Test
    fun aNoticeShowsOnTheScreenThenGoes() {
        session.viewModel.showNotice("Added to Calm")
        PlayerTestLooper.run()
        root().measureAndLayoutForTest()
        assertTrue(textNode("Added to Calm").size.height > 0)

        pass(3_100)
        assertTrue(nodes().none { it.config.getOrNull(SemanticsProperties.Text).orEmpty().any { text -> text.text == "Added to Calm" } })
    }

    /** Lets [ms] pass, drawing the frames of it. */
    private fun pass(ms: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

    private fun spins() = nodes().any {
        it.config.getOrNull(SemanticsProperties.ProgressBarRangeInfo) == androidx.compose.ui.semantics.ProgressBarRangeInfo.Indeterminate
    }

    private fun barAnswers() = SemanticsProperties.Disabled !in node(session.viewModel.playbackPositionLabel).config

    @Test
    fun aShortLoadShowsNothingButStillRefusesASeek() {
        session.update(config { loading = true })
        pass(370)
        assertFalse(spins())
        assertFalse(barAnswers())

        session.update(config())
        pass(50)
        assertFalse(spins())
        assertTrue(barAnswers())
        // Nothing of it is left to show later.
        pass(1_000)
        assertFalse(spins())
    }

    @Test
    fun aLongLoadShowsUntilItEnds() {
        session.update(config { loading = true })
        pass(550)
        assertTrue(spins())

        session.update(config())
        pass(50)
        assertFalse(spins())
        assertTrue(barAnswers())
    }

    private fun textNode(text: String) =
        nodes().first { node -> node.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text == text } }

    // Couched at the largest text size, the column fills the view it scrolls in: the title lifted past its top was cut.
    @Test
    @Config(sdk = [34], qualifiers = "w640dp-h320dp-land", fontScale = 2f)
    fun aLongTitleIsNotCutAtTheLargestTextSize() {
        val title = "Blue in Green, the long title of a track that takes two lines"
        session.update(config {
            metadata!!.title = title
            metadata!!.subtitle = "Miles Davis, John Coltrane, Cannonball Adderley, Bill Evans, Paul Chambers and Jimmy Cobb"
        })
        // The gaps give way to the slots once those are measured, and Robolectric draws no frame to place them in.
        repeat(3) {
            PlayerTestLooper.run()
            root().measureAndLayoutForTest()
        }

        val texts = textNode(title)
        val scroll = generateSequence(texts) { it.parent }.first { SemanticsProperties.VerticalScrollAxisRange in it.config }
        // The slots do not fit, or there is nothing to see here.
        assertTrue("scrolls", scroll.config[SemanticsProperties.VerticalScrollAxisRange].maxValue() > 0f)
        assertEquals(scroll.positionInRoot.y, texts.positionInRoot.y, 0.5f)
    }

    // The artwork gives up the title's second line, and the title must not lose that line for it: cut, it asks for
    // nothing, the artwork grows back, and an iPhone laid its screen out again without end.
    @Test
    @Config(sdk = [34], qualifiers = "w375dp-h647dp-port", fontScale = 2f)
    fun aTitleOnTwoLinesLeavesTheScreenStillAtTheLargestTextSize() {
        val title = "Blue in Green, first take"
        for (kind in listOf("music", "book")) {
            session.update(config {
                this.kind = kind
                metadata!!.title = title
                metadata!!.subtitle = "Miles Davis"
                if (kind == "book") book = AudioPlayerBookRecord().also {
                    it.chapterTitle = "Chapter 1"
                    it.chapterCount = "1 / 12"
                    it.speedLabel = "1x"
                }
            })
            // The two measures answered, then as many passes again: nothing moves any more.
            val passes = List(12) {
                PlayerTestLooper.run()
                root().measureAndLayoutForTest()
                val text = textNode(title)
                Triple(text.positionInRoot.y, text.size.height, node("Play").positionInRoot.y)
            }
            assertEquals("$kind: $passes", 1, passes.drop(6).distinct().size)

            // Each text whole: the subtitle comes last, so it is the first one short of room.
            for ((text, lines) in listOf(title to 2, "Miles Davis" to 1)) {
                val laidOut = mutableListOf<TextLayoutResult>()
                textNode(text).config[SemanticsActions.GetTextLayoutResult].action!!(laidOut)
                assertEquals("$kind: $text", lines, laidOut.single().lineCount)
                assertFalse("$kind: $text cut", laidOut.single().hasVisualOverflow)
            }
        }
    }

    // Upright on the smallest phone with the text at 200 %, the artwork is at its minimum: the card in it showed two
    // letters of its title and not one line.
    @Test
    @Config(sdk = [34], qualifiers = "w360dp-h640dp-port", fontScale = 2f)
    fun theTechnicalInfoIsReadableOverASmallArtwork() {
        session.viewModel.showTechnicalInfo = true
        // The card up, the screen empties the lines and asks JS for them.
        PlayerTestLooper.run()
        session.update(config { technicalLines = listOf(line("Codec", "FLAC"), line("Bitrate", "980 kbps")) })
        repeat(3) {
            PlayerTestLooper.run()
            root().measureAndLayoutForTest()
        }

        for (text in listOf("Technical Info", "Codec", "FLAC", "Bitrate", "980 kbps")) {
            val node = textNode(text)
            // What its parents leave of it is all of it.
            assertEquals(text, node.size.height.toFloat(), node.boundsInRoot.height, 0.5f)
            assertEquals(text, node.size.width.toFloat(), node.boundsInRoot.width, 0.5f)
            assertTrue("$text has a size", node.size.height > 0 && node.size.width > 0)
        }
    }

    private fun line(label: String, value: String) = RemoteTechnicalLineRecord().also {
        it.label = label
        it.value = value
    }

    // The sheet's Remote over a TV that plays something else: a film, while the music waits here.
    @Test
    fun theSheetsRemoteAsksForWhatTheTvPlays() {
        var asked = 0
        OutputPickerPresenter.openRemote = { asked++ }
        session.viewModel.onOutputSheetRequested!!(Rect())

        OutputPickerPresenter.presentedController!!.remote()

        assertEquals(1, asked)
        assertFalse(OutputPickerPresenter.isPresented)
    }
}
