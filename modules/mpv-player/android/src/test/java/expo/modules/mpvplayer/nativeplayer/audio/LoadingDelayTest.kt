package expo.modules.mpvplayer.nativeplayer.audio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// A load shows once it has lasted, never before, and goes at once when it ends. Twin of LoadingDelayTests.swift: the
// same cases, names and values.
class LoadingDelayTest {
    /** A clock the test moves by hand, with the delayed actions the model asked for. */
    private class FakeClock {
        private class Task(val due: Long, val action: () -> Unit)

        private var now = 0L
        private val tasks = mutableListOf<Task>()
        val pending get() = tasks.size

        fun schedule(delayMs: Long, action: () -> Unit): () -> Unit {
            val task = Task(now + delayMs, action).also { tasks += it }
            return { tasks -= task }
        }

        fun advance(ms: Long) {
            now += ms
            val due = tasks.filter { it.due <= now }
            tasks -= due.toSet()
            due.forEach { it.action() }
        }
    }

    private val clock = FakeClock()

    /** How often the delay ran out: the one change its owner has to draw by itself. */
    private var shown = 0
    private val delay = LoadingDelay(clock::schedule) { shown += 1 }

    @Test
    fun aShortLoadNeverShows() {
        delay.update(loading = true)
        clock.advance(370)
        assertFalse(delay.shows)
        delay.update(loading = false)
        clock.advance(10_000)
        assertFalse(delay.shows)
        assertEquals(0, shown)
    }

    @Test
    fun aLoadShowsFromHalfASecond() {
        delay.update(loading = true)
        clock.advance(499)
        assertFalse(delay.shows)
        clock.advance(1)
        assertTrue(delay.shows)
        assertEquals(1, shown)
    }

    @Test
    fun itsEndShowsAtOnce() {
        delay.update(loading = true)
        clock.advance(1_200)
        delay.update(loading = false)
        assertFalse(delay.shows)
    }

    @Test
    fun aLoadThatComesBackStartsFromZero() {
        delay.update(loading = true)
        clock.advance(400)
        delay.update(loading = false)
        delay.update(loading = true)
        clock.advance(499)
        assertFalse(delay.shows)
        clock.advance(1)
        assertTrue(delay.shows)
        assertEquals(1, shown)
    }

    // A config goes out each second while the sleep timer runs.
    @Test
    fun theSameLoadSaidAgainGoesOnCounting() {
        delay.update(loading = true)
        clock.advance(300)
        delay.update(loading = true)
        clock.advance(200)
        assertTrue(delay.shows)
        delay.update(loading = true)
        assertTrue(delay.shows)
        assertEquals(0, clock.pending)
    }

    @Test
    fun aClosedScreenWaitsForNothing() {
        delay.update(loading = true)
        delay.close()
        assertEquals(0, clock.pending)
    }
}
