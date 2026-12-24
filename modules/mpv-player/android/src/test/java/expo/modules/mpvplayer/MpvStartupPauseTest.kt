package expo.modules.mpvplayer

import org.junit.Assert.*
import org.junit.Test

class MpvStartupPauseTest {
    private val startup = MpvStartupPause()
    private val mpv = mutableListOf<Boolean>()
    private val mainLoop = mutableListOf<Runnable>()

    // What the renderer does with a call: held, or straight to mpv's pause property.
    private fun call(paused: Boolean) {
        if (!startup.hold(paused)) mpv += paused
    }

    // The callers load and autoplay in one main-thread turn; posted work runs after it.
    private fun loadWithAutoplay() {
        startup.loaded({ mainLoop += it }) { mpv += it }
        call(paused = false)
        mainLoop.toList().forEach(Runnable::run)
        mainLoop.clear()
    }

    @Test fun aPauseBeforeTheFirstLoadOutlastsItsAutoplay() {
        startup.started()
        call(paused = true)
        loadWithAutoplay()
        assertEquals(listOf(false, true), mpv)
    }

    @Test fun theLastCallBeforeTheFirstLoadWins() {
        startup.started()
        call(paused = true)
        call(paused = false)
        loadWithAutoplay()
        assertEquals(listOf(false, false), mpv)
    }

    // A film paused when its quality changed: its new stream loads with autoplay off.
    @Test fun aPlayBeforeTheFirstLoadOutlastsALoadThatOpensPaused() {
        startup.started()
        call(paused = false)
        startup.loaded({ mainLoop += it }) { mpv += it }
        call(paused = true)
        mainLoop.forEach(Runnable::run)
        assertEquals(listOf(true, false), mpv)
        assertEquals(false, startup.lastRequestPaused)
    }

    @Test fun callsAfterTheFirstLoadGoStraightToMpv() {
        startup.started()
        loadWithAutoplay()
        call(paused = true)
        loadWithAutoplay()
        assertEquals(listOf(false, true, false), mpv)
    }

    @Test fun aPlayerThatWasNeverStartedHoldsNothing() {
        call(paused = true)
        assertEquals(listOf(true), mpv)
    }

    @Test fun aStopDropsTheHeldCall() {
        startup.started()
        call(paused = true)
        startup.clear()
        call(paused = true)
        loadWithAutoplay()
        assertEquals(listOf(true, false), mpv)
    }

    @Test fun aStopBeforeThePostedCallRunsDropsIt() {
        startup.started()
        call(paused = true)
        startup.loaded({ mainLoop += it }) { mpv += it }
        startup.clear()
        mainLoop.forEach(Runnable::run)
        assertEquals(emptyList<Boolean>(), mpv)
    }

    @Test fun aCallFromAnotherThreadAfterTheLoadDropsThePostedOne() {
        startup.started()
        call(paused = true)
        startup.loaded({ mainLoop += it }) { mpv += it }
        call(paused = false) // the caller's autoplay, on the load's thread
        Thread { call(paused = false) }.apply { start() }.join() // the user presses play elsewhere
        mainLoop.forEach(Runnable::run)
        assertEquals(listOf(false, false), mpv)
    }

    @Test fun aNewStartForgetsTheLastOne() {
        startup.started()
        call(paused = true)
        startup.started()
        loadWithAutoplay()
        assertEquals(listOf(false), mpv)
    }

    // Read by the resume recovery: known on the calling thread at once, unlike mpv's pause events.
    @Test fun theReplayedPauseIsTheLastRequest() {
        startup.started()
        call(paused = true)
        loadWithAutoplay()
        assertEquals(true, startup.lastRequestPaused)
        call(paused = false)
        assertEquals(false, startup.lastRequestPaused)
    }

    @Test fun aDroppedHeldCallIsNotTheLastRequest() {
        startup.started()
        call(paused = true)
        startup.loaded({ mainLoop += it }) { mpv += it }
        call(paused = false)
        Thread { call(paused = false) }.apply { start() }.join()
        mainLoop.forEach(Runnable::run)
        assertEquals(false, startup.lastRequestPaused)
    }

    @Test fun aStopForgetsTheLastRequest() {
        call(paused = true)
        startup.clear()
        assertNull(startup.lastRequestPaused)
    }
}
