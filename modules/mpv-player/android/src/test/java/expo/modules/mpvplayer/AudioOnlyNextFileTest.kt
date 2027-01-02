package expo.modules.mpvplayer

import android.graphics.SurfaceTexture
import android.os.Looper
import android.view.Surface
import dev.jdtech.mpv.MPVLib as LibMPV
import expo.modules.kotlin.AppContext
import expo.modules.mpvplayer.nativeplayer.MpvOwnership
import expo.modules.mpvplayer.nativeplayer.engine.PlayerEngine
import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig
import java.time.Duration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadow.api.Shadow

/**
 * Review of #2441: the next episode, loaded with the screen still off, had its
 * video back on (the file change resets the track selection) and nothing
 * switched it off again until the screen came back.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], shadows = [HungLibMpv::class], instrumentedPackages = ["dev.jdtech.mpv"])
class AudioOnlyNextFileTest {
    private val mpvs = mutableListOf<HungLibMpv>()
    private val renderers = mutableListOf<MPVLayerRenderer>()

    private fun renderer(audioOnly: Boolean = true, answers: Boolean = true) =
        MPVLayerRenderer(RuntimeEnvironment.getApplication()).apply {
            renderers += this
            startMpv(answers)
            setAudioOnlyWhenHidden(audioOnly)
        }

    /** What start() leaves behind: an mpv with a queue and a video track of its own. */
    private fun MPVLayerRenderer.startMpv(answers: Boolean = true): HungLibMpv {
        val lib = Shadow.newInstanceOf(LibMPV::class.java)
        val mpv = Shadow.extract<HungLibMpv>(lib)
        mpvs += mpv
        mpv.properties.putAll(mapOf("aid" to "1", "vid" to "1"))
        if (answers) mpv.coreAnswers.countDown()
        val wrapper = MPVLib::class.java.getDeclaredConstructor(LibMPV::class.java)
            .apply { isAccessible = true }
            .newInstance(lib)
        val controls = MpvControlQueue()
        set("controls", controls)
        val videoTrackOn = MPVLayerRenderer::class.java
            .getDeclaredMethod("videoTrackOn", MpvControlQueue::class.java)
            .apply { isAccessible = true }
        set("videoTrack", videoTrackOn.invoke(this, controls)!!)
        set("mpv", wrapper)
        set("isRunning", true)
        return mpv
    }

    /** The renderer's own start(), with only libmpv stubbed: what it replaces is under test. */
    private fun MPVLayerRenderer.startAgain(): HungLibMpv {
        var started = false
        start(PlayerEngine.Owner.EMBEDDED_VIEW) { started = true }
        waitUntil("The renderer never started") {
            shadowOf(Looper.getMainLooper()).idle()
            started
        }
        return HungLibMpv.created!!.also {
            mpvs += it
            it.properties.putAll(mapOf("aid" to "1", "vid" to "1"))
        }
    }

    private fun waitUntil(failure: String, met: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (!met()) {
            assertTrue(failure, System.nanoTime() < deadline)
            Thread.sleep(5)
        }
    }

    private fun Any.set(field: String, value: Any) =
        javaClass.getDeclaredField(field)
            .apply { isAccessible = true }
            .set(this, value)

    @After fun tearDown() {
        mpvs.forEach { it.coreAnswers.countDown() }
        renderers.forEach { it.stop() }
        waitUntil("A stopped player kept the ownership") { MpvOwnership.owner == MpvOwnership.Owner.NONE }
    }

    private fun MPVLayerRenderer.fileLoaded() {
        event(MPVLib.MPV_EVENT_FILE_LOADED)
        shadowOf(Looper.getMainLooper()).idle()
    }

    /** Past the delay with no surface: the switch to audio only is asked for. */
    private fun audioOnlyDelayPasses() =
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(MPVLayerRenderer.AUDIO_ONLY_DELAY_MS))

    private fun HungLibMpv.waitFor(call: String) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (call !in received && System.nanoTime() < deadline) Thread.sleep(5)
        assertTrue("mpv never got $call: $received", call in received)
    }

    /** Loads [name] and lets mpv open it. */
    private fun MPVLayerRenderer.opens(mpv: HungLibMpv, name: String) {
        load(VideoLoadConfig(url = "file:///$name", audioOnlyWhenHidden = true))
        mpv.waitFor("loadfile file:///$name")
        mpv.waitFor("get playlist/0/id")
        event(MPVLib.MPV_EVENT_START_FILE)
        fileLoaded()
    }

    @Test fun aFileLoadedWhileHiddenSwitchesToAudioOnlyAgain() {
        val renderer = renderer()
        renderer.fileLoaded()
        assertTrue(renderer.isAudioOnlyScheduled())
    }

    @Test fun aFileLoadedOnScreenKeepsItsVideo() {
        val renderer = renderer()
        val texture = SurfaceTexture(0)
        renderer.attachSurface(Surface(texture))
        renderer.fileLoaded()
        assertFalse(renderer.isAudioOnlyScheduled())
        texture.release()
    }

    @Test fun withTheSettingOffAFileLoadedWhileHiddenKeepsItsVideo() {
        val renderer = renderer(audioOnly = false)
        renderer.fileLoaded()
        assertFalse(renderer.isAudioOnlyScheduled())
    }

    // Second review of #2441: the switch queued for the file being replaced
    // was left running when its replacement came with the setting off, and
    // took the replacement's video away a few seconds later.
    @Test fun aReplacementWithTheSettingOffDropsTheSwitchQueuedForTheOldFile() {
        val renderer = renderer()
        renderer.fileLoaded()
        assertTrue(renderer.isAudioOnlyScheduled())

        renderer.load(VideoLoadConfig(url = "file:///next.mkv", audioOnlyWhenHidden = false))
        mpvs.last().waitFor("get playlist/0/id")
        renderer.event(MPVLib.MPV_EVENT_START_FILE)
        renderer.fileLoaded()

        assertFalse(renderer.isAudioOnlyScheduled())
    }

    // Third review of #2441: audio only rides the offscreen sink, which needs
    // Android 10, and the settings row is hidden below it. The detach path
    // never switched there, but a file loaded while hidden still did, with the
    // default on and no row to turn it off. (hasCallbacks is hidden API on 28,
    // present in Robolectric's framework jar.)
    @Config(sdk = [28])
    @Test fun belowAndroid10AFileLoadedWhileHiddenKeepsItsVideo() {
        val renderer = renderer()
        renderer.fileLoaded()
        assertFalse(renderer.isAudioOnlyScheduled())
    }

    // The load goes through the control queue, and so do the switches: what one
    // left behind is reset after the old file's switches and before the new file.
    @Test fun theNextFileGetsItsVideoBackBeforeItIsOpened() {
        val renderer = renderer()
        val mpv = mpvs.last()
        renderer.opens(mpv, "one.mkv")
        audioOnlyDelayPasses()
        mpv.waitFor("vid=no")

        renderer.load(VideoLoadConfig(url = "file:///two.mkv", audioOnlyWhenHidden = true))
        mpv.waitFor("loadfile file:///two.mkv")

        val calls = mpv.received.toList()
        assertEquals(listOf("vid=no", "vid=auto"), calls.filter { it.startsWith("vid=") })
        assertTrue(calls.indexOf("vid=auto") < calls.indexOf("loadfile file:///two.mkv"))
    }

    // The old file finishes opening once its replacement was asked for: the
    // replacement schedules its own switch, the old one must not.
    @Test fun aReplacedFileDoesNotSwitchTheNextOneToAudioOnly() {
        val renderer = renderer()
        renderer.event(MPVLib.MPV_EVENT_FILE_LOADED)
        renderer.load(VideoLoadConfig(url = "file:///next.mkv", audioOnlyWhenHidden = true))
        shadowOf(Looper.getMainLooper()).idle()
        assertFalse(renderer.isAudioOnlyScheduled())
    }

    // A hung mpv never answers its switch. One worker for every player kept the
    // ones after it from ever switching.
    @Test fun aHungMpvDoesNotHoldUpTheNextPlayersSwitch() {
        val hung = renderer(answers = false)
        hung.fileLoadedInHungMpv()
        audioOnlyDelayPasses()
        assertTrue(mpvs.last().reached.await(5, TimeUnit.SECONDS))

        val next = renderer()
        next.fileLoaded()
        audioOnlyDelayPasses()

        mpvs.last().waitFor("vid=no")
    }

    /** FILE_LOADED reads mpv on its own thread, which hangs too: only its outcome is played. */
    private fun MPVLayerRenderer.fileLoadedInHungMpv() {
        set("tracksSelected", true)
        MPVLayerRenderer::class.java.getDeclaredMethod("scheduleAudioOnly")
            .apply { isAccessible = true }
            .invoke(this)
        assertTrue(isAudioOnlyScheduled())
    }

    // Back on screen while mpv is busy: the track is on its way back. Taking
    // the silence for a dead decoder reloaded media that played fine.
    @Test fun aTrackOnItsWayBackIsNotCalledBroken() {
        val renderer = renderer()
        val mpv = mpvs.last()
        renderer.fileLoaded()
        audioOnlyDelayPasses()
        mpv.waitFor("vid=no")
        val busy = CountDownLatch(1)
        mpv.whileWorkingOn = { if (it == "vid=1") busy.await(5, TimeUnit.SECONDS) }

        val texture = SurfaceTexture(0)
        renderer.attachSurface(Surface(texture))
        val broken = renderer.isVideoOutputBroken()
        busy.countDown()

        assertFalse(broken)
        mpv.waitFor("vid=1")
        texture.release()
    }

    // stop() drops what still waits in the queue. The next mpv's video was
    // never switched off, so nothing may be left to bring back there.
    @Test fun aStoppedPlayersSwitchIsNotTheNextMpvs() {
        val renderer = renderer()
        renderer.fileLoaded()
        audioOnlyDelayPasses()
        val stopped = mpvs.last()
        stopped.waitFor("vid=no")
        // Busy as it is stopped, so that what stop() queues waits and is dropped.
        val reached = CountDownLatch(1)
        val busy = CountDownLatch(1)
        stopped.whileWorkingOn = {
            if (it == "sub-pos=1") {
                reached.countDown()
                busy.await(5, TimeUnit.SECONDS)
            }
        }
        renderer.setSubtitlePosition(1)
        assertTrue(reached.await(5, TimeUnit.SECONDS))
        renderer.stop()
        busy.countDown()

        val next = renderer.startAgain()
        val texture = SurfaceTexture(0)
        renderer.attachSurface(Surface(texture))
        renderer.setSubtitlePosition(77)
        next.waitFor("sub-pos=77")
        assertFalse("vid=1" in next.received)

        // Its own switches go through its own queue: the stopped one's is closed.
        renderer.setAudioOnlyWhenHidden(true)
        renderer.detachSurface()
        audioOnlyDelayPasses()
        next.waitFor("vid=no")
        renderer.attachSurface(Surface(texture))
        next.waitFor("vid=1")
        texture.release()
    }

    // Fourth review of #2441: a load held up by a hung mpv goes on once that
    // one answers, by then with the next player running. It ended the next
    // player's suspension, and the surface brought no video back.
    @Test fun aLoadLeftInAHungMpvDoesNotEndTheNextPlayersSuspension() {
        val renderer = renderer()
        val hung = mpvs.last()
        val reached = CountDownLatch(1)
        val busy = CountDownLatch(1)
        hung.whileWorkingOn = {
            if (it.startsWith("stop")) {
                reached.countDown()
                busy.await(10, TimeUnit.SECONDS)
            }
        }
        renderer.load(VideoLoadConfig(url = "file:///old.mkv", audioOnlyWhenHidden = true))
        assertTrue(reached.await(5, TimeUnit.SECONDS))
        renderer.stop()

        val next = renderer.startAgain()
        renderer.opens(next, "new.mkv")
        audioOnlyDelayPasses()
        next.waitFor("vid=no")
        busy.countDown()
        hung.waitFor("destroy")

        val texture = SurfaceTexture(0)
        renderer.attachSurface(Surface(texture))
        next.waitFor("vid=1")
        texture.release()
    }

    // Fifth review of #2441: until the file is open, mpv answers aid and vid with
    // the option, "auto". The switch took that for a track and wrote vid=no, and
    // mpv refuses a file without an audio track then: nothing left to play.
    @Test fun aFileStillOpeningKeepsItsVideoUntilItsTracksAreSelected() {
        val renderer = renderer()
        val mpv = mpvs.last()
        mpv.properties.putAll(mapOf("aid" to "auto", "vid" to "auto"))
        renderer.load(VideoLoadConfig(url = "file:///slow.mkv", audioOnlyWhenHidden = true))
        mpv.waitFor("get playlist/0/id")
        renderer.event(MPVLib.MPV_EVENT_START_FILE)

        renderer.detachSurface()
        audioOnlyDelayPasses()
        // Behind the switch in the queue, so that one is through by then.
        renderer.setSubtitlePosition(77)
        mpv.waitFor("sub-pos=77")
        assertFalse("vid=no" in mpv.received)

        // Open at last: its own switch comes now.
        mpv.properties.putAll(mapOf("aid" to "1", "vid" to "1"))
        renderer.fileLoaded()
        audioOnlyDelayPasses()
        mpv.waitFor("vid=no")
    }

    // The JS player hands the same source over again when only the setting
    // changed. It took that for nothing new and kept the setting it loaded with.
    @Test fun theSettingChangedForTheFilePlayingAppliesWithoutLoadingItAgain() {
        val renderer = renderer(audioOnly = false)
        val mpv = mpvs.last()
        val film = VideoLoadConfig(url = "file:///film.mkv", audioOnlyWhenHidden = false)
        renderer.load(film)
        mpv.waitFor("get playlist/0/id")
        renderer.event(MPVLib.MPV_EVENT_START_FILE)
        renderer.fileLoaded()
        val view = MpvPlayerView(RuntimeEnvironment.getApplication(), appContext())
        view.set("renderer", renderer)
        view.set("loadedConfig", film)

        view.loadVideo(film.copy(audioOnlyWhenHidden = true))
        renderer.detachSurface()
        audioOnlyDelayPasses()
        mpv.waitFor("vid=no")

        view.loadVideo(film)
        mpv.waitFor("vid=1")
        assertEquals(1, mpv.received.count { it.startsWith("loadfile") })
    }

    /** The view only keeps it, for its events and for the activity of picture in picture. */
    private fun appContext(): AppContext {
        val unsafe = Class.forName("sun.misc.Unsafe")
        val instance = unsafe.getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
        return unsafe.getMethod("allocateInstance", Class::class.java)
            .invoke(instance, AppContext::class.java) as AppContext
    }
}
