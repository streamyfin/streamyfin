package expo.modules.mpvplayer

import android.content.Context
import android.graphics.SurfaceTexture
import android.os.Looper
import android.view.Surface
import dev.jdtech.mpv.MPVLib as LibMPV
import expo.modules.mpvplayer.nativeplayer.MpvOwnership
import expo.modules.mpvplayer.nativeplayer.engine.PlayerEngine
import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig
import java.time.Duration
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadow.api.Shadow
import org.robolectric.util.ReflectionHelpers

/** libmpv whose core answers no call until [coreAnswers] opens, as when a decoder hangs. */
@Implements(LibMPV::class)
class HungLibMpv {
    val coreAnswers = CountDownLatch(1)
    val reached = CountDownLatch(1)
    val received = CopyOnWriteArrayList<String>()

    /** What reads return; anything else is unavailable. */
    val properties = ConcurrentHashMap<String, Any>()

    private var entries = 0

    /** Runs as mpv works on a call, before it is through with it. */
    @Volatile var whileWorkingOn: (String) -> Unit = {}

    @Implementation
    fun setPropertyBoolean(name: String, value: Boolean) = answer("$name=$value")

    @Implementation
    fun setPropertyDouble(name: String, value: Double) = answer("$name=$value")

    @Implementation
    fun setPropertyInt(name: String, value: Int) = answer("$name=$value")

    @Implementation
    fun setPropertyString(name: String, value: String) = answer("$name=$value")

    @Implementation
    fun setOptionString(name: String, value: String): Int = 0.also { answer("$name=$value") }

    @Implementation
    fun getPropertyInt(name: String): Int? = read(name) as? Int

    @Implementation
    fun getPropertyDouble(name: String): Double? = read(name) as? Double

    @Implementation
    fun getPropertyBoolean(name: String): Boolean? = read(name) as? Boolean

    @Implementation
    fun getPropertyString(name: String): String? = read(name) as? String

    @Implementation
    fun attachSurface(surface: Surface) = answer("attachSurface")

    @Implementation
    fun detachSurface() = answer("detachSurface")

    @Implementation
    fun destroy() = answer("destroy")

    /** For an mpv that start() makes. It answers from the outset: start() waits for it. */
    @Implementation
    fun nativeCreate(lib: LibMPV, context: Context): Long {
        coreAnswers.countDown()
        created = this
        return 1
    }

    @Implementation
    fun command(cmd: Array<String>) {
        if (cmd[0] == "loadfile") {
            // mpv replaces the playlist with one new entry.
            entries++
            properties["playlist/0/id"] = entries
            properties["playlist"] = """[{"filename":"file","playing":true,"id":$entries}]"""
        }
        answer(cmd.take(2).joinToString(" "))
    }

    private fun read(name: String): Any? {
        answer("get $name")
        return properties[name]
    }

    private fun answer(call: String) {
        reached.countDown()
        // Native code: an interrupt does not end the wait.
        while (coreAnswers.count > 0) runCatching { coreAnswers.await() }
        whileWorkingOn(call)
        received += call
    }

    companion object {
        /** The mpv the last start() made. */
        @Volatile var created: HungLibMpv? = null

        // Stands in for the class initializer, which also loads the native library.
        @Implementation
        @JvmStatic
        fun __staticInitializer__() = ReflectionHelpers.setStaticField(
            LibMPV::class.java,
            "Companion",
            Shadow.newInstanceOf(LibMPV.Companion::class.java),
        )
    }
}

/**
 * The remote's keys reach the renderer on the UI thread. On an Android TV whose hardware decoder
 * hung, the first pause waited for mpv there until the system killed the app (#2412).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], shadows = [HungLibMpv::class], instrumentedPackages = ["dev.jdtech.mpv"])
class MpvHungCoreControlsTest {
    private class Reports : PlayerEngine.Delegate {
        val completedSeeks = mutableListOf<Long>()
        val chapters = mutableListOf<Int>()
        var readyToSeek = 0
        var tracksReady = 0
        var ended = 0
        val pauses = mutableListOf<Boolean>()
        var loading: Boolean? = null
        var position: Double? = null
        override fun onLoadingChanged(isLoading: Boolean) {
            loading = isLoading
        }
        override fun onPositionChanged(position: Double, duration: Double, cacheSeconds: Double) {
            this.position = position
        }
        override fun onChaptersChanged(chapters: List<Map<String, Any>>) {
            this.chapters += chapters.size
        }
        override fun onSeekCompleted(requestId: Long, position: Double, duration: Double, cacheSeconds: Double) {
            completedSeeks += requestId
        }
        override fun onPauseChanged(isPaused: Boolean) {
            pauses += isPaused
        }
        override fun onPlaybackEnded() {
            ended++
        }
        override fun onReadyToSeek() {
            readyToSeek++
        }
        override fun onTracksReady() {
            tracksReady++
        }
        override fun onError(message: String) {}
        override fun onVideoDimensionsChanged(width: Int, height: Int) {}
    }

    private val reports = Reports()
    private val renderer = MPVLayerRenderer(RuntimeEnvironment.getApplication()).also { it.delegate = reports }

    private lateinit var mpv: HungLibMpv

    @Before fun setUp() = startMpv()

    /** What start() leaves behind: an mpv of its own, with a queue of its own. */
    private fun startMpv(controls: MpvControlQueue? = MpvControlQueue()) {
        val lib = Shadow.newInstanceOf(LibMPV::class.java)
        mpv = Shadow.extract(lib)
        val wrapper = MPVLib::class.java.getDeclaredConstructor(LibMPV::class.java)
            .apply { isAccessible = true }
            .newInstance(lib)
        controls?.let { set("controls", it) }
        set("mpv", wrapper)
        set("isRunning", true)
    }

    private val held = mutableListOf<CountDownLatch>()

    /** Holds a thread until it is opened, or until the test ends, also when it fails halfway. */
    private fun heldLatch() = CountDownLatch(1).also { held += it }

    @After fun tearDown() {
        held.forEach { it.countDown() }
        mpv.coreAnswers.countDown()
        renderer.stop()
    }

    private fun set(field: String, value: Any) =
        MPVLayerRenderer::class.java.getDeclaredField(field)
            .apply { isAccessible = true }
            .set(renderer, value)

    private fun film(name: String, subtitles: List<String>? = null) =
        VideoLoadConfig(url = "https://server/$name", externalSubtitles = subtitles)

    /** Makes [call] on the UI thread, which the test runs on. mpv answers only once it took too long. */
    private fun assertReturnsWhileMpvHangs(withinSeconds: Long = 1, call: () -> Unit) {
        val returned = CountDownLatch(1)
        val late = AtomicBoolean()
        val watchdog = thread {
            if (!returned.await(withinSeconds, TimeUnit.SECONDS)) {
                late.set(true)
                mpv.coreAnswers.countDown()
            }
        }
        call()
        returned.countDown()
        watchdog.join()
        assertFalse("The call waited for mpv", late.get())
        assertTrue("Nothing was sent to mpv", mpv.reached.await(5, TimeUnit.SECONDS))
        assertEquals(emptyList<String>(), mpv.received)
    }

    /** Opens the core and waits until mpv got everything queued so far. */
    private fun mpvAnswers(): List<String> {
        mpv.coreAnswers.countDown()
        mpvGotEverything()
        return mpv.received.toList()
    }

    /** Waits until mpv got everything queued so far, then forgets the marker it waited for. */
    private fun mpvGotEverything() {
        renderer.setSubtitlePosition(LAST)
        waitFor("sub-pos=$LAST")
        mpv.received.remove("sub-pos=$LAST")
    }

    private fun waitFor(call: String) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (call !in mpv.received && System.nanoTime() < deadline) Thread.sleep(5)
        assertTrue("mpv never got $call: ${mpv.received}", call in mpv.received)
    }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    @Test fun pauseAndPlayReturn() = assertReturnsWhileMpvHangs {
        renderer.pause()
        renderer.play()
    }

    @Test fun seeksReturn() = assertReturnsWhileMpvHangs {
        renderer.seekBy(10.0)
        renderer.seekTo(60.0)
        renderer.seekToExact(61.0)
        renderer.seekToTracked(62.0, exact = true, requestId = 1)
    }

    @Test fun speedAndMuteReturn() = assertReturnsWhileMpvHangs {
        renderer.setSpeed(1.5)
        renderer.setMute(true)
        assertEquals(1.5, renderer.getSpeed(), 0.0)
    }

    // "Next episode" is what a viewer tries when the picture stands still.
    @Test fun theNextEpisodeReturnsAlsoAfterASeekThatHangs() = assertReturnsWhileMpvHangs {
        renderer.seekBy(10.0)
        renderer.load(film("next"))
        renderer.play()
    }

    @Test fun whatTheMenusSetReturns() = assertReturnsWhileMpvHangs {
        renderer.setSubtitleTrack(2)
        renderer.disableSubtitles()
        renderer.addSubtitleFile("https://server/subs.srt", select = true)
        renderer.setAudioTrack(2)
        renderer.setSubtitlePosition(90)
        renderer.setSubtitleScale(1.2)
        renderer.setSubtitleDelay(0.5)
        renderer.setSubtitleMarginY(10)
        renderer.setSubtitleAlignX("center")
        renderer.setSubtitleAlignY("bottom")
        renderer.setSubtitleStyle(mapOf("fontSize" to 40, "color" to "#FFFFFF", "background" to ""))
        renderer.setSubtitleFontSize(40)
        renderer.setSubtitleBorderStyle("outline-and-shadow")
        renderer.setSubtitleBackgroundColor("#000000")
        renderer.setSubtitleAssOverride("no")
        renderer.setAudioDelay(0.5)
        renderer.setVolumeBoost(150)
        renderer.setDialogueBoost(true)
        renderer.setMonoDownmix(true)
        renderer.setZoomedToFill(true)
        renderer.updateSurfaceSize(1920, 1080)
    }

    // All of them together stay under the 5 s of an ANR.
    @Test fun whatTheUiReadsReturns() = assertReturnsWhileMpvHangs(withinSeconds = 3) {
        assertEquals(emptyMap<String, Any>(), renderer.getTechnicalInfo())
        assertEquals(emptyList<Any>(), renderer.getSubtitleTracks())
        assertEquals(emptyList<Any>(), renderer.getAudioTracks())
        assertEquals(emptyList<Any>(), renderer.getChapters())
        assertEquals(0, renderer.getCurrentAudioTrack())
        assertEquals(0, renderer.getCurrentSubtitleTrack())
        assertTrue(renderer.isVideoOutputBroken())
    }

    // Leaving the frozen film takes its surface away, on the UI thread too.
    @Test fun givingUpTheSurfaceReturns() = assertReturnsWhileMpvHangs(withinSeconds = 4) {
        renderer.pause()
        renderer.detachSurface()
    }

    @Test fun comingBackFromTheScreensaverReturns() = assertReturnsWhileMpvHangs(withinSeconds = 4) {
        renderer.load(film("one"))
        renderer.recoverVideoOutput(Surface(SurfaceTexture(0)))
    }

    @Test fun theNextPlayerStartsThoughTheHungOneNeverStops() {
        val hung = Any()
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, hung) {}
        set("activeOwnershipToken", hung)
        renderer.pause()
        renderer.stop()
        var started = false
        val next = Any()
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, next) { started = true }
        try {
            shadowOf(Looper.getMainLooper()).idleFor(4, TimeUnit.SECONDS)
            assertFalse(started)
            shadowOf(Looper.getMainLooper()).idleFor(2, TimeUnit.SECONDS)
            assertTrue(started)
        } finally {
            MpvOwnership.release(next)
        }
    }

    /** A film on screen, owned as a presented player owns it. */
    private fun ownedPlayer(): Any = Any().also {
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, it) {}
        set("activeOwnershipToken", it)
    }

    // mpv would keep a surface that no longer exists if the attach landed after the teardown.
    @Test fun aLateSurfaceIsAttachedBeforeTheTeardownAndNothingElseIsSent() {
        ownedPlayer()
        renderer.attachSurface(Surface(SurfaceTexture(0)))
        renderer.pause()
        renderer.stop()
        renderer.play()
        mpv.coreAnswers.countDown()
        waitFor("destroy")
        val calls = mpv.received
        assertTrue(calls.indexOf("attachSurface") in 0 until calls.indexOf("detachSurface"))
        assertEquals(1, calls.count { it == "attachSurface" })
        assertFalse(calls.any { it.startsWith("pause") })
        assertEquals("destroy", calls.last())
    }

    @Test fun stoppingAgainStillEndsTheHungMpv() {
        renderer.pause()
        renderer.stop()
        renderer.stop()
        mpv.coreAnswers.countDown()
        waitFor("destroy")
    }

    @Test fun anOrdinaryTeardownHandsTheOwnershipOnAtOnceAndLeavesNoTimer() {
        mpv.coreAnswers.countDown()
        idle()
        ownedPlayer()
        val started = CountDownLatch(1)
        val next = Any()
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, next) { started.countDown() }
        try {
            renderer.stop()
            waitFor("destroy")
            shadowOf(Looper.getMainLooper()).idle()
            assertTrue(started.await(1, TimeUnit.SECONDS))
            assertEquals(Duration.ZERO, shadowOf(Looper.getMainLooper()).nextScheduledTaskTime)
        } finally {
            MpvOwnership.release(next)
        }
    }

    // Handed on after the time ran out, then the old mpv answers after all.
    @Test fun aTeardownThatEndsLateDoesNotTakeTheNextPlayersTurn() {
        ownedPlayer()
        renderer.pause()
        renderer.stop()
        val second = Any()
        val third = Any()
        var thirdStarted = false
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, second) {}
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, third) { thirdStarted = true }
        try {
            shadowOf(Looper.getMainLooper()).idleFor(6, TimeUnit.SECONDS)
            mpv.coreAnswers.countDown()
            waitFor("destroy")
            assertFalse(thirdStarted)
        } finally {
            MpvOwnership.release(second)
            MpvOwnership.release(third)
        }
    }

    @Test fun theNextMpvStartsAtNormalSpeed() {
        renderer.setSpeed(1.5)
        renderer.stop()
        assertEquals(1.0, renderer.getSpeed(), 0.0)
    }

    @Test fun aSubtitleSizeStuckInAHungMpvDoesNotHoldBackTheNextOnes() {
        held += mpv.coreAnswers
        renderer.setSubtitleScale(2.0)
        assertTrue(mpv.reached.await(5, TimeUnit.SECONDS))
        renderer.stop()
        startMpv()
        mpv.coreAnswers.countDown()
        renderer.setSubtitleScale(1.5)
        waitFor("sub-scale=1.5")
    }

    // A pause just before the swap must not end up on the next episode.
    @Test fun mpvGetsAnEpisodeSwapInTheOrderItWasAskedFor() {
        renderer.pause()
        renderer.seekTo(60.0)
        renderer.load(film("next"))
        renderer.play()
        renderer.setSpeed(1.5)
        val calls = mpvAnswers().filter { it.startsWith("pause") || it.startsWith("seek") || it.startsWith("stop") || it.startsWith("loadfile") || it.startsWith("speed") }
        assertEquals(listOf("pause=true", "stop", "loadfile https://server/next", "pause=false", "speed=1.5"), calls)
    }

    @Test fun onlyTheLastOfTheEpisodesPickedInTheMeantimeIsOpened() {
        renderer.pause()
        assertTrue(mpv.reached.await(5, TimeUnit.SECONDS))
        renderer.load(film("two"))
        renderer.load(film("three"))
        assertEquals(listOf("loadfile https://server/three"), mpvAnswers().filter { it.startsWith("loadfile") })
    }

    @Test fun aPauseAskedForBeforeTheFirstLoadOutlastsItsAutoplay() {
        val startup = MPVLayerRenderer::class.java.getDeclaredField("startupPause")
            .apply { isAccessible = true }.get(renderer) as MpvStartupPause
        startup.started()
        renderer.pause()
        renderer.load(film("one"))
        renderer.play()
        idle()
        assertEquals("pause=true", mpvAnswers().last { it.startsWith("pause") })
    }

    /** The film named [name] is loaded and shows its first picture. */
    private fun playing(name: String, subtitles: List<String>? = null, audioId: Int? = null, subtitleId: Int? = null) {
        mpv.coreAnswers.countDown()
        renderer.load(film(name, subtitles).copy(initialAudioId = audioId, initialSubtitleId = subtitleId))
        mpvGotEverything()
        opensAndPlays()
        assertEquals(false, reports.loading)
    }

    /** mpv's events for a file it opens: the start is a seek of its own. */
    private fun opensAndPlays() {
        renderer.event(MPVLib.MPV_EVENT_START_FILE)
        renderer.event(MPVLib.MPV_EVENT_FILE_LOADED)
        renderer.event(MPVLib.MPV_EVENT_SEEK)
        renderer.event(MPVLib.MPV_EVENT_PLAYBACK_RESTART)
        idle()
    }

    /** Keeps the control queue busy until the returned latch opens; mpv's other threads go on. */
    private fun busyWith(call: String): CountDownLatch {
        val done = heldLatch()
        val busy = CountDownLatch(1)
        mpv.whileWorkingOn = {
            if (it == call) {
                busy.countDown()
                done.await()
            }
        }
        renderer.setSubtitlePosition(call.substringAfter("=").toInt())
        assertTrue(busy.await(5, TimeUnit.SECONDS))
        return done
    }

    // Two presses of the skip key: the first seek's end must not be reported as the second's.
    @Test fun aSeekStillWaitingIsNotReportedByTheOneBeforeIt() {
        playing("one")
        mpv.properties["time-pos"] = 10.0
        renderer.seekToTracked(10.0, exact = false, requestId = 1)
        mpvGotEverything()
        val busy = busyWith("sub-pos=1")
        renderer.seekToTracked(20.0, exact = false, requestId = 2)
        renderer.event(MPVLib.MPV_EVENT_SEEK)
        renderer.event(MPVLib.MPV_EVENT_PLAYBACK_RESTART)
        idle()
        assertEquals(emptyList<Long>(), reports.completedSeeks)

        busy.countDown()
        mpvGotEverything()
        mpv.properties["time-pos"] = 20.0
        renderer.event(MPVLib.MPV_EVENT_SEEK)
        renderer.event(MPVLib.MPV_EVENT_PLAYBACK_RESTART)
        idle()
        assertEquals(listOf(2L), reports.completedSeeks)
    }

    @Test fun aLoadAfterASeekStillEndsItsLoading() {
        playing("one")
        renderer.seekToTracked(10.0, exact = false, requestId = 1)
        mpvGotEverything()
        renderer.event(MPVLib.MPV_EVENT_SEEK)
        renderer.event(MPVLib.MPV_EVENT_PLAYBACK_RESTART)
        idle()

        renderer.load(film("two"))
        mpvGotEverything()
        idle()
        assertEquals(true, reports.loading)
        mpv.properties["time-pos"] = 3.0
        opensAndPlays()
        assertEquals(false, reports.loading)
        assertEquals(3.0, reports.position!!, 0.0)
    }

    @Test fun theOldFilmDoesNotEndTheLoadingOfTheNextOne() {
        playing("one")
        val busy = busyWith("sub-pos=1")
        renderer.load(film("two"))
        renderer.event(MPVLib.MPV_EVENT_SEEK)
        renderer.event(MPVLib.MPV_EVENT_PLAYBACK_RESTART)
        renderer.eventProperty("paused-for-cache", false)
        idle()
        assertEquals(true, reports.loading)

        busy.countDown()
        mpvGotEverything()
        opensAndPlays()
        assertEquals(false, reports.loading)
    }

    // The ids of one episode's tracks mean others in the next.
    @Test fun aTrackPickedJustBeforeTheNextEpisodeStaysWithTheOldOne() {
        playing("one")
        mpv.received.clear()
        val busy = busyWith("sub-pos=1")
        renderer.setSubtitleTrack(3)
        renderer.setAudioTrack(4)
        renderer.load(film("two"))
        busy.countDown()
        mpvGotEverything()
        assertFalse("sid=3" in mpv.received)
        assertFalse("aid=4" in mpv.received)
        assertTrue("loadfile https://server/two" in mpv.received)
    }

    private fun twoSubtitles() = mpv.properties.putAll(
        mapOf(
            "track-list/count" to 2,
            "track-list/0/type" to "sub", "track-list/0/id" to 1,
            "track-list/1/type" to "sub", "track-list/1/id" to 2,
        ),
    )

    // The view's functions are called on the main thread, by Expo.
    @Test fun theViewWaitsForASlowTrackListToo() {
        playing("one")
        twoSubtitles()
        val busy = busyWith("sub-pos=1")
        var tracks: List<Map<String, Any>>? = null
        val delivered = CountDownLatch(1)
        renderer.readOffMain("tracks", { getSubtitleTracks() }) {
            tracks = it
            delivered.countDown()
        }
        // Longer than the UI would wait.
        assertFalse(delivered.await(2_500, TimeUnit.MILLISECONDS))
        busy.countDown()
        assertTrue(delivered.await(5, TimeUnit.SECONDS))
        assertEquals(listOf<Any?>(1, 2), tracks?.map { it["id"] })
    }

    // The technical info overlay asks every 2 s, answered or not.
    @Test fun readsAskedForInTheMeantimeShareOne() {
        playing("one")
        val busy = busyWith("sub-pos=1")
        val reads = AtomicInteger()
        val delivered = CountDownLatch(6)
        fun ask() = renderer.readOffMain("tracks", {
            reads.incrementAndGet()
            getSubtitleTracks()
        }) { delivered.countDown() }
        ask()
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (reads.get() == 0 && System.nanoTime() < deadline) Thread.sleep(5)
        // The first is under way and may miss what changed since, so these get one of their own.
        repeat(5) { ask() }
        busy.countDown()
        assertTrue(delivered.await(5, TimeUnit.SECONDS))
        assertEquals(2, reads.get())
    }

    @Test fun theTracksOfAReplacedFilmAreNotTheNextOnes() {
        playing("one")
        reports.tracksReady = 0
        renderer.eventProperty("track-list/count", 2L)
        idle()
        assertEquals(1, reports.tracksReady)
        // On its way when the next film is asked for, and after that.
        renderer.eventProperty("track-list/count", 3L)
        renderer.load(film("two"))
        renderer.eventProperty("track-list/count", 4L)
        idle()
        assertEquals(1, reports.tracksReady)
        mpvGotEverything()
        opensAndPlays()
        assertEquals(2, reports.tracksReady)
    }

    @Test fun aRendererStartedAgainTakesControls() {
        mpv.coreAnswers.countDown()
        renderer.stop()
        renderer.start(PlayerEngine.Owner.EMBEDDED_VIEW) {}
        try {
            // The queue is the one start() made.
            startMpv(controls = null)
            mpv.coreAnswers.countDown()
            renderer.setMute(true)
            waitFor("mute=true")
        } finally {
            renderer.stop()
            waitUntilOwnershipIsFree()
        }
    }

    /** A start given up on lets go only once it gets its turn on the main thread. */
    private fun waitUntilOwnershipIsFree() {
        val next = Any()
        var free = false
        MpvOwnership.claim(MpvOwnership.Owner.NATIVE_SESSION, next) { free = true }
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (!free && System.nanoTime() < deadline) {
            idle()
            Thread.sleep(5)
        }
        MpvOwnership.release(next)
        assertTrue("The start never let go of the ownership", free)
    }

    @Test fun aSlowTrackListIsNotAnEmptyOne() {
        playing("one")
        twoSubtitles()
        val busy = busyWith("sub-pos=1")
        var tracks: List<Map<String, Any>>? = null
        val reader = thread { tracks = renderer.getSubtitleTracks() }
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (reader.state != Thread.State.TIMED_WAITING && System.nanoTime() < deadline) Thread.sleep(5)
        assertEquals(Thread.State.TIMED_WAITING, reader.state)
        // Longer than the UI would wait.
        Thread.sleep(2_500)
        assertTrue(reader.isAlive)
        busy.countDown()
        reader.join(5_000)
        assertEquals(listOf<Any?>(1, 2), tracks?.map { it["id"] })
    }

    // The list comes once per file, so an empty one would stay.
    @Test fun chaptersAreReadThoughTheQueueIsBusy() {
        playing("one")
        mpv.properties["chapter-list/count"] = 2
        val busy = busyWith("sub-pos=1")
        val event = thread { renderer.eventProperty("chapter-list/count", 2L) }
        event.join(1_000)
        assertFalse(event.isAlive)
        idle()
        busy.countDown()
        assertEquals(1, reports.chapters.size)
    }

    // Back from the screensaver, while playing, on a TV too slow to say how it is.
    @Test fun aRecoveryMpvIsTooSlowForKeepsTheTracks() {
        playing("one", audioId = 2, subtitleId = 1)
        // Picked by mpv or in its own way: what plays counts, not what was asked for.
        mpv.properties["aid"] = 2
        mpv.properties["sid"] = 3
        mpv.received.clear()
        val busy = busyWith("sub-pos=1")
        assertTrue(renderer.isVideoOutputBroken())
        renderer.playbackResumeIntent = true
        renderer.recoverVideoOutput(null)
        busy.countDown()
        mpvGotEverything()
        opensAndPlays()
        assertTrue("loadfile https://server/one" in mpv.received)
        assertEquals("aid=2", mpv.received.last { it.startsWith("aid=") })
        assertEquals("sid=3", mpv.received.last { it.startsWith("sid=") })
        assertEquals("pause=false", mpv.received.last { it.startsWith("pause=") })
    }

    // mpv answers, only late each time: waits that end in time still add up to an ANR.
    @Test fun theReloadOfARecoveryNeverWaitsForMpv() {
        playing("one")
        val busy = busyWith("sub-pos=1")
        val startedAt = System.nanoTime()
        renderer.recoverVideoOutput(Surface(SurfaceTexture(0)))
        val tookMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt)
        busy.countDown()
        assertTrue("Waited $tookMs ms", tookMs < 1_000)
        mpvGotEverything()
        assertTrue(mpv.received.indexOf("attachSurface") in 0 until mpv.received.lastIndexOf("loadfile https://server/one"))
    }

    @Test fun aTrackPickedJustBeforeARecoveryIsKept() {
        playing("one")
        // mpv plays the tracks it was told to.
        mpv.properties["aid"] = 1
        mpv.properties["sid"] = 1
        val busy = busyWith("sub-pos=1")
        mpv.whileWorkingOn = {
            if (it == "aid=2") mpv.properties["aid"] = 2
            if (it == "sid=3") mpv.properties["sid"] = 3
        }
        renderer.setAudioTrack(2)
        renderer.setSubtitleTrack(3)
        renderer.recoverVideoOutput(null)
        busy.countDown()
        mpvGotEverything()
        mpv.received.clear()
        opensAndPlays()
        assertEquals("aid=2", mpv.received.last { it.startsWith("aid=") })
        assertEquals("sid=3", mpv.received.last { it.startsWith("sid=") })
    }

    // Twice through the screensaver before mpv got to the first reload, and before the file opened.
    @Test fun recoveriesInARowKeepTheTracksThatPlayed() {
        playing("one")
        mpv.properties["aid"] = 2
        mpv.properties["sid"] = 3
        val busy = busyWith("sub-pos=1")
        renderer.recoverVideoOutput(null)
        renderer.recoverVideoOutput(null)
        busy.countDown()
        mpvGotEverything()
        // What mpv says between two files is neither's.
        mpv.properties["aid"] = 9
        mpv.properties["sid"] = 9
        renderer.recoverVideoOutput(null)
        mpvGotEverything()
        mpv.received.clear()
        opensAndPlays()
        assertEquals("aid=2", mpv.received.last { it.startsWith("aid=") })
        assertEquals("sid=3", mpv.received.last { it.startsWith("sid=") })
    }

    @Test fun theNextEpisodeReplacesARecoveryStillWaiting() {
        playing("one")
        mpv.received.clear()
        val busy = busyWith("sub-pos=1")
        renderer.recoverVideoOutput(null)
        renderer.load(film("two"))
        busy.countDown()
        mpvGotEverything()
        assertEquals(listOf("loadfile https://server/two"), mpv.received.filter { it.startsWith("loadfile") })
    }

    // The embedded player keeps its renderer: the hung mpv answers once the next film is on its way.
    @Test fun aRecoveryThatWakesUpLateLeavesTheNextFilmAlone() {
        playing("one", subtitles = listOf("https://server/one.srt"))
        val hung = mpv
        val asked = CountDownLatch(1)
        val answered = heldLatch()
        hung.whileWorkingOn = {
            if (it == "get aid") {
                asked.countDown()
                answered.await()
            }
        }
        renderer.recoverVideoOutput(null)
        assertTrue(asked.await(5, TimeUnit.SECONDS))
        renderer.stop()
        startMpv()
        mpv.coreAnswers.countDown()
        renderer.load(film("two", subtitles = listOf("https://server/two.srt")))
        mpvGotEverything()
        answered.countDown()
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while ("detachSurface" !in hung.received && System.nanoTime() < deadline) Thread.sleep(5)
        assertTrue("detachSurface" in hung.received)
        opensAndPlays()
        assertEquals(listOf("sub-add https://server/two.srt"), mpv.received.filter { it.startsWith("sub-add") })
    }

    @Test fun aRecoveryBeforeTheFileStartedKeepsTheTracksAskedFor() {
        playing("one")
        mpv.properties["aid"] = 9
        mpv.properties["sid"] = 9
        mpv.received.clear()
        val busy = busyWith("sub-pos=1")
        renderer.load(film("two").copy(initialAudioId = 2, initialSubtitleId = 3))
        renderer.recoverVideoOutput(null)
        busy.countDown()
        mpvGotEverything()
        opensAndPlays()
        assertEquals("aid=2", mpv.received.last { it.startsWith("aid=") })
        assertEquals("sid=3", mpv.received.last { it.startsWith("sid=") })
    }

    // mpv's thread can report the start before the control queue is through with loadfile.
    @Test fun aFileThatStartsBeforeItsLoadReturnsStillEndsItsLoading() {
        playing("one")
        mpv.whileWorkingOn = { if (it == "get playlist/0/id") thread { opensOnMpvsThread() }.join() }
        renderer.load(film("two"))
        mpvGotEverything()
        idle()
        assertEquals(false, reports.loading)
    }

    private fun opensOnMpvsThread() {
        renderer.event(MPVLib.MPV_EVENT_START_FILE)
        renderer.event(MPVLib.MPV_EVENT_FILE_LOADED)
        renderer.event(MPVLib.MPV_EVENT_SEEK)
        renderer.event(MPVLib.MPV_EVENT_PLAYBACK_RESTART)
    }

    @Test fun aHealthyPictureIsNotCalledBroken() {
        playing("one")
        mpv.properties.putAll(
            mapOf("track-list/count" to 1, "track-list/0/type" to "video", "vid" to "1", "vo-configured" to true),
        )
        assertFalse(renderer.isVideoOutputBroken())
        mpv.properties["vid"] = "no"
        assertTrue(renderer.isVideoOutputBroken())
    }

    // The old episode finishes opening while the new one's load waits for mpv.
    @Test fun theEpisodeBeingReplacedDoesNotTakeTheNextOnesSubtitles() {
        playing("one", subtitles = listOf("https://server/one.srt"))
        mpv.received.clear()
        val busy = busyWith("sub-pos=1")
        renderer.load(film("two", subtitles = listOf("https://server/two.srt")))
        renderer.event(MPVLib.MPV_EVENT_FILE_LOADED)
        assertFalse(mpv.received.any { it.startsWith("sub-add") })
        busy.countDown()
        mpvGotEverything()
        opensAndPlays()
        assertEquals(listOf("sub-add https://server/two.srt"), mpv.received.filter { it.startsWith("sub-add") })
    }

    // The old episode's event comes as mpv already stops it for the next one.
    @Test fun aFileThatOpensAsItIsStoppedDoesNotTakeTheNextOnesSubtitles() {
        playing("one")
        val stopping = CountDownLatch(1)
        val stopped = heldLatch()
        mpv.whileWorkingOn = {
            if (it == "stop") {
                stopping.countDown()
                stopped.await()
            }
        }
        renderer.load(film("two", subtitles = listOf("https://server/two.srt")))
        assertTrue(stopping.await(5, TimeUnit.SECONDS))
        renderer.event(MPVLib.MPV_EVENT_FILE_LOADED)
        stopped.countDown()
        mpvGotEverything()
        opensAndPlays()
        assertEquals(listOf("sub-add https://server/two.srt"), mpv.received.filter { it.startsWith("sub-add") })
    }

    @Test fun aSwapWhileASubtitleIsStillBeingAddedKeepsTheNextOnesSubtitles() {
        mpv.coreAnswers.countDown()
        renderer.load(film("one", subtitles = listOf("https://server/one.srt", "https://server/one.en.srt")))
        mpvGotEverything()
        val adding = CountDownLatch(1)
        val added = heldLatch()
        mpv.whileWorkingOn = {
            if (it == "sub-add https://server/one.srt") {
                adding.countDown()
                added.await()
            }
        }
        renderer.event(MPVLib.MPV_EVENT_START_FILE)
        val events = thread { renderer.event(MPVLib.MPV_EVENT_FILE_LOADED) }
        assertTrue(adding.await(5, TimeUnit.SECONDS))
        renderer.load(film("two", subtitles = listOf("https://server/two.srt")))
        mpvGotEverything()
        added.countDown()
        events.join(5_000)
        assertFalse("sub-add https://server/one.en.srt" in mpv.received)
        mpv.received.clear()
        opensAndPlays()
        assertEquals(listOf("sub-add https://server/two.srt"), mpv.received.filter { it.startsWith("sub-add") })
    }

    // Stopped and started again while the old film's first subtitle still loads.
    @Test fun aLateSubtitleOfAStoppedFilmLeavesTheNextOneAlone() {
        mpv.coreAnswers.countDown()
        renderer.load(film("one", subtitles = listOf("https://server/one.srt", "https://server/one.en.srt")))
        mpvGotEverything()
        val adding = CountDownLatch(1)
        val added = heldLatch()
        mpv.whileWorkingOn = {
            if (it == "sub-add https://server/one.srt") {
                adding.countDown()
                added.await()
            }
        }
        renderer.event(MPVLib.MPV_EVENT_START_FILE)
        val events = thread { renderer.event(MPVLib.MPV_EVENT_FILE_LOADED) }
        assertTrue(adding.await(5, TimeUnit.SECONDS))
        renderer.stop()
        startMpv()
        mpv.coreAnswers.countDown()
        renderer.load(film("two", subtitles = listOf("https://server/two.srt")))
        mpvGotEverything()
        opensAndPlays()
        mpv.received.clear()
        added.countDown()
        events.join(5_000)
        assertFalse(events.isAlive)
        assertEquals(emptyList<String>(), mpv.received.filter { it.startsWith("sub-add") || it.startsWith("sid=") })
    }

    // The next film is asked for while the old one's tracks are being selected.
    @Test fun aReplacedFilmDoesNotReportTheNextOneReady() {
        mpv.coreAnswers.countDown()
        renderer.load(film("one"))
        mpvGotEverything()
        renderer.event(MPVLib.MPV_EVENT_START_FILE)
        val selecting = CountDownLatch(1)
        val selected = heldLatch()
        val events = thread(start = false) { renderer.event(MPVLib.MPV_EVENT_FILE_LOADED) }
        mpv.whileWorkingOn = {
            if (Thread.currentThread() === events && it.startsWith("sid=")) {
                selecting.countDown()
                selected.await()
            }
        }
        events.start()
        assertTrue(selecting.await(5, TimeUnit.SECONDS))
        renderer.load(film("two"))
        selected.countDown()
        events.join(5_000)
        assertFalse(events.isAlive)
        idle()
        assertEquals(0, reports.readyToSeek)
        mpvGotEverything()
        opensAndPlays()
        idle()
        assertEquals(1, reports.readyToSeek)
    }

    @Test fun readinessStillOnItsWayIsNotTheNextFilms() {
        mpv.coreAnswers.countDown()
        renderer.load(film("one"))
        mpvGotEverything()
        renderer.event(MPVLib.MPV_EVENT_START_FILE)
        renderer.event(MPVLib.MPV_EVENT_FILE_LOADED)
        // The main thread has not delivered it yet.
        renderer.load(film("two"))
        idle()
        assertEquals(0, reports.readyToSeek)
        assertEquals(0, reports.tracksReady)
        mpvGotEverything()
        opensAndPlays()
        idle()
        assertEquals(1, reports.readyToSeek)
    }

    @Test fun aStoppedFilmDoesNotUseUpTheNextOnesReadiness() {
        mpv.coreAnswers.countDown()
        renderer.load(film("one"))
        mpvGotEverything()
        renderer.event(MPVLib.MPV_EVENT_START_FILE)
        val selecting = CountDownLatch(1)
        val selected = heldLatch()
        val events = thread(start = false) { renderer.event(MPVLib.MPV_EVENT_FILE_LOADED) }
        mpv.whileWorkingOn = {
            if (Thread.currentThread() === events && it.startsWith("sid=")) {
                selecting.countDown()
                selected.await()
            }
        }
        events.start()
        assertTrue(selecting.await(5, TimeUnit.SECONDS))
        renderer.stop()
        startMpv()
        mpv.coreAnswers.countDown()
        renderer.load(film("two"))
        mpvGotEverything()
        renderer.event(MPVLib.MPV_EVENT_START_FILE)
        // The next film has started but is not open yet.
        selected.countDown()
        events.join(5_000)
        assertFalse(events.isAlive)
        idle()
        assertEquals(0, reports.readyToSeek)
        assertEquals(0, reports.tracksReady)
        renderer.event(MPVLib.MPV_EVENT_FILE_LOADED)
        idle()
        assertEquals(1, reports.readyToSeek)
    }

    @Test fun readinessStillOnItsWayIsNotReportedAfterAStop() {
        mpv.coreAnswers.countDown()
        renderer.load(film("one"))
        mpvGotEverything()
        renderer.event(MPVLib.MPV_EVENT_START_FILE)
        renderer.event(MPVLib.MPV_EVENT_FILE_LOADED)
        renderer.stop()
        startMpv()
        idle()
        assertEquals(0, reports.readyToSeek)
        assertEquals(0, reports.tracksReady)
    }

    /** Runs [event] on mpv's thread and holds it as mpv works on [call]; [meanwhile] runs before mpv answers. */
    private fun whileMpvWorksOn(call: String, event: () -> Unit, meanwhile: () -> Unit) {
        val asked = CountDownLatch(1)
        val answered = heldLatch()
        val events = thread(start = false) { event() }
        mpv.whileWorkingOn = {
            if (Thread.currentThread() === events && it == call) {
                asked.countDown()
                answered.await()
            }
        }
        events.start()
        assertTrue("mpv was never asked: $call", asked.await(5, TimeUnit.SECONDS))
        meanwhile()
        answered.countDown()
        events.join(5_000)
        assertFalse(events.isAlive)
        idle()
    }

    private fun startsTheNextFilmInAnotherMpv() {
        renderer.stop()
        startMpv()
        mpv.coreAnswers.countDown()
        renderer.load(film("two"))
        mpvGotEverything()
    }

    // The clock of the old film is read while the next one is asked for.
    @Test fun aRestartOfTheReplacedFilmLeavesTheNextOneLoading() {
        playing("one")
        whileMpvWorksOn("get time-pos", { renderer.event(MPVLib.MPV_EVENT_PLAYBACK_RESTART) }) {
            renderer.load(film("two"))
            mpvGotEverything()
        }
        assertEquals(true, reports.loading)
        // Without a seek, which would start the loading once more.
        renderer.event(MPVLib.MPV_EVENT_START_FILE)
        renderer.event(MPVLib.MPV_EVENT_FILE_LOADED)
        renderer.event(MPVLib.MPV_EVENT_PLAYBACK_RESTART)
        idle()
        assertEquals("The spinner stayed", false, reports.loading)
    }

    // As above, but the old mpv hung there and wakes up once the next film plays in another one.
    @Test fun aRestartOfAStoppedFilmLeavesTheNextOneLoading() {
        playing("one")
        mpv.properties["time-pos"] = 50.0
        whileMpvWorksOn("get time-pos", { renderer.event(MPVLib.MPV_EVENT_PLAYBACK_RESTART) }) {
            startsTheNextFilmInAnotherMpv()
            renderer.event(MPVLib.MPV_EVENT_START_FILE)
        }
        assertEquals(true, reports.loading)
        assertEquals(0.0, renderer.currentPosition, 0.0)
        renderer.event(MPVLib.MPV_EVENT_FILE_LOADED)
        renderer.event(MPVLib.MPV_EVENT_PLAYBACK_RESTART)
        idle()
        assertEquals("The spinner stayed", false, reports.loading)
    }

    @Test fun theEndOfAStoppedFilmIsNotTheNextOnes() {
        playing("one")
        mpv.properties["eof-reached"] = true
        whileMpvWorksOn("get eof-reached", { renderer.event(MPVLib.MPV_EVENT_END_FILE) }) {
            startsTheNextFilmInAnotherMpv()
            opensAndPlays()
        }
        assertEquals(0, reports.ended)
    }

    @Test fun thePauseAndTheChaptersOfAStoppedFilmAreNotTheNextOnes() {
        playing("one")
        renderer.eventProperty("pause", false)
        idle()
        reports.pauses.clear()
        whileMpvWorksOn("get time-pos", { renderer.eventProperty("pause", true) }) { startsTheNextFilmInAnotherMpv() }
        assertEquals(emptyList<Boolean>(), reports.pauses)
        opensAndPlays()
        whileMpvWorksOn("get chapter-list/count", { renderer.eventProperty("chapter-list/count", 2L) }) {
            startsTheNextFilmInAnotherMpv()
        }
        assertEquals(emptyList<Int>(), reports.chapters)
    }

    // The next film's chapters may be shown already, from the server.
    @Test fun theChaptersOfAReplacedFilmAreNotTheNextOnes() {
        playing("one")
        mpv.properties["chapter-list/count"] = 2
        renderer.eventProperty("chapter-list/count", 2L)
        renderer.load(film("two"))
        // The old film goes on until mpv gets to the next one.
        renderer.eventProperty("chapter-list/count", 0L)
        idle()
        assertEquals(emptyList<Int>(), reports.chapters)
        mpvGotEverything()
        opensAndPlays()
        renderer.eventProperty("chapter-list/count", 2L)
        idle()
        assertEquals(1, reports.chapters.size)
    }

    // A pause outlasts the file: dropped with the old film, it would never be told.
    @Test fun aPauseJustBeforeTheNextFilmIsStillReported() {
        playing("one")
        renderer.eventProperty("pause", false)
        renderer.eventProperty("pause", true)
        renderer.load(film("two"))
        idle()
        assertEquals(true, reports.pauses.last())
    }

    // Each mpv counts its playlist entries from 1, so the old one's id may name the next film.
    @Test fun aStartInAStoppedMpvDoesNotStartTheNextFilm() {
        mpv.coreAnswers.countDown()
        renderer.load(film("one"))
        mpvGotEverything()
        whileMpvWorksOn("get playlist", { renderer.event(MPVLib.MPV_EVENT_START_FILE) }) {
            startsTheNextFilmInAnotherMpv()
        }
        renderer.eventProperty("time-pos", 50.0)
        assertEquals(0.0, renderer.currentPosition, 0.0)
    }

    @Test fun everySettingReachesItsOwnProperty() {
        playing("one")
        mpv.received.clear()
        val expected = listOf<Pair<() -> Unit, List<String>>>(
            { renderer.pause() } to listOf("pause=true"),
            { renderer.play() } to listOf("pause=false"),
            { renderer.setSpeed(1.5) } to listOf("speed=1.5"),
            { renderer.setMute(true) } to listOf("mute=true"),
            { renderer.setAudioTrack(2) } to listOf("aid=2"),
            { renderer.setSubtitlePosition(90) } to listOf("sub-pos=90"),
            { renderer.setSubtitleScale(1.2) } to listOf("sub-scale=1.2"),
            { renderer.setSubtitleDelay(0.5) } to listOf("sub-delay=0.5"),
            { renderer.setSubtitleMarginY(10) } to listOf("sub-margin-y=10"),
            { renderer.setSubtitleAlignX("center") } to listOf("sub-align-x=center"),
            { renderer.setSubtitleAlignY("bottom") } to listOf("sub-align-y=bottom"),
            { renderer.setSubtitleFontSize(40) } to listOf("sub-font-size=40"),
            { renderer.setSubtitleBorderStyle("background-box") } to listOf("sub-border-style=background-box"),
            { renderer.setSubtitleBackgroundColor("#000000") } to listOf("sub-back-color=#000000"),
            { renderer.setSubtitleAssOverride("no") } to listOf("sub-ass-override=scale"),
            { renderer.setAudioDelay(0.25) } to listOf("audio-delay=0.25"),
            { renderer.setVolumeBoost(150) } to listOf("volume-max=200", "volume=150"),
            { renderer.setDialogueBoost(false) } to listOf("af="),
            { renderer.setMonoDownmix(true) } to listOf("audio-channels=mono"),
            { renderer.setZoomedToFill(true) } to listOf("panscan=1.0"),
            { renderer.updateSurfaceSize(1920, 1080) } to listOf("android-surface-size=1920x1080"),
            { renderer.setSubtitleStyle(mapOf("fontSize" to 40, "color" to "#FFFFFF", "background" to "")) } to listOf(
                "sub-font-size=40", "sub-color=#FFFFFF", "sub-border-style=outline-and-shadow",
                "sub-shadow-offset=1", "sub-border-size=3",
            ),
        )
        expected.forEach { (set, _) -> set() }
        mpvGotEverything()
        assertEquals(expected.flatMap { it.second }, mpv.received)
    }

    @Test fun aSurfaceGoneBeforeMpvGetsToItIsNotHandedOver() {
        playing("one")
        val busy = busyWith("sub-pos=1")
        val surface = Surface(SurfaceTexture(0))
        renderer.recoverVideoOutput(surface)
        renderer.attachSurface(surface)
        surface.release()
        busy.countDown()
        mpvGotEverything()
        assertFalse("attachSurface" in mpv.received)
    }

    private companion object {
        /** Marks the end of the queue; no test sets it otherwise. */
        const val LAST = 77
    }
}
