package expo.modules.mpvplayer.nativeplayer.audio

import expo.modules.mpvplayer.nativeplayer.AudioPlayerBookRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerCapabilitiesRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerConfigRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerMenuLineRecord
import expo.modules.mpvplayer.nativeplayer.AudioRateRangeRecord
import kotlin.math.roundToInt

/**
 * The book AudioPlayerProbe plays: chapters of ten minutes, opened in the sixth. As the app does, it sends the chapter's
 * bar, and hears seeks in the chapter and skips in the book. iOS: AudioBookProbe.swift.
 */
internal class ProbeBook(chapters: Int, finished: Boolean) {
    private val count = chapters.coerceAtLeast(1)
    private val durationSec = count * CHAPTER_SEC

    /** In the book. */
    private var position = if (finished) durationSec else minOf(5, count - 1) * CHAPTER_SEC + 447
    private var rate = 1.25
    var bookmarked = false

    val chapter get() = (position / CHAPTER_SEC).toInt().coerceAtMost(count - 1)
    private val chapterStart get() = chapter * CHAPTER_SEC
    val inChapter get() = position - chapterStart

    /** One second later; false once the book is over. */
    fun tick(): Boolean {
        go(position + rate)
        return position < durationSec
    }

    /** What moves in the book or changes its speed; false for any other action. */
    fun apply(action: Map<String, Any?>): Boolean {
        when (action["type"]) {
            "seek" -> go(chapterStart + action["positionSec"] as Double)
            "skip" -> go(position + if (action["direction"] == "back") -BACK_SEC else FORWARD_SEC)
            "next" -> if (chapter < count - 1) position = chapterStart + CHAPTER_SEC
            "previous" -> go(chapterStart - CHAPTER_SEC)
            "menu" -> rate = RATES.firstOrNull { speedId(it) == action["id"] } ?: return false
            else -> return false
        }
        return true
    }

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
            it.itemId = "probe-book"
            it.title = title ?: "Alice's Adventures in Wonderland"
            it.subtitle = "Lewis Carroll"
        }
        config.positionSec = inChapter
        config.durationSec = CHAPTER_SEC
        config.rate = rate
        config.ui.seekBackwardSec = BACK_SEC
        config.ui.seekForwardSec = FORWARD_SEC
        config.book = AudioPlayerBookRecord().also {
            if (count > 1) {
                it.chapterTitle = NAMES.getOrElse(chapter) { index -> "Chapter ${index + 1}" }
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
        private val NAMES = listOf(
            "Down the Rabbit-Hole", "The Pool of Tears", "A Caucus-Race and a Long Tale", "The Rabbit Sends in a Little Bill",
            "Advice from a Caterpillar", "Pig and Pepper", "A Mad Tea-Party", "The Queen's Croquet-Ground",
            "The Mock Turtle's Story", "The Lobster Quadrille", "Who Stole the Tarts?", "Alice's Evidence",
        )

        /** AUDIOBOOK_PLAYBACK_RATES (constants/Audiobooks.ts). */
        private val RATES = listOf(0.5, 0.75, 0.9, 1.0, 1.1, 1.2, 1.25, 1.3, 1.4, 1.5, 1.75, 2.0, 2.5, 3.0)
    }
}
