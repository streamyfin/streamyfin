package expo.modules.mpvplayer.audio

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class QueuedFileSkipTest {
    private val skip = QueuedFileSkip()

    @Test
    fun `nothing is skipped while no file was cut`() {
        assertFalse(skip.active)
        assertFalse(skip.endsHere())
    }

    @Test
    fun `the file mpv went on to is skipped up to its own end`() {
        skip.fileCut(nextQueued = true)
        assertTrue(skip.active)
        // Its end is swallowed, whatever the reason: a server that is down fails it too.
        assertTrue(skip.endsHere())
        assertFalse(skip.active)
        assertFalse(skip.endsHere())
    }

    @Test
    fun `with nothing queued mpv went on to no file`() {
        skip.fileCut(nextQueued = false)
        assertFalse(skip.active)
    }

    @Test
    fun `a load the app asked for ends the wait`() {
        skip.fileCut(nextQueued = true)
        skip.reset()
        assertFalse(skip.active)
    }
}
