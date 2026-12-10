package expo.modules.mpvplayer

import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DetachedPreviewClipTest {
    private val clip = VideoLoadConfig(url = "file:///preview.mp4", loop = true)

    @Test
    fun aPreviewGetsItsClipBackWhenItsScreenReturns() {
        val detached = DetachedPreviewClip()
        detached.keep(preview = true, clip = clip)

        assertEquals(clip, detached.takeBack(queued = null))
    }

    @Test
    fun aSourceSentWhileTheScreenWasAwayWinsOverTheKeptClip() {
        val newer = VideoLoadConfig(url = "file:///newer.mp4", loop = true)
        val detached = DetachedPreviewClip()
        detached.keep(preview = true, clip = clip)

        assertEquals(newer, detached.takeBack(queued = newer))
        assertNull(detached.takeBack(queued = null))
    }

    @Test
    fun theClipComesBackOnce() {
        val detached = DetachedPreviewClip()
        detached.keep(preview = true, clip = clip)
        detached.takeBack(queued = null)

        assertNull(detached.takeBack(queued = null))
    }

    @Test
    fun thePlayerScreenKeepsNothing() {
        val detached = DetachedPreviewClip()
        detached.keep(preview = false, clip = clip)

        assertNull(detached.takeBack(queued = null))
        assertNull(detached.takeBack(queued = clip))
    }

    @Test
    fun aPreviewDetachedWithNoClipGetsNothing() {
        val detached = DetachedPreviewClip()
        detached.keep(preview = true, clip = clip)
        detached.keep(preview = true, clip = null)

        assertNull(detached.takeBack(queued = null))
    }
}
