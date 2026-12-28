package expo.modules.mpvplayer

import android.os.Looper
import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import expo.modules.mpvplayer.nativeplayer.engine.PlayerEngine
import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** What the renderer shows and does between the start of a resumed film and its first image. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class MpvStartWaitTest {
    private class LoadingLog : PlayerEngine.Delegate {
        val states = mutableListOf<Boolean>()
        override fun onLoadingChanged(isLoading: Boolean) { states += isLoading }
        override fun onPositionChanged(position: Double, duration: Double, cacheSeconds: Double) {}
        override fun onPauseChanged(isPaused: Boolean) {}
        override fun onReadyToSeek() {}
        override fun onTracksReady() {}
        override fun onError(message: String) {}
        override fun onVideoDimensionsChanged(width: Int, height: Int) {}
    }

    private val log = LoadingLog()

    /** The mpv renderer with no mpv behind it, its events handed in as mpv's event thread hands them. */
    private val renderer = MPVLayerRenderer(RuntimeEnvironment.getApplication()).also {
        it.delegate = log
        // What start() sets once mpv exists: a restart reports nothing without it.
        MPVLayerRenderer::class.java.getDeclaredField("isRunning")
            .apply { isAccessible = true }
            .setBoolean(it, true)
    }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private val generations = MPVLayerRenderer::class.java.getDeclaredField("loadGenerations")
        .apply { isAccessible = true }
        .get(renderer) as MpvLoadGenerations

    private fun load(startPosition: Double, generation: Long = 1) {
        renderer.load(VideoLoadConfig(url = "https://server/film", startPosition = startPosition))
        // Without mpv, load() queues no playlist entry.
        generations.queue(generation, entryId = generation)
        idle()
        if (generation == 1L) generations.onStartFile(generation)
    }

    // The start seek raised the spinner and "not paused for cache" took it down 10 ms later, with
    // seconds of decoding still ahead: a black screen with nothing on it.
    @Test
    fun theSpinnerStaysUntilTheFirstImage() {
        load(startPosition = 612.4)
        renderer.event(MPVLib.MPV_EVENT_FILE_LOADED)
        renderer.event(MPVLib.MPV_EVENT_SEEK)
        renderer.eventProperty("paused-for-cache", false)
        idle()
        assertTrue(log.states.last())

        renderer.event(MPVLib.MPV_EVENT_PLAYBACK_RESTART)
        idle()
        assertFalse(log.states.last())
    }

    // An open file has no image yet. Told the loading was over, Auto quality took the film as started
    // and the rest of the wait as a stall, and swapped it for a transcode 7 seconds in.
    @Test
    fun theLoadingEndsOnceWithTheFirstImage() {
        load(startPosition = 612.4)
        renderer.event(MPVLib.MPV_EVENT_FILE_LOADED)
        renderer.event(MPVLib.MPV_EVENT_SEEK)
        renderer.eventProperty("paused-for-cache", false)
        renderer.event(MPVLib.MPV_EVENT_PLAYBACK_RESTART)
        idle()

        assertEquals(listOf(true, false), log.states)
    }

    @Test
    fun aStallInTheFilmStillShowsAndClears() {
        load(startPosition = 612.4)
        renderer.event(MPVLib.MPV_EVENT_SEEK)
        renderer.event(MPVLib.MPV_EVENT_PLAYBACK_RESTART)
        idle()
        log.states.clear()

        renderer.eventProperty("paused-for-cache", true)
        renderer.eventProperty("paused-for-cache", false)
        idle()

        assertEquals(listOf(true, false), log.states)
    }

    @Test
    fun theFirstImageEndsTheFallback() {
        load(startPosition = 612.4)
        renderer.event(MPVLib.MPV_EVENT_SEEK)
        assertTrue(renderer.startFallback.isArmed)

        renderer.event(MPVLib.MPV_EVENT_PLAYBACK_RESTART)
        assertFalse(renderer.startFallback.isArmed)
    }

    @Test
    fun aSeekEndsTheFallback() {
        val seeks = listOf<(MPVLayerRenderer) -> Unit>(
            { it.seekTo(700.0) },
            { it.seekToExact(700.0) },
            { it.seekToTracked(700.0, exact = false, requestId = 1) },
            { it.seekBy(10.0) },
        )
        seeks.forEach { seek ->
            renderer.startFallback.arm(612.4)
            seek(renderer)
            assertFalse(renderer.startFallback.isArmed)
        }
    }

    // A seek just before a swap can end after the new load began: its image is the old film's.
    @Test
    fun theReplacedFilmsImageLeavesTheNewStartItsFallback() {
        load(startPosition = 612.4)
        load(startPosition = 30.0, generation = 2)

        renderer.event(MPVLib.MPV_EVENT_PLAYBACK_RESTART)

        assertTrue(renderer.startFallback.isArmed)
    }

    /**
     * Swaps the film while mpv's thread is inside [event] of the old one: past its check that the old
     * film is current, and held at the fallback. The load lands there if nothing holds it back.
     */
    private fun swapDuring(event: Int) {
        load(startPosition = 612.4)
        val next = VideoLoadConfig(url = "https://server/next", startPosition = 30.0)
        var landedInside = false
        val mpvThread = thread(start = false) { renderer.event(event) }
        val begin = thread(start = false) { generations.begin() }
        synchronized(renderer.startFallback) {
            mpvThread.start()
            awaitBlockedOrDone(mpvThread)
            begin.start()
            awaitBlockedOrDone(begin)
            landedInside = begin.state == Thread.State.TERMINATED
            if (landedInside) renderer.load(next)
        }
        mpvThread.join()
        begin.join()
        if (!landedInside) renderer.load(next)
    }

    private fun awaitBlockedOrDone(thread: Thread) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (thread.state != Thread.State.BLOCKED && thread.state != Thread.State.TERMINATED) {
            check(System.nanoTime() < deadline) { "${thread.name} is ${thread.state}" }
            Thread.sleep(1)
        }
    }

    @Test
    fun aLoadDuringTheReplacedFilmsImageKeepsItsFallback() {
        swapDuring(MPVLib.MPV_EVENT_PLAYBACK_RESTART)

        assertTrue(renderer.startFallback.isArmed)
    }

    // Counted from the old film's seek, the delay ran out while the new file was still opening.
    @Test
    fun aLoadDuringTheReplacedFilmsSeekDoesNotStartTheDelay() {
        swapDuring(MPVLib.MPV_EVENT_SEEK)
        shadowOf(Looper.getMainLooper())
            .idleFor(PlayerConstants.EXACT_START_FALLBACK_MS, TimeUnit.MILLISECONDS)

        assertTrue(renderer.startFallback.isArmed)
    }

    @Test
    fun closingThePlayerEndsTheFallback() {
        load(startPosition = 612.4)
        assertTrue(renderer.startFallback.isArmed)
        renderer.stop()
        assertFalse(renderer.startFallback.isArmed)
    }
}
