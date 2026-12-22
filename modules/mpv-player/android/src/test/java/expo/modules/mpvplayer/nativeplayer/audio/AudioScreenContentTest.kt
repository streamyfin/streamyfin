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
            targetLabel = TargetLabel.Name("Salon"), controlsDimmed = false, transportEnabled = true, seekEnabled = false,
            trackMenusEnabled = false, showsEpisodes = false, showsTrackMenus = false, showsMoreMenu = true,
            showsPreviousNext = true, playShowsSpinner = true, nextUpVisible = false, failure = null, canPlayHere = false,
            showsSkip = false, closes = null,
        )
        val onTv = music.copy(outputName = "Salon")
        assertEquals(loading, AudioScreenContent.of(onTv.copy(loading = true, durationSec = 0.0)).screenModel)
        assertEquals(loading.copy(seekEnabled = true, playShowsSpinner = false), AudioScreenContent.of(onTv).screenModel)
    }
}
