package expo.modules.mpvplayer

import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VideoTrackSuspensionTest {
    /** mpv's properties as a map, with every write kept in order. */
    private class FakeMpv(vararg initial: Pair<String, String>) : TrackProperties {
        val values = mutableMapOf(*initial)
        val writes = mutableListOf<Pair<String, String>>()
        // A write to hold on the worker until the test lets it through.
        @Volatile var holdOn: Pair<String, String>? = null
        val held = CountDownLatch(1)
        val release = CountDownLatch(1)
        // The held write is in.
        val landed = CountDownLatch(1)
        // Runs after each write is in.
        @Volatile var afterWrite: (String, String) -> Unit = { _, _ -> }

        override fun get(name: String): String? = synchronized(this) { values[name] }

        override fun set(name: String, value: String) {
            val holding = holdOn == (name to value)
            if (holding) {
                held.countDown()
                release.await(5, TimeUnit.SECONDS)
            }
            synchronized(this) {
                values[name] = value
                writes += name to value
            }
            if (holding) landed.countDown()
            afterWrite(name, value)
        }
    }

    private val worker: ExecutorService = Executors.newSingleThreadExecutor()

    @After fun stopWorker() {
        worker.shutdownNow()
    }

    /** Waits for everything queued on the worker so far. */
    private fun drain() {
        worker.submit {}.get(5, TimeUnit.SECONDS)
    }

    /**
     * The next file's load, on a thread of its own, while a switch is held on
     * the worker in the middle of its write of vid. The switch is let through
     * right after the load writes its reset, as a busy core can order it, or
     * once the load waits for it. Returns vid as the load's loadfile finds it.
     */
    private fun loadWhileASwitchIsHeld(tracks: VideoTrackSuspension, mpv: FakeMpv): String? {
        assertTrue(mpv.held.await(5, TimeUnit.SECONDS))
        mpv.afterWrite = { name, value ->
            if (name == "vid" && value == "auto") {
                mpv.release.countDown()
                mpv.landed.await(5, TimeUnit.SECONDS)
            }
        }
        var vidAtLoadfile: String? = null
        val load = Thread {
            tracks.endForNextFile(mpv)
            vidAtLoadfile = mpv.get("vid")
        }
        load.start()
        // Until the load either wrote its reset or waits for the switch.
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (load.state == Thread.State.NEW || load.state == Thread.State.RUNNABLE) {
            if (System.nanoTime() > deadline) break
            Thread.sleep(1)
        }
        mpv.release.countDown()
        load.join(5_000)
        assertFalse(load.isAlive)
        return vidAtLoadfile
    }

    private fun suspendedPlayer(): Pair<VideoTrackSuspension, FakeMpv> {
        val mpv = FakeMpv("aid" to "1", "vid" to "1")
        val tracks = VideoTrackSuspension(worker)
        tracks.suspend(mpv)
        drain()
        return tracks to mpv
    }

    // Review of #2441: a restore that passed its check, then a file change
    // before it wrote, put the old file's track ID on the new file and
    // cleared the suspension, so the reset that followed did nothing. Its
    // write could also land between the reset and the loadfile, which then
    // picked the old file's track ID.
    @Test fun restoreUnderWayWhenTheFileChangesLeavesTheNextFileOnAuto() {
        val (tracks, mpv) = suspendedPlayer()
        mpv.holdOn = "vid" to "1"

        tracks.restore(mpv)
        val vidAtLoadfile = loadWhileASwitchIsHeld(tracks, mpv)
        drain()

        assertEquals("auto", vidAtLoadfile)
        assertEquals("auto", mpv.values["vid"])
        assertEquals("vid" to "auto", mpv.writes.last())
        assertFalse(tracks.isSuspended)
    }

    // Review of #2441: the reset was only queued on the worker, while mpv
    // picks the next file's tracks as soon as the caller's loadfile returns.
    // A vid=no still set then started the file without video, and rejected
    // one with no audio track (mpv did with the reset 5 ms late). The worker
    // is held here, as a busy or not yet scheduled thread would be.
    @Test fun theResetIsInPlaceWhenTheNextFileLoads() {
        val (tracks, mpv) = suspendedPlayer()
        val gate = CountDownLatch(1)
        worker.execute { gate.await(5, TimeUnit.SECONDS) }

        tracks.endForNextFile(mpv)
        val vidAtLoadfile = mpv.get("vid")
        gate.countDown()
        drain()

        assertEquals("auto", vidAtLoadfile)
        assertEquals(listOf("vid" to "no", "vid" to "auto"), mpv.writes)
        assertFalse(tracks.isSuspended)
    }

    // Review of #2441: a suspension already writing vid=no when the file
    // changed could land after the caller's reset and before its loadfile,
    // which then started the next file without video (and rejected one with
    // no audio track). The worker wrote the reset again, but only after that.
    @Test fun aSuspensionUnderWayWhenTheFileChangesLandsBeforeTheReset() {
        val mpv = FakeMpv("aid" to "1", "vid" to "1")
        val tracks = VideoTrackSuspension(worker)
        mpv.holdOn = "vid" to "no"

        tracks.suspend(mpv)
        val vidAtLoadfile = loadWhileASwitchIsHeld(tracks, mpv)
        drain()

        assertEquals("auto", vidAtLoadfile)
        assertEquals("auto", mpv.values["vid"])
        assertEquals("vid" to "auto", mpv.writes.last())
        assertFalse(tracks.isSuspended)
    }

    @Test fun restoreQueuedBeforeAFileChangeIsDropped() {
        val (tracks, mpv) = suspendedPlayer()
        val gate = CountDownLatch(1)
        worker.execute { gate.await(5, TimeUnit.SECONDS) }

        tracks.restore(mpv)
        tracks.endForNextFile(mpv)
        gate.countDown()
        drain()

        assertEquals(listOf("vid" to "no", "vid" to "auto"), mpv.writes)
    }

    @Test fun fileReplacingASuspendedOneStartsWithVideo() {
        val (tracks, mpv) = suspendedPlayer()
        assertTrue(tracks.isSuspended)

        tracks.endForNextFile(mpv)
        drain()

        assertEquals("auto", mpv.values["vid"])
        assertFalse(tracks.isSuspended)
    }

    @Test fun suspendAndRestoreSwitchTheTrackOffAndBack() {
        val (tracks, mpv) = suspendedPlayer()
        assertEquals("no", mpv.values["vid"])

        tracks.restore(mpv)
        drain()

        assertEquals("1", mpv.values["vid"])
        assertFalse(tracks.isSuspended)
    }

    @Test fun nothingIsResetWhenNoSwitchWasMade() {
        val mpv = FakeMpv("aid" to "1", "vid" to "1")
        val tracks = VideoTrackSuspension(worker)

        tracks.endForNextFile(mpv)
        drain()

        assertTrue(mpv.writes.isEmpty())
    }

    @Test fun withoutAnAudioTrackTheVideoStaysOn() {
        val mpv = FakeMpv("aid" to "no", "vid" to "1")
        val tracks = VideoTrackSuspension(worker)

        tracks.suspend(mpv)
        drain()

        assertTrue(mpv.writes.isEmpty())
        assertFalse(tracks.isSuspended)
    }

    @Test fun stoppingClearsTheSuspensionWithoutAPlayer() {
        val (tracks, mpv) = suspendedPlayer()

        tracks.endForNextFile(null)
        drain()

        assertFalse(tracks.isSuspended)
        assertEquals(listOf("vid" to "no"), mpv.writes)
    }

    // Review of #2441: the resume recovery checked the suspension, then read
    // vid. A switch to audio only landing between the two (the suspension
    // marked, then vid=no written) read as a broken output on a track that
    // was not suspended yet, and healthy playing media was reloaded.
    @Test fun aSwitchToAudioOnlyDuringTheHealthCheckIsNotABrokenOutput() {
        val mpv = FakeMpv("aid" to "1", "vid" to "1")
        val tracks = VideoTrackSuspension(worker)

        val broken = tracks.isOutputBroken {
            tracks.suspend(mpv)
            drain()
            mpv.get("vid") == "no"
        }

        assertFalse(broken)
    }

    // Same review: what a look saw while a switch wrote vid (here the reset
    // before the next file) is the switch's doing, so the look is taken again.
    @Test fun aHealthCheckThatASwitchLandedInIsTakenAgain() {
        val (tracks, mpv) = suspendedPlayer()
        tracks.restore(mpv)
        drain()
        var looks = 0

        val broken = tracks.isOutputBroken {
            looks++
            if (looks == 1) {
                tracks.endForNextFile(mpv)
                drain()
            }
            looks == 1
        }

        assertFalse(broken)
        assertEquals(2, looks)
    }

    // The output mpv broke on its own (vid=no with no switch of ours) still
    // reads as broken, also when a suspension found the track already off.
    @Test fun aTrackMpvDroppedItselfIsStillABrokenOutput() {
        val mpv = FakeMpv("aid" to "1", "vid" to "no")
        val tracks = VideoTrackSuspension(worker)

        val broken = tracks.isOutputBroken {
            tracks.suspend(mpv)
            drain()
            mpv.get("vid") == "no"
        }

        assertTrue(broken)
        assertTrue(mpv.writes.isEmpty())
    }

    @Test fun aSuspendedTrackIsNotABrokenOutput() {
        val (tracks, _) = suspendedPlayer()
        var looked = false

        assertFalse(tracks.isOutputBroken { looked = true; true })
        assertFalse(looked)
    }
}
