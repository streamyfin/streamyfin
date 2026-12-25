package expo.modules.mpvplayer

import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Expo applies a view's props one at a time and calls OnViewDidUpdateProps after the whole
 * update. A source loaded by its own prop started before preview=true arrived in the same
 * update, so the preview's mpv claim did not offer to give the renderer up.
 */
class MpvPlayerViewPreviewTest {
    @Test
    fun aStagedSourceReadsThePropsOfTheWholeUpdateWhenFlushed() {
        var preview = false
        val starts = mutableListOf<Pair<String, Boolean>>()
        val pending = PendingSourceLoad { config -> starts += config.url to preview }

        pending.stage(VideoLoadConfig(url = "file:///clip.mp4"))
        assertEquals(emptyList<Pair<String, Boolean>>(), starts)

        preview = true
        pending.flush()

        assertEquals(listOf("file:///clip.mp4" to true), starts)
    }

    @Test
    fun aFlushedSourceDoesNotLoadAgainOnTheNextPropUpdate() {
        val starts = mutableListOf<String>()
        val pending = PendingSourceLoad { config -> starts += config.url }

        pending.stage(VideoLoadConfig(url = "file:///clip.mp4"))
        pending.flush()
        pending.flush()

        assertEquals(listOf("file:///clip.mp4"), starts)
    }
}
