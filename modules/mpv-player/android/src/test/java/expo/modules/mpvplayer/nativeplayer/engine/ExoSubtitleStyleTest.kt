package expo.modules.mpvplayer.nativeplayer.engine

import android.graphics.Color
import androidx.media3.common.text.Cue
import androidx.media3.ui.CaptionStyleCompat
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RuntimeEnvironment
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The chrome hands every engine the subtitle style mpv reads: a background in mpv's #AARRGGBB
 * (utils/subtitles/subtitleStyle.ts). ExoPlayer read it as #RRGGBBAA, so the background's alpha
 * was the blue channel, 00, and the background never showed.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ExoSubtitleStyleTest {
    private val engine = ExoPlayerEngine(RuntimeEnvironment.getApplication())

    @After
    fun release() {
        engine.stop()
    }

    private fun showACue() {
        engine.setSubtitleCuesForTest(listOf(Cue.Builder().setText("subtitle").build()))
    }

    private fun appliedStyle() = requireNotNull(engine.appliedSubtitleStyle)

    private fun renderedCue() = engine.appliedSubtitleCues.single()

    // The settings' background at 60% opacity.
    @Test
    fun aBackgroundIsReadAsMpvWritesIt() {
        showACue()
        engine.setSubtitleStyle(mapOf("background" to "#99000000"))

        assertEquals(CaptionStyleCompat.EDGE_TYPE_NONE, appliedStyle().edgeType)
        assertEquals(Color.argb(0x99, 0, 0, 0), renderedCue().windowColor)
    }

    @Test
    fun noBackgroundKeepsTheOutline() {
        showACue()
        engine.setSubtitleStyle(mapOf("background" to ""))

        assertEquals(CaptionStyleCompat.EDGE_TYPE_OUTLINE, appliedStyle().edgeType)
        assertEquals(Color.TRANSPARENT, renderedCue().windowColor)
        assertEquals(0, Color.alpha(renderedCue().windowColor))
    }

    // mpv takes the same #AARRGGBB for the text.
    @Test
    fun aTextColourIsReadAsMpvWritesIt() {
        engine.setSubtitleStyle(mapOf("color" to "#FFFFFF00"))
        assertEquals(Color.argb(0xFF, 0xFF, 0xFF, 0), appliedStyle().foregroundColor)

        engine.setSubtitleStyle(mapOf("color" to "#00FFFF"))
        assertEquals(Color.rgb(0, 0xFF, 0xFF), appliedStyle().foregroundColor)
    }
}
