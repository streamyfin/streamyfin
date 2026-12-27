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

// The debug probe of the audio screen: it opens the screen on made up tracks, answers each press as the app's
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
    fun nextAndPreviousMoveInTheQueue() {
        val session = open(AudioPlayerProbe.Look(queue = 3))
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

    private fun AudioPlayerSession.list() = screenState!!.audioList.list

    private fun AudioPlayerSession.openList(vararg more: Pair<String, Any?>) =
        press("type" to "listOpen", "list" to "queue", *more)

    private fun AudioPlayerSession.openPane(id: String): PlayerList {
        press("type" to "listOpen", "list" to id)
        return list()!!
    }

    private fun PlayerList.ids(count: Int) = rows.take(count).map { it.id }

    @Test
    fun aGestureInTheQueueIsPublishedBack() {
        val session = open()
        assertNull(session.list())

        session.openList()
        assertEquals(11, session.list()!!.rows.size)
        session.press("type" to "listMove", "list" to "queue", "from" to 1, "to" to 3)
        assertTrue(logs.containsAll(listOf("action listOpen queue", "action listMove queue 1 3")))
        assertEquals(listOf("probe-1", "probe-3", "probe-4", "probe-2"), session.list()!!.ids(4))

        session.press("type" to "listRemove", "list" to "queue", "id" to "probe-3")
        assertEquals(listOf("probe-1", "probe-4", "probe-2"), session.list()!!.ids(3))
        assertEquals("10 tracks", session.list()!!.caption)
        // The defaults of the record: what the queue leaves out changes nothing of it.
        assertTrue(session.list()!!.reorder)
        assertTrue(session.list()!!.tabs.isEmpty())

        session.press("type" to "listClose", "list" to "queue")
        assertNull(session.list())
    }

    @Test
    fun aMoveItRefusesPublishesNothing() {
        val session = open(AudioPlayerProbe.Look(refuseMoves = true))
        session.openList()
        val before = session.list()!!

        session.press("type" to "listMove", "list" to "queue", "from" to 1, "to" to 3)
        assertEquals(before, session.list())
        assertEquals("action listMove queue 1 3", logs.last())
    }

    @Test
    fun aLongQueuePublishesAWindowOfIt() {
        val session = open(AudioPlayerProbe.Look(queue = 5_000))
        fun window() = session.list()!!.let { listOf(it.offset, it.rows.size, it.total) }

        session.openList()
        assertEquals(listOf(0, 400, 5_000), window())
        session.openList("around" to 2_665)
        assertEquals(listOf(2_465, 400, 5_000), window())
        session.openList("around" to 4_990)
        assertEquals(listOf(4_600, 400, 5_000), window())
    }

    @Test
    fun theQueueStartsOnTheTrackPlaying() {
        val session = open(AudioPlayerProbe.Look(track = 3))

        session.openList()
        val list = session.list()!!
        assertEquals(listOf(3, 3, 11, 8), listOf(list.offset, list.first, list.total, list.rows.size))
        assertEquals("probe-4", list.currentId)
        assertEquals("probe-4", list.rows.first().id)

        session.openList("around" to 4)
        assertEquals(3, session.list()!!.offset)

        session.press("type" to "listPlay", "list" to "queue", "id" to "probe-6")
        assertEquals("Bench track 6", session.titles())
        assertEquals("probe-6", session.list()!!.rows.first().id)

        session.press("type" to "previous")
        assertEquals("probe-5", session.list()!!.rows.first().id)
    }

    @Test
    fun aReadOnlyQueueSaysWhy() {
        val session = open(AudioPlayerProbe.Look(readOnly = true))

        session.openList()
        assertFalse(session.list()!!.editable)
        assertNotNull(session.list()!!.note)
    }

    @Test
    fun anEmptyQueuePublishesAListWithoutARow() {
        val session = open(AudioPlayerProbe.Look(queue = 0))

        session.openList()
        assertTrue(session.list()!!.rows.isEmpty())
        assertNull(session.list()!!.caption)
    }

    private fun openPlaylists(look: AudioPlayerProbe.Look = AudioPlayerProbe.Look()): AudioPlayerSession {
        val session = open(look.copy(list = "playlists"))
        session.openList()
        scheduler.advance(look.delayMs)
        val list = session.list()!!
        assertEquals("playlists", list.id)
        assertFalse(list.editable)
        assertEquals(3, list.rows.size)
        assertEquals("playlist.new", list.action?.id)
        assertNull(list.prompt)
        return session
    }

    private fun namingAPlaylist(look: AudioPlayerProbe.Look = AudioPlayerProbe.Look()) = openPlaylists(look).also {
        it.press("type" to "listPlay", "list" to "playlists", "id" to "playlist.new")
        scheduler.advance(look.delayMs)
        assertEquals("Bench track 1", it.list()!!.prompt?.value)
    }

    private fun AudioPlayerSession.submit(name: String) =
        press("type" to "listSubmit", "list" to "playlists", "text" to name)

    @Test
    fun aNamedPlaylistWaitsThenClosesTheList() {
        val session = namingAPlaylist(AudioPlayerProbe.Look(delayMs = 1_500))

        session.submit("Road trip")
        assertTrue("action listSubmit playlists Road trip" in logs)
        assertNotNull(session.list()!!.prompt!!.busy)

        scheduler.advance(1_500)
        assertNull(session.list())
    }

    @Test
    fun aRefusedPlaylistKeepsItsNameField() {
        val session = namingAPlaylist(AudioPlayerProbe.Look(refuseCreate = true))

        session.submit("Road trip")
        scheduler.advance(0)
        val prompt = session.list()!!.prompt!!
        assertNotNull(prompt.error)
        assertNull(prompt.busy)

        session.press("type" to "listOpen", "list" to "playlists")
        assertEquals(3, session.list()!!.rows.size)
        assertNull(session.list()!!.prompt)
    }

    private fun AudioPlayerSession.addToTheSecondPlaylist() = list()!!.rows[1].also {
        press("type" to "listPlay", "list" to "playlists", "id" to it.id)
    }

    @Test
    fun anAddIsCheckedThenClosesTheList() {
        val session = openPlaylists()

        val chosen = session.addToTheSecondPlaylist()
        assertEquals(listOf(null, "Added to ${chosen.title}", null), session.list()!!.rows.map { it.check })

        scheduler.advance(1_000)
        assertNull(session.list())
    }

    @Test
    fun aRefusedAddIsSaidAndTheListStays() {
        val session = openPlaylists(AudioPlayerProbe.Look(refuseAdd = true))

        session.addToTheSecondPlaylist()
        repeat(2) {
            assertNotNull(session.list()!!.error)
            assertEquals(listOf(null, null, null), session.list()!!.rows.map { it.check })
            scheduler.advance(1_000)
        }
    }

    private val book = AudioPlayerProbe.Look(book = true)

    private val AudioPlayerSession.content get() = screenState!!.audio!!

    @Test
    fun aBookOpensInItsSixthChapter() {
        val session = open(book)

        assertEquals(AudioChapterLine("Pig and Pepper", "6 of 12"), session.content.chapterLine)
        assertEquals(447.0, session.viewModel.displayPosition, 0.0)
        assertEquals(600.0, session.viewModel.duration, 0.0)
        assertEquals("50 min left · 48%", session.content.barNote)
        assertEquals(AudioBottomItem.Speed("1.25×", on = true), session.content.bottom.first())
    }

    @Test
    fun aSkipGoesFromOneChapterToTheOther() {
        val session = open(book)

        session.viewModel.seekTo(5.0)
        scheduler.advance(0)
        session.press("type" to "skip", "direction" to "back")

        assertTrue("action skip back" in logs)
        assertEquals("5 of 12", session.content.chapterLine!!.count)
        assertEquals(590.0, session.viewModel.engine!!.currentPosition, 0.0)

        session.press("type" to "skip", "direction" to "forward")
        assertEquals("6 of 12", session.content.chapterLine!!.count)
        assertEquals(20.0, session.viewModel.engine!!.currentPosition, 0.0)
    }

    @Test
    fun theBookStopsAtItsLastChapter() {
        val session = open(book)
        repeat(6) {
            session.viewModel.engine!!.skipToNext()
            scheduler.advance(0)
        }
        assertEquals("12 of 12", session.content.chapterLine!!.count)
        assertTrue(AudioTransportSlot.Next(enabled = false) in session.content.transport)

        session.viewModel.engine!!.skipToNext()
        scheduler.advance(0)
        assertEquals("12 of 12", session.content.chapterLine!!.count)

        session.viewModel.engine!!.skipToPrevious()
        scheduler.advance(0)
        assertEquals("11 of 12", session.content.chapterLine!!.count)
    }

    @Test
    fun aBookmarkStaysFilledForAMoment() {
        val session = open(book)

        session.press("type" to "bookmark")
        assertEquals(AudioTrailing.Bookmark(on = true), session.content.trailing)

        scheduler.advance(3_000)
        assertEquals(AudioTrailing.Bookmark(on = false), session.content.trailing)
    }

    @Test
    fun aSpeedChosenIsTheOnePlayed() {
        val session = open(book)

        session.press("type" to "menu", "id" to "speed.1.5")

        assertEquals(AudioBottomItem.Speed("1.5×", on = true), session.content.bottom.first())
        assertEquals(listOf("speed.1.5"), session.content.speed.lines.filter { it.checked }.map { it.id })
        assertEquals(1.5, session.viewModel.speed, 0.0)

        session.press("type" to "menu", "id" to "speed.1")
        assertEquals(AudioBottomItem.Speed("1.0×", on = false), session.content.bottom.first())
    }

    @Test
    fun aBookOfOneChapterHasNoLineAndNoNeighbour() {
        val content = open(book.copy(chapters = 1)).content

        assertNull(content.chapterLine)
        assertEquals(listOf(AudioTransportSlot.SeekBack, AudioTransportSlot.Play, AudioTransportSlot.SeekForward), content.transport)
        assertFalse(content.screenModel.showsPreviousNext)
    }

    @Test
    fun aFinishedBookStandsAtItsEnd() {
        val session = open(book.copy(finished = true))

        assertEquals("Finished", session.content.barNote)
        assertEquals(AudioChapterLine("Alice's Evidence", "12 of 12"), session.content.chapterLine)
        assertEquals(600.0, session.viewModel.engine!!.currentPosition, 0.0)
        assertTrue(AudioTransportSlot.Next(enabled = false) in session.content.transport)
    }

    @Test
    fun aBookListsItsChapters() {
        val session = open(book)

        val list = session.openPane("chapters")
        assertEquals(listOf("chapters", "bookmarks", "upNext"), list.tabs.map { it.id })
        assertEquals(12, list.rows.size)
        assertEquals("5", list.currentId)
        assertTrue(list.showsProgress)
        assertEquals(PlayerListRow("5", "Pig and Pepper", number = "6", trailing = "10 min"), list.rows[5])

        session.press("type" to "listPlay", "list" to "chapters", "id" to "8")
        assertEquals(AudioChapterLine("The Mock Turtle's Story", "9 of 12"), session.content.chapterLine)
        assertEquals("8", session.list()!!.currentId)
    }

    // A language with longer titles than English: no catalogue has these three yet.
    @Test
    fun thePanesTakeTheTitlesGiven() {
        val list = open(book.copy(tabs = "Hoofdstukken,Bladwijzers,Hierna")).openPane("bookmarks")

        assertEquals(listOf("Hoofdstukken", "Bladwijzers", "Hierna"), list.tabs.map { it.title })
        assertEquals("Bladwijzers", list.title)
    }

    @Test
    fun aBookListsItsBookmarks() {
        val session = open(book)

        val list = session.openPane("bookmarks")
        assertEquals(
            listOf(
                "Down the Rabbit Hole" to "4:12 into chapter 1",
                "Advice from a Caterpillar" to "9:40 into chapter 5",
                "Pig and Pepper" to "2:05 into chapter 6",
            ),
            list.rows.map { it.title to it.subtitle },
        )
        assertTrue(list.rows.all { it.icon == "bookmark" })
        assertTrue(list.editable)
        assertFalse(list.reorder)

        session.press("type" to "listRemove", "list" to "bookmarks", "id" to list.rows[1].id)
        assertEquals(listOf(list.rows[0], list.rows[2]), session.list()!!.rows)

        session.press("type" to "listPlay", "list" to "bookmarks", "id" to list.rows[0].id)
        assertEquals("1 of 12", session.content.chapterLine!!.count)
        assertEquals(252.0, session.viewModel.engine!!.currentPosition, 0.0)
    }

    @Test
    fun aBookWithoutABookmarkOffersToAddOne() {
        val session = open(book.copy(bookmarks = 0))

        val list = session.openPane("bookmarks")
        assertTrue(list.rows.isEmpty())
        assertNotNull(list.emptyTitle)
        assertTrue(list.action!!.showsPosition)

        session.press("type" to "listPlay", "list" to "bookmarks", "id" to "bookmark.add")
        assertTrue("action listPlay bookmarks bookmark.add" in logs)
        assertEquals(listOf("7:27 into chapter 6"), session.list()!!.rows.map { it.subtitle })
    }

    @Test
    fun aBookListsWhatPlaysNext() {
        val session = open(book)

        val list = session.openPane("upNext")
        assertEquals(3, list.rows.size)
        assertEquals(list.rows[0].id, list.currentId)

        session.press("type" to "listMove", "list" to "upNext", "from" to 2, "to" to 1)
        assertEquals(listOf(0, 2, 1).map(list.rows::get), session.list()!!.rows)

        session.press("type" to "listRemove", "list" to "upNext", "id" to list.rows[2].id)
        assertEquals(listOf(0, 1).map(list.rows::get), session.list()!!.rows)

        session.press("type" to "listClose", "list" to "upNext")
        assertNull(session.list())
    }
}
