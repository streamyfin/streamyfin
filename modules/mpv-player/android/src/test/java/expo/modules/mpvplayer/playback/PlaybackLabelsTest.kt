package expo.modules.mpvplayer.playback

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

class PlaybackLabelsTest {
    @After
    fun forget() = PlaybackLabels.set(emptyMap())

    @Test
    fun `says what JS sent last`() {
        PlaybackLabels.set(mapOf("pause" to "Pause", "skipBackSeconds" to "Reculer de %SECONDS% secondes"))
        assertEquals("Reculer de 10 secondes", PlaybackLabels.skipBackBy(10))

        PlaybackLabels.set(mapOf("skipBackSeconds" to "%SECONDS% Sekunden zurück"))
        assertEquals("10 Sekunden zurück", PlaybackLabels.skipBackBy(10))
    }

    @Test
    fun `falls back to English for what was not sent, or sent empty`() {
        PlaybackLabels.set(mapOf("play" to ""))
        assertEquals("Play", PlaybackLabels.play)
        assertEquals("Forward 30 seconds", PlaybackLabels.skipForwardBy(30))
        assertEquals("Previous track", PlaybackLabels.previousTrack)
        assertEquals("Next track", PlaybackLabels.nextTrack)
    }
}
