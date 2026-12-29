package expo.modules.mpvplayer.nativeplayer.audio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// What the list panel shows and what each gesture sends, from the list JS published. Twin of
// PlayerListPanelModelTests.swift: the same cases, names and values.
class PlayerListPanelModelTest {
    /** [count] rows named after their index in the whole list: r0, r1... */
    private fun rows(offset: Int, count: Int) = (offset until offset + count).map { PlayerListRow("r$it", "Track $it") }

    private fun queue(
        offset: Int = 0,
        count: Int = 11,
        total: Int = 11,
        first: Int = 0,
        current: String? = null,
        editable: Boolean = true,
        rows: List<PlayerListRow> = rows(offset, count),
    ) = PlayerList(
        id = "queue", title = "Queue", caption = null, note = null, emptyText = "Queue is empty", editable = editable,
        currentId = current, currentLabel = "Now playing", nextLabel = "Up next", offset = offset, total = total,
        first = first, rows = rows,
    )

    /** One of a book's three lists, with twelve rows of its own: chapters0, chapters1... */
    private fun pane(id: String, current: String? = null, showsProgress: Boolean = false) = PlayerList(
        id = id, title = id,
        tabs = listOf("chapters" to "Chapters", "bookmarks" to "Bookmarks", "upNext" to "Up next")
            .map { (id, title) -> PlayerListTab(id, title) },
        caption = null, note = null, emptyText = "", editable = false, showsProgress = showsProgress, currentId = current,
        currentLabel = null, nextLabel = null, offset = 0, total = 12, first = 0,
        rows = (0 until 12).map { PlayerListRow("$id$it", "Row $it") },
    )

    /** The middle of a long queue. */
    private val window = queue(offset = 2300, count = 400, total = 5000)

    /** Three playlists; [busy] and [check] are what the row r1 says. */
    private fun playlists(
        action: PlayerListActionRow? = null,
        prompt: PlayerListPrompt? = null,
        error: String? = null,
        busy: String? = null,
        check: String? = null,
    ) = PlayerList(
        id = "playlists", title = "Playlists", caption = null, note = null, emptyText = "No playlists found",
        editable = false, currentId = null, currentLabel = null, nextLabel = null, offset = 0, total = 3, first = 0,
        rows = rows(0, 3).map { if (it.id == "r1") it.copy(busy = busy, check = check) else it }, action = action, prompt = prompt,
        error = error,
    )

    private val prompt = PlayerListPrompt(
        title = "Create playlist", value = "Track 0", placeholder = "Playlist name", confirm = "Create",
        cancel = "Back", error = null, busy = null,
    )

    private fun model(list: PlayerList?) = PlayerListPanelModel().apply(list)

    @Test
    fun aPublishedListIsShown() {
        assertFalse(PlayerListPanelModel().isShown)
        assertTrue(model(queue()).isShown)
        assertFalse(model(queue()).apply(null).isShown)
    }

    @Test
    fun aClosedListStaysClosedUntilJsAnswers() {
        val (closed, asked) = model(queue()).close()
        assertEquals(PlayerListAction.Close("queue"), asked)
        assertFalse(closed.isShown)
        val again = closed.apply(queue())
        assertFalse(again.isShown)
        val answered = again.apply(null)
        assertFalse(answered.isShown)
        assertTrue(answered.apply(queue()).isShown)
    }

    @Test
    fun closingTwiceAsksOnce() {
        assertNull(model(queue()).close().first.close().second)
    }

    @Test
    fun aMoveShowsAtOnceInWholeListIndexes() {
        val (moved, asked) = model(window).move(from = 10, to = 12)
        assertEquals(PlayerListAction.Move("queue", from = 2310, to = 2312), asked)
        assertEquals("r2310", moved.rows[12].id)
    }

    @Test
    fun theAnswerReplacesTheDraggedOrder() {
        val answer = rows(2300, 400).reversed()
        val moved = model(window).move(from = 10, to = 12).first
        assertEquals(answer, moved.apply(window.copy(rows = answer)).rows)
    }

    @Test
    fun aMoveNobodyAnsweredGoesBack() {
        assertEquals(rows(2300, 400), model(window).move(from = 10, to = 12).first.dropDraggedOrder().rows)
    }

    @Test
    fun aMoveToTheSamePlaceAsksNothing() {
        assertNull(model(queue()).move(from = 3, to = 3).second)
    }

    @Test
    fun aReadOnlyListChangesNothing() {
        val panel = model(queue(editable = false))
        assertTrue(panel.rows.none { panel.canMove(it) || panel.canRemove(it) })
        assertNull(panel.move(from = 1, to = 3).second)
    }

    @Test
    fun theCurrentRowStaysWhereItIs() {
        val panel = model(queue(current = "r3"))
        for ((index, free) in listOf(2 to true, 3 to false, 4 to true)) {
            assertEquals("move r$index", free, panel.canMove(panel.rows[index]))
            assertEquals("remove r$index", free, panel.canRemove(panel.rows[index]))
        }
    }

    @Test
    fun theLabelsFollowTheCurrentRow() {
        fun labels(panel: PlayerListPanelModel) =
            panel.rows.mapNotNull { row -> panel.labelAbove(row)?.let { "${row.id} $it" } }
        val panel = model(queue(current = "r3"))
        assertEquals(listOf("r3 Now playing", "r4 Up next"), labels(panel))
        assertEquals(listOf("r3 Now playing", "r6 Up next"), labels(panel.move(from = 6, to = 4).first))
    }

    @Test
    fun itOpensTwoRowsBeforeTheCurrentOne() {
        assertEquals("r1", model(queue(current = "r3")).scrollTarget())
        assertEquals("r0", model(queue(current = "r1")).scrollTarget())
        assertNull(model(queue(current = "r99")).scrollTarget())
    }

    @Test
    fun anEdgeAsksOnceForWhatLiesBeyond() {
        val (asked, below) = model(window).edge(visible = 365)
        assertEquals(PlayerListAction.Open("queue", around = 2665), below)
        assertNull(asked.edge(visible = 366).second)
        assertEquals(PlayerListAction.Open("queue", around = 2330), model(window).edge(visible = 30).second)
    }

    @Test
    fun theListsOwnEndsAskNothing() {
        assertNull(model(queue(offset = 0, count = 400, total = 5000)).edge(visible = 0).second)
        assertNull(model(queue(offset = 4600, count = 400, total = 5000)).edge(visible = 399).second)
    }

    // The queue starts on the track playing (825): nothing above it is asked for.
    @Test
    fun theTopEdgeStopsAtTheFirstRowShown() {
        assertNull(model(window.copy(first = 2300)).edge(visible = 30).second)
        assertEquals(
            PlayerListAction.Open("queue", around = 2330),
            model(window.copy(first = 2000)).edge(visible = 30).second,
        )
    }

    @Test
    fun nothingLandsAboveAFixedFirstRow() {
        val (panel, asked) = model(queue(current = "r0")).move(from = 3, to = 0)
        assertNull(asked)
        assertEquals(rows(0, 11), panel.rows)
        assertEquals(PlayerListAction.Move("queue", from = 3, to = 1), panel.move(from = 3, to = 1).second)
    }

    @Test
    fun aNewWindowCanAskAgain() {
        val asked = model(window).edge(visible = 365).first
        val next = asked.apply(queue(offset = 2465, count = 400, total = 5000))
        assertEquals(PlayerListAction.Open("queue", around = 2835), next.edge(visible = 370).second)
    }

    @Test
    fun theActionRowPlaysItsId() {
        val action = PlayerListActionRow("playlist.new", "Create new playlist")
        assertEquals(PlayerListAction.Play("playlists", "playlist.new"), model(playlists(action = action)).pressAction())
        assertNull(model(playlists()).pressAction())
    }

    @Test
    fun aBlankNameIsNotSent() {
        val panel = model(playlists(prompt = prompt))
        assertFalse(panel.canSubmit(""))
        assertFalse(panel.canSubmit("   "))
        assertNull(panel.submit("   "))
        assertTrue(panel.canSubmit("Road trip"))
    }

    @Test
    fun aNameIsSentTrimmed() {
        assertEquals(
            PlayerListAction.Submit("playlists", "Road trip"),
            model(playlists(prompt = prompt)).submit("  Road trip "),
        )
    }

    @Test
    fun aBusyPromptSendsNothing() {
        val busy = model(playlists(prompt = prompt.copy(busy = "Loading...")))
        assertFalse(busy.canSubmit("Road trip"))
        assertNull(busy.submit("Road trip"))
        assertNull(model(playlists()).submit("Road trip"))
    }

    @Test
    fun leavingThePromptAsksForTheRows() {
        assertEquals(PlayerListAction.Open("playlists", around = null), model(playlists(prompt = prompt)).leavePrompt())
        assertNull(model(playlists()).leavePrompt())
    }

    @Test
    fun theFailureOrTheWaitOrTheCheckIsWhatIsTold() {
        val adding = "Loading..."
        val added = "Added to r1"
        val failed = "Failed to add to playlist"
        assertNull(model(playlists()).announcement)
        assertEquals(adding, model(playlists(busy = adding)).announcement)
        assertEquals(adding, model(playlists(prompt = prompt.copy(busy = adding))).announcement)
        assertEquals(added, model(playlists(check = added)).announcement)
        assertEquals(failed, model(playlists(error = failed, check = added)).announcement)
        assertNull(model(null).announcement)
    }

    @Test
    fun aTabAsksForItsPane() {
        val panel = model(pane("chapters"))
        assertEquals(PlayerListAction.Open("bookmarks", around = null), panel.selectTab("bookmarks"))
        assertTrue(panel.isShown)
        assertEquals(pane("chapters").rows, panel.rows)
        assertEquals(pane("bookmarks").rows, panel.apply(pane("bookmarks")).rows)
    }

    @Test
    fun theTabShownAsksNothing() {
        assertNull(model(pane("chapters")).selectTab("chapters"))
    }

    // A tab pressed, then the panel closed: the pane it asked for does not open it again.
    @Test
    fun aPaneClosedByHandStaysClosed() {
        val (closed, asked) = model(pane("bookmarks")).close()
        assertEquals(PlayerListAction.Close("bookmarks"), asked)
        val answered = closed.apply(pane("chapters"))
        assertFalse(answered.isShown)
        assertTrue(answered.apply(null).apply(pane("chapters")).isShown)
    }

    @Test
    fun aListThatDoesNotReorderOnlyRemoves() {
        val fixed = model(queue().copy(reorder = false))
        assertTrue(fixed.rows.none(fixed::canMove))
        assertTrue(fixed.rows.all(fixed::canRemove))
        assertTrue(fixed.removesWithABin)
        assertNull(fixed.move(from = 1, to = 3).second)
        val free = model(queue())
        assertTrue(free.canMove(free.rows[1]))
        assertFalse(free.removesWithABin)
    }

    @Test
    fun onlyTheCurrentRowShowsProgress() {
        fun shown(list: PlayerList) = model(list).let { panel -> panel.rows.filter(panel::showsProgress).map { it.id } }
        assertEquals(listOf("chapters5"), shown(pane("chapters", current = "chapters5", showsProgress = true)))
        assertEquals(emptyList<String>(), shown(pane("chapters", current = "chapters5")))
    }

    @Test
    fun onlyAQueueNamesItsTv() {
        assertTrue(model(queue(editable = false)).namesOutput)
        assertFalse(model(pane("chapters")).namesOutput)
        assertFalse(model(queue()).namesOutput)
    }

    @Test
    fun anActionReadsAsTheContractSaysIt() {
        val bodies = listOf(
            PlayerListAction.Open("queue", around = null) to mapOf("type" to "listOpen", "list" to "queue"),
            PlayerListAction.Open("queue", around = 2665) to mapOf("type" to "listOpen", "list" to "queue", "around" to 2665),
            PlayerListAction.Close("queue") to mapOf("type" to "listClose", "list" to "queue"),
            PlayerListAction.Play("queue", "r1") to mapOf("type" to "listPlay", "list" to "queue", "id" to "r1"),
            PlayerListAction.Move("queue", from = 2310, to = 2312) to
                mapOf("type" to "listMove", "list" to "queue", "from" to 2310, "to" to 2312),
            PlayerListAction.Remove("queue", "r1") to mapOf("type" to "listRemove", "list" to "queue", "id" to "r1"),
            PlayerListAction.Submit("playlists", "Road trip") to
                mapOf("type" to "listSubmit", "list" to "playlists", "text" to "Road trip"),
        )
        bodies.forEach { (action, body) -> assertEquals(body, action.body()) }
    }
}
