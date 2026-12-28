package expo.modules.mpvplayer

import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/**
 * An exact start decodes everything from the keyframe before it. On a slow network that kept the
 * screen black for up to 8 seconds more, so past a delay the film starts on that keyframe instead.
 */
class MpvStartFallbackTest {
    private val delays = mutableListOf<Long>()
    private val scheduled = mutableListOf<Runnable>()
    private val seeks = mutableListOf<Double>()
    private val fallback = MpvStartFallback(
        schedule = { task, delayMs -> delays += delayMs; scheduled += task },
        unschedule = { scheduled -= it },
        seekToKeyframe = { seeks += it },
    )

    /** Runs what is due, as the main thread does once the delay is over. */
    private fun delayPasses() = scheduled.toList().forEach { scheduled -= it; it.run() }

    @Test
    fun startsAtTheKeyframeWhenNoImageCameInTime() {
        fallback.arm(612.4)
        fallback.onSeekStarted()
        delayPasses()

        assertEquals(listOf(PlayerConstants.EXACT_START_FALLBACK_MS), delays)
        assertEquals(listOf(612.4), seeks)
        assertFalse(fallback.isArmed)
    }

    // A server slow to open the file must not cost the start its exactness.
    @Test
    fun countsFromTheSeekNotFromTheLoad() {
        fallback.arm(612.4)

        assertEquals(emptyList<Long>(), delays)
    }

    @Test
    fun leavesAStartWhoseImageCameInTime() {
        fallback.arm(612.4)
        fallback.onSeekStarted()
        fallback.cancel()
        delayPasses()

        assertEquals(emptyList<Double>(), seeks)
    }

    // The image and the delay can meet: the task is already off the queue when the image comes.
    @Test
    fun leavesItWhenTheImageBeatsATaskAlreadyRunning() {
        fallback.arm(612.4)
        fallback.onSeekStarted()
        val due = scheduled.single()
        fallback.cancel()
        due.run()

        assertEquals(emptyList<Double>(), seeks)
    }

    @Test
    fun leavesALaterSeekAlone() {
        fallback.arm(612.4)
        fallback.onSeekStarted()
        fallback.cancel()
        fallback.onSeekStarted()

        assertEquals(1, delays.size)
        assertEquals(emptyList<Runnable>(), scheduled)
    }

    // The keyframe seek raises a seek event of its own.
    @Test
    fun fallsBackOnce() {
        fallback.arm(612.4)
        fallback.onSeekStarted()
        delayPasses()
        fallback.onSeekStarted()
        delayPasses()

        assertEquals(listOf(612.4), seeks)
    }

    @Test
    fun aStartFromTheBeginningHasNoKeyframeBeforeIt() {
        listOf(null, 0.0).forEach {
            fallback.arm(it)
            fallback.onSeekStarted()
        }

        assertEquals(emptyList<Long>(), delays)
    }

    @Test
    fun aNewLoadReplacesTheStartOfTheOneBefore() {
        fallback.arm(612.4)
        fallback.onSeekStarted()
        val old = scheduled.single()
        fallback.arm(30.0)
        old.run()
        fallback.onSeekStarted()
        delayPasses()

        assertEquals(listOf(30.0), seeks)
    }
}
