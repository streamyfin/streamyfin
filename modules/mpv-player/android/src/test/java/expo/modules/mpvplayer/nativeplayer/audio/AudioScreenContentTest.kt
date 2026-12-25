package expo.modules.mpvplayer.nativeplayer.audio

import expo.modules.mpvplayer.nativeplayer.remote.RemoteScreenModel
import expo.modules.mpvplayer.nativeplayer.remote.TargetLabel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

// What each place of the audio screen holds, from what JS sent: a button the output lacks is not drawn, one that
// cannot answer now is drawn dimmed. Twin of AudioScreenContentTests.swift: the same cases, names and values.
class AudioScreenContentTest {
    /** Everything a phone offers for music. */
    private val everything = AudioCapabilities(
        shuffle = true, shuffleEnabled = true, repeatMode = true, favorite = true, queue = true, queueEdit = true,
        sleepTimer = true, speed = null, bookmark = false, bookPanel = false, showsPreviousNext = true, canGoNext = true,
    )

    /** Music on the phone, nothing lit. */
    private val music = AudioScreenInput(
        kind = "music", loading = false, durationSec = 240.0, capabilities = everything, shuffled = false,
        repeatMode = AudioRepeat.OFF, favorite = false, sleepTimerLabel = null, outputName = null,
    )

    @Test
    fun musicOnThePhone() {
        val shown = AudioScreenContent.of(music)
        assertEquals(
            listOf(
                AudioTransportSlot.Shuffle(on = false, enabled = true),
                AudioTransportSlot.Previous(enabled = true),
                AudioTransportSlot.Play,
                AudioTransportSlot.Next(enabled = true),
                AudioTransportSlot.Repeat(AudioRepeat.OFF),
            ),
            shown.transport,
        )
        assertEquals(AudioTrailing.Favorite(on = false), shown.trailing)
        assertEquals(listOf(AudioBottomItem.SleepTimer(on = false), AudioBottomItem.Queue), shown.bottom)
        assertNull(shown.outputName)
        assertNull(shown.barNote)
    }

    @Test
    fun musicOnATvThatCannotEdit() {
        val shown = AudioScreenContent.of(
            music.copy(capabilities = everything.copy(shuffleEnabled = false, sleepTimer = false), outputName = "Salon"),
        )
        assertEquals(AudioTransportSlot.Shuffle(on = false, enabled = false), shown.transport.first())
        assertEquals(listOf(AudioBottomItem.Queue), shown.bottom)
        assertEquals("Salon", shown.outputName)
    }

    @Test
    fun theLastTrack() {
        val shown = AudioScreenContent.of(music.copy(capabilities = everything.copy(canGoNext = false)))
        assertEquals(AudioTransportSlot.Next(enabled = false), shown.transport[3])
        // The session starts the track again there.
        assertEquals(AudioTransportSlot.Previous(enabled = true), shown.transport[1])
    }

    @Test
    fun repeatOneWithARunningTimer() {
        val input = music.copy(repeatMode = AudioRepeat.ONE, sleepTimerLabel = "12:40")
        val shown = AudioScreenContent.of(input)
        assertEquals(AudioTransportSlot.Repeat(AudioRepeat.ONE), shown.transport.last())
        assertEquals(AudioBottomItem.SleepTimer(on = true), shown.bottom.first())
        // Each second of the timer leaves the content equal: it is published again for nothing else.
        assertEquals(shown, AudioScreenContent.of(input.copy(sleepTimerLabel = "12:39")))
    }

    @Test
    fun aFavorite() {
        assertEquals(AudioTrailing.Favorite(on = true), AudioScreenContent.of(music.copy(favorite = true)).trailing)
    }

    @Test
    fun whatTheOutputLacksIsNotDrawn() {
        val bare = everything.copy(favorite = false, queue = false, shuffle = false, repeatMode = false)
        val shown = AudioScreenContent.of(music.copy(capabilities = bare))
        assertNull(shown.trailing)
        assertEquals(listOf(AudioBottomItem.SleepTimer(on = false)), shown.bottom)
        assertEquals(
            listOf(AudioTransportSlot.Previous(enabled = true), AudioTransportSlot.Play, AudioTransportSlot.Next(enabled = true)),
            shown.transport,
        )
        assertEquals(
            listOf(
                AudioTransportSlot.Shuffle(on = false, enabled = true),
                AudioTransportSlot.Play,
                AudioTransportSlot.Repeat(AudioRepeat.OFF),
            ),
            AudioScreenContent.of(music.copy(capabilities = everything.copy(showsPreviousNext = false))).transport,
        )
    }

    @Test
    fun theScreenModel() {
        val loading = RemoteScreenModel(
            targetLabel = TargetLabel.Name("Salon"), controlsDimmed = false, transportEnabled = true, seekEnabled = false, barDimmed = true,
            trackMenusEnabled = false, showsEpisodes = false, showsTrackMenus = false, showsMoreMenu = true,
            showsPreviousNext = true, playShowsSpinner = true, nextUpVisible = false, failure = null, canPlayHere = false,
            showsSkip = false, closes = null,
        )
        val onTv = music.copy(outputName = "Salon")
        assertEquals(loading, AudioScreenContent.of(onTv.copy(loading = true, durationSec = 0.0), showsLoading = true).screenModel)
        assertEquals(
            loading.copy(seekEnabled = true, barDimmed = false, playShowsSpinner = false),
            AudioScreenContent.of(onTv).screenModel,
        )
    }

    /** A choice of one button's menu, with nothing special about it. */
    private fun line(id: String, group: AudioMenuGroup, isTitle: Boolean = false) = AudioMenuLine(
        id = id, group = group, label = id, isTitle = isTitle, icon = null, checked = false, enabled = true,
        destructive = false, separatorBefore = false,
    )

    @Test
    fun theMenuLinesGoToTheirButton() {
        val shown = AudioScreenContent.of(
            music.copy(
                menu = listOf(
                    line("speed.1", AudioMenuGroup.SPEED), line("playNext", AudioMenuGroup.MORE),
                    line("sleep.off", AudioMenuGroup.SLEEP_TIMER), line("speed.2", AudioMenuGroup.SPEED),
                    line("sleep.5", AudioMenuGroup.SLEEP_TIMER), line("addToQueue", AudioMenuGroup.MORE),
                ),
            ),
        )
        assertEquals(listOf("playNext", "addToQueue"), shown.more.lines.map { it.id })
        assertEquals(listOf("sleep.off", "sleep.5"), shown.sleepTimer.lines.map { it.id })
        assertEquals(listOf("speed.1", "speed.2"), shown.speed.lines.map { it.id })
    }

    @Test
    fun aTitleLineIsTheMenusHeading() {
        val off = line("sleep.off", AudioMenuGroup.SLEEP_TIMER)
        val title = line("sleep.title", AudioMenuGroup.SLEEP_TIMER, isTitle = true)
        assertEquals(
            AudioButtonMenu("sleep.title", listOf(off)),
            AudioScreenContent.of(music.copy(menu = listOf(title, off))).sleepTimer,
        )
    }

    @Test
    fun aMenuWithoutLinesIsEmpty() {
        val shown = AudioScreenContent.of(music)
        val empty = AudioButtonMenu(title = null, lines = emptyList())
        assertEquals(listOf(empty, empty, empty), listOf(shown.more, shown.sleepTimer, shown.speed))
    }

    @Test
    fun aReconnectingTvDimsTheControls() {
        for (reconnecting in listOf(true, false)) {
            val model = AudioScreenContent.of(
                music.copy(outputName = "Salon", loading = reconnecting, reconnecting = reconnecting),
                showsLoading = reconnecting,
            ).screenModel
            assertEquals(if (reconnecting) TargetLabel.Reconnecting else TargetLabel.Name("Salon"), model.targetLabel)
            assertEquals(reconnecting, model.controlsDimmed)
            assertEquals(!reconnecting, model.transportEnabled)
            assertEquals(!reconnecting, model.seekEnabled)
            assertEquals(reconnecting, model.barDimmed)
            assertEquals(false, model.playShowsSpinner)
        }
    }

    @Test
    fun reconnectingChangesNothingElse() {
        val onTv = music.copy(outputName = "Salon")
        val steady = AudioScreenContent.of(onTv)
        val shown = AudioScreenContent.of(onTv.copy(reconnecting = true))
        assertEquals(steady.transport, shown.transport)
        assertEquals(steady.trailing, shown.trailing)
        assertEquals(steady.bottom, shown.bottom)
    }

    /** The book of the mockups on the phone, everything offered: its sixth chapter, at 1.25. */
    private val bookFields = AudioBookInput(
        chapterTitle = "Pig and Pepper", chapterCount = "6 of 12", note = "1 h 15 min left · 44%", speedLabel = "1.25×",
        speedOn = true, bookmarked = false,
    )
    private val bookOffers = AudioCapabilities(
        shuffle = false, shuffleEnabled = false, repeatMode = false, favorite = false, queue = false, queueEdit = false,
        sleepTimer = true, speed = AudioRateRange(0.5, 3.0), bookmark = true, bookPanel = true, showsPreviousNext = true,
        canGoNext = true,
    )
    private val book = music.copy(kind = "book", durationSec = 600.0, capabilities = bookOffers, book = bookFields)

    private val bookTransport = listOf(
        AudioTransportSlot.Previous(enabled = true),
        AudioTransportSlot.SeekBack,
        AudioTransportSlot.Play,
        AudioTransportSlot.SeekForward,
        AudioTransportSlot.Next(enabled = true),
    )

    @Test
    fun aBookOnThePhone() {
        val shown = AudioScreenContent.of(book)
        assertEquals(bookTransport, shown.transport)
        assertEquals(AudioTrailing.Bookmark(on = false), shown.trailing)
        assertEquals(
            listOf(AudioBottomItem.Speed("1.25×", on = true), AudioBottomItem.SleepTimer(on = false), AudioBottomItem.BookPanel),
            shown.bottom,
        )
        assertEquals(AudioChapterLine("Pig and Pepper", "6 of 12"), shown.chapterLine)
        assertEquals("1 h 15 min left · 44%", shown.barNote)
        assertEquals(true, shown.barAtSpeed)
        assertEquals(true, shown.skipsByAction)
    }

    @Test
    fun aBookOfOneChapter() {
        val shown = AudioScreenContent.of(
            book.copy(
                capabilities = bookOffers.copy(showsPreviousNext = false),
                book = bookFields.copy(chapterTitle = null, chapterCount = null),
            ),
        )
        assertEquals(listOf(AudioTransportSlot.SeekBack, AudioTransportSlot.Play, AudioTransportSlot.SeekForward), shown.transport)
        assertNull(shown.chapterLine)
    }

    @Test
    fun aFinishedBook() {
        val shown = AudioScreenContent.of(
            book.copy(capabilities = bookOffers.copy(canGoNext = false), book = bookFields.copy(note = "Finished")),
        )
        assertEquals(AudioTransportSlot.Next(enabled = false), shown.transport.last())
        assertEquals(AudioTransportSlot.Previous(enabled = true), shown.transport.first())
        assertEquals("Finished", shown.barNote)
    }

    @Test
    fun aBookmarkJustAdded() {
        val shown = AudioScreenContent.of(book.copy(sleepTimerLabel = "29 min", book = bookFields.copy(bookmarked = true)))
        assertEquals(AudioTrailing.Bookmark(on = true), shown.trailing)
        assertEquals(AudioBottomItem.SleepTimer(on = true), shown.bottom[1])
    }

    @Test
    fun theBookmarkSaysWhetherItIsSet() {
        for ((on, name) in listOf(false to "Add a bookmark here", true to "Bookmark added")) {
            assertEquals(name, AudioScreenContent.bookmarkName(on, add = "Add a bookmark here", added = "Bookmark added"))
        }
    }

    @Test
    fun aSpeedOfOne() {
        val shown = AudioScreenContent.of(book.copy(book = bookFields.copy(speedLabel = "1.0×", speedOn = false)))
        assertEquals(AudioBottomItem.Speed("1.0×", on = false), shown.bottom.first())
    }

    @Test
    fun aBookOnATvWithoutSpeedOrTimer() {
        val shown = AudioScreenContent.of(
            book.copy(capabilities = bookOffers.copy(speed = null, sleepTimer = false), outputName = "Salon"),
        )
        assertEquals(listOf(AudioBottomItem.BookPanel), shown.bottom)
        assertEquals("Salon", shown.outputName)
    }

    @Test
    fun aBookOnAReconnectingTv() {
        val onTv = book.copy(outputName = "Salon")
        val steady = AudioScreenContent.of(onTv)
        val shown = AudioScreenContent.of(onTv.copy(reconnecting = true))
        assertEquals(TargetLabel.Reconnecting, shown.screenModel.targetLabel)
        assertEquals(true, shown.screenModel.controlsDimmed)
        assertEquals(false, shown.screenModel.transportEnabled)
        assertEquals(false, shown.screenModel.seekEnabled)
        assertEquals(steady.transport, shown.transport)
        assertEquals(steady.trailing, shown.trailing)
        assertEquals(steady.bottom, shown.bottom)
        assertEquals(steady.chapterLine, shown.chapterLine)
    }

    // A seek is refused from the start of a load; the grey bar and the ring wait until it has lasted.
    @Test
    fun whatLoadsHoldsItsBar() {
        for (input in listOf(book, music)) {
            for ((loading, shows) in listOf(false to false, true to false, true to true)) {
                val model = AudioScreenContent.of(input.copy(loading = loading), showsLoading = shows).screenModel
                val what = "${input.kind} $loading $shows"
                assertEquals("$what answers", !loading, model.seekEnabled)
                assertEquals("$what bar", shows, model.barDimmed)
                assertEquals("$what spinner", shows, model.playShowsSpinner)
                assertEquals("$what transport", true, model.transportEnabled)
            }
        }
    }

    // Nothing to seek in, whatever loads.
    @Test
    fun aTrackWithNoLengthDimsItsBar() {
        assertEquals(true, AudioScreenContent.of(music.copy(durationSec = 0.0)).screenModel.barDimmed)
    }

    @Test
    fun whatStandsForAMissingArtwork() {
        assertEquals(AudioEmptyArtwork.MUSIC, AudioScreenContent.of(music).emptyArtwork)
        assertEquals(AudioEmptyArtwork.BOOK, AudioScreenContent.of(book).emptyArtwork)
    }

    @Test
    fun aBookWithoutItsFields() {
        val shown = AudioScreenContent.of(book.copy(book = null))
        assertEquals(bookTransport, shown.transport)
        assertEquals(AudioTrailing.Bookmark(on = false), shown.trailing)
        assertEquals(listOf(AudioBottomItem.SleepTimer(on = false), AudioBottomItem.BookPanel), shown.bottom)
        assertNull(shown.chapterLine)
        assertNull(shown.barNote)
    }

    @Test
    fun musicHasNoneOfIt() {
        val shown = AudioScreenContent.of(music)
        assertNull(shown.chapterLine)
        assertEquals(false, shown.barAtSpeed)
        assertEquals(false, shown.skipsByAction)
    }

    @Test
    fun theTimeLeftCountsAtTheSpeed() {
        val times = AudioBarTimes(note = null, atSpeed = true)
        assertEquals(200.0, times.remaining(300.0, 600.0, 1.5), 1e-9)
        for (speed in listOf(0.0, -1.0, Double.NaN, Double.POSITIVE_INFINITY)) {
            assertEquals("at $speed", 300.0, times.remaining(300.0, 600.0, speed), 1e-9)
        }
        assertEquals(0.0, times.remaining(700.0, 600.0, 1.5), 1e-9)
        assertEquals(300.0, AudioBarTimes(note = null, atSpeed = false).remaining(300.0, 600.0, 1.5), 1e-9)
    }
}
