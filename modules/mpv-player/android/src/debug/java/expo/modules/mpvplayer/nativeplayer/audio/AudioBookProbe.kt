package expo.modules.mpvplayer.nativeplayer.audio

import expo.modules.mpvplayer.nativeplayer.AudioPlayerBookRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerCapabilitiesRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerConfigRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerListActionRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerListRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerListRowRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerListTabRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerMenuLineRecord
import expo.modules.mpvplayer.nativeplayer.AudioRateRangeRecord
import expo.modules.mpvplayer.nativeplayer.ui.formatTimeSec
import kotlin.math.roundToInt

/**
 * The book AudioPlayerProbe plays: chapters of ten minutes, opened in the sixth. As the app does, it sends the chapter's
 * bar, and hears seeks in the chapter and skips in the book. iOS: AudioBookProbe.swift.
 */
internal class ProbeBook(chapters: Int, finished: Boolean, bookmarks: Int, tabs: List<String>?) {
    private val count = chapters.coerceAtLeast(1)
    private val durationSec = count * CHAPTER_SEC

    /** In the book. */
    private var position = if (finished) durationSec else minOf(5, count - 1) * CHAPTER_SEC + 447
    private var rate = 1.25
    var bookmarked = false
    private var bookmarksMade = 0
    private val panes = PANES.zip(tabs ?: listOf("Chapters", "Bookmarks", "Up next"))
    private val bookmarks = mutableListOf<Mark>()

    /** The books that wait. */
    private val queue = mutableListOf(
        Waiting("probe-book-2", "The War of the Worlds", "H. G. Wells"),
        Waiting("probe-book-3", "A Christmas Carol", "Charles Dickens"),
    )

    init {
        MARKS.take(bookmarks.coerceAtLeast(0)).filter { it < durationSec }.forEach(::addBookmark)
    }

    private class Mark(val id: String, val position: Double)
    private class Waiting(val id: String, val title: String, val author: String)

    val chapter get() = (position / CHAPTER_SEC).toInt().coerceAtMost(count - 1)
    private val chapterStart get() = chapter * CHAPTER_SEC
    val inChapter get() = position - chapterStart

    /** One second later; false once the book is over. */
    fun tick(): Boolean {
        go(position + rate)
        return position < durationSec
    }

    private fun addBookmark(at: Double) {
        bookmarks += Mark("mark-${++bookmarksMade}", at)
    }

    /** What moves in the book, or changes its speed or its lists; false for any other action. */
    fun apply(action: Map<String, Any?>): Boolean {
        when (action["type"]) {
            "seek" -> go(chapterStart + action["positionSec"] as Double)
            "skip" -> go(position + if (action["direction"] == "back") -BACK_SEC else FORWARD_SEC)
            "next" -> if (chapter < count - 1) position = chapterStart + CHAPTER_SEC
            "previous" -> go(chapterStart - CHAPTER_SEC)
            "menu" -> rate = RATES.firstOrNull { speedId(it) == action["id"] } ?: return false
            "listPlay", "listMove", "listRemove" -> changeList(action)
            else -> return false
        }
        return true
    }

    /** A book that waits is not opened: its line in the log is all there is of it. */
    private fun changeList(action: Map<String, Any?>) {
        val id = action["id"]
        when (action["list"] to action["type"]) {
            "chapters" to "listPlay" -> go((id as String).toInt() * CHAPTER_SEC)
            "bookmarks" to "listPlay" ->
                if (id == BOOKMARK_ADD) addBookmark(position) else bookmarks.firstOrNull { it.id == id }?.let { go(it.position) }
            "bookmarks" to "listRemove" -> bookmarks.removeAll { it.id == id }
            "upNext" to "listRemove" -> queue.removeAll { it.id == id }
            // The first row is the book playing.
            "upNext" to "listMove" ->
                queue.add((action["to"] as Int - 1).coerceAtLeast(0), queue.removeAt(action["from"] as Int - 1))
        }
    }

    /** The app's own are chapterList, bookmarkList and upNextList (utils/audioPlayer). */
    fun list(id: String, title: String?, artwork: String?) = AudioPlayerListRecord().also {
        it.id = id
        it.tabs = panes.map { (id, title) -> AudioPlayerListTabRecord().also { tab -> tab.id = id; tab.title = title } }
        it.title = panes.toMap()[id].orEmpty()
        when (id) {
            "bookmarks" -> fillBookmarks(it)
            "upNext" -> fillUpNext(it, title, artwork)
            else -> fillChapters(it)
        }
        it.total = it.rows.size
    }

    private fun row(id: String, title: String, subtitle: String? = null) = AudioPlayerListRowRecord().also {
        it.id = id
        it.title = title
        it.subtitle = subtitle
    }

    private fun fillChapters(list: AudioPlayerListRecord) {
        val minutes = (durationSec / 60).toInt()
        list.caption = "$count chapters, ${minutes / 60} h ${minutes % 60} min"
        list.showsProgress = true
        list.currentId = "$chapter"
        list.rows = List(count) { index ->
            row("$index", name(index)).also {
                it.number = "${index + 1}"
                it.trailing = "${(CHAPTER_SEC / 60).toInt()} min"
            }
        }
    }

    private fun fillBookmarks(list: AudioPlayerListRecord) {
        list.caption = if (bookmarks.isEmpty()) null else "${bookmarks.size} bookmarks"
        list.emptyTitle = "No bookmarks yet"
        list.emptyText = "Mark a moment to come back to it later."
        list.editable = true
        list.reorder = false
        list.action = AudioPlayerListActionRecord().also {
            it.id = BOOKMARK_ADD
            it.title = "Add a bookmark here"
            it.showsPosition = true
        }
        list.rows = bookmarks.map { mark ->
            val place = (mark.position / CHAPTER_SEC).toInt().coerceAtMost(count - 1)
            val time = formatTimeSec(mark.position - place * CHAPTER_SEC)
            val row = if (count > 1) row(mark.id, name(place), "$time into chapter ${place + 1}") else row(mark.id, time)
            row.also { it.icon = "bookmark" }
        }
    }

    private fun fillUpNext(list: AudioPlayerListRecord, title: String?, artwork: String?) {
        list.caption = if (queue.isEmpty()) null else "${queue.size} books"
        list.note = if (queue.isEmpty()) "No books queued. Add one from its menu." else null
        list.editable = true
        list.currentId = ID
        list.currentLabel = "Now playing"
        list.nextLabel = "Up next"
        list.rows = listOf(row(ID, title ?: TITLE, AUTHOR)) + queue.map { row(it.id, it.title, it.author) }
        list.rows.forEach { it.imageUri = artwork }
    }

    private fun name(chapter: Int) = NAMES.getOrElse(chapter) { "Chapter ${it + 1}" }

    private fun go(to: Double) {
        position = to.coerceIn(0.0, durationSec)
    }

    private fun speedId(rate: Double) = "speed.${rate.toString().removeSuffix(".0")}"

    fun speedLines(): List<AudioPlayerMenuLineRecord> {
        fun line(id: String, label: String) = AudioPlayerMenuLineRecord().also {
            it.id = id
            it.group = AudioMenuGroup.SPEED.js
            it.label = label
        }
        return listOf(line("speed.title", "Speed").also { it.role = "title" }) +
            RATES.map { choice -> line(speedId(choice), "$choice×").also { it.checked = choice == rate } }
    }

    private fun note(): String {
        if (position >= durationSec) return "Finished"
        val minutes = ((durationSec - position) / rate / 60).roundToInt()
        val left = if (minutes < 60) "$minutes min left" else "${minutes / 60} h ${minutes % 60} min left"
        return "$left · ${(position / durationSec * 100).roundToInt()}%"
    }

    /** The book's own part of the config; the rest is what the probe sends for music. */
    fun fill(config: AudioPlayerConfigRecord, title: String?) {
        config.kind = "book"
        config.metadata?.let {
            it.itemId = ID
            it.title = title ?: TITLE
            it.subtitle = AUTHOR
        }
        config.positionSec = inChapter
        config.durationSec = CHAPTER_SEC
        config.rate = rate
        config.ui.seekBackwardSec = BACK_SEC
        config.ui.seekForwardSec = FORWARD_SEC
        config.book = AudioPlayerBookRecord().also {
            if (count > 1) {
                it.chapterTitle = name(chapter)
                it.chapterCount = "${chapter + 1} of $count"
            }
            it.note = note()
            it.speedLabel = "$rate×"
            it.speedOn = rate != 1.0
            it.bookmarked = bookmarked
        }
        config.capabilities = AudioPlayerCapabilitiesRecord().also {
            it.sleepTimer = true
            it.speed = AudioRateRangeRecord().also { range -> range.min = RATES.min(); range.max = RATES.max() }
            it.bookmark = true
            it.bookPanel = true
            it.showsPreviousNext = count > 1
            it.canGoNext = chapter < count - 1
        }
    }

    companion object {
        const val CHAPTER_SEC = 600.0

        /** How long the bookmark stays filled: AUDIO_PLAYER_BOOKMARK_SHOWN_MS. */
        const val BOOKMARK_MS = 3_000L
        private const val BACK_SEC = 15.0
        private const val FORWARD_SEC = 30.0
        private const val ID = "probe-book"
        private const val TITLE = "Alice's Adventures in Wonderland"
        private const val AUTHOR = "Lewis Carroll"
        private const val BOOKMARK_ADD = "bookmark.add"

        /** Where its bookmarks are at first, in the book. */
        private val MARKS = listOf(252.0, 2_980.0, 3_125.0)

        /** BOOK_LISTS (utils/audioPlayer/audioPlayerList.ts). */
        private val PANES = listOf("chapters", "bookmarks", "upNext")
        private val NAMES = listOf(
            "Down the Rabbit Hole", "The Pool of Tears", "A Caucus-Race and a Long Tale", "The Rabbit Sends in a Little Bill",
            "Advice from a Caterpillar", "Pig and Pepper", "A Mad Tea-Party", "The Queen's Croquet-Ground",
            "The Mock Turtle's Story", "The Lobster Quadrille", "Who Stole the Tarts?", "Alice's Evidence",
        )

        /** AUDIOBOOK_PLAYBACK_RATES (constants/Audiobooks.ts). */
        private val RATES = listOf(0.5, 0.75, 0.9, 1.0, 1.1, 1.2, 1.25, 1.3, 1.4, 1.5, 1.75, 2.0, 2.5, 3.0)
    }
}
