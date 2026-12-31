package expo.modules.mpvplayer.nativeplayer.onscreen

import android.graphics.Bitmap
import android.graphics.Color
import android.os.Looper
import expo.modules.mpvplayer.nativeplayer.OnScreenPersonRecord
import expo.modules.mpvplayer.nativeplayer.PlayerPresentConfigRecord
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import java.time.Duration
import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** When a picture is looked at, and whose name stays: a picture is one color here, and a color is a person. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class OnScreenPeopleModelTest {
    private companion object {
        const val ANN = Color.RED
        const val BO = Color.BLUE
        const val NOBODY = Color.BLACK
        const val BROKEN = Color.GREEN
    }

    private class Reader(val read: MutableList<Int>, val onRead: () -> Unit) : FaceReader {
        var closed = false
        override fun faces(picture: Bitmap, minHeight: Float): List<FaceEmbedding> {
            val color = picture.getPixel(0, 0)
            read += color
            onRead()
            return when (color) {
                ANN -> listOf(FaceEmbedding(floatArrayOf(1f, 0f)))
                BO -> listOf(FaceEmbedding(floatArrayOf(0f, 1f)))
                BROKEN -> throw IllegalStateException("no such picture")
                else -> emptyList()
            }
        }

        override fun close() {
            closed = true
        }
    }

    private class Choice(override var isEnabled: Boolean = true) : OnScreenPeopleChoice

    /** Runs where it is asked to. */
    private class SameThread : AbstractExecutorService() {
        private var down = false
        override fun execute(command: Runnable) = command.run()
        override fun shutdown() { down = true }
        override fun shutdownNow(): List<Runnable> = emptyList<Runnable>().also { down = true }
        override fun isShutdown() = down
        override fun isTerminated() = down
        override fun awaitTermination(timeout: Long, unit: TimeUnit) = true
    }

    /** What the reader was given: the portraits first, then the pictures. */
    private val read = mutableListOf<Int>()
    private val loaded = mutableListOf<String>()
    private var copies = 0
    private var screen = NOBODY
    private var position = 100.0
    private var settled = true
    private var clock = 0L
    private var readTakes = 0L
    /** Portraits the server does not give. */
    private val missing = mutableSetOf<String>()
    /** Portraits the reader fails on. */
    private val unreadable = mutableSetOf<String>()
    private val choice = Choice()
    private val reader = Reader(read) { clock += readTakes }
    private var opens = { reader }

    private val model by lazy {
        OnScreenPeopleModel(
            openReader = { opens() },
            loadPortrait = { url, _ ->
                loaded += url
                when (url) {
                    in missing -> null
                    in unreadable -> picture(BROKEN)
                    "ann" -> picture(ANN)
                    "tree" -> picture(NOBODY)
                    else -> picture(BO)
                }
            },
            choice = choice,
            worker = SameThread(),
            clockMs = { clock },
        ).also {
            it.picture = { copies += 1; picture(screen) }
            it.isSettled = { settled }
            it.position = { position }
        }
    }

    private fun picture(color: Int) = Bitmap.createBitmap(4, 4, Bitmap.Config.ARGB_8888).apply { eraseColor(color) }

    private fun person(id: String) = OnScreenPersonRecord().apply { this.id = id; name = id; imageUrl = id }
    private val cast = listOf(person("ann"), person("bo"))

    /** The film plays on. */
    private fun play(seconds: Int) = repeat(seconds) {
        position += 1
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(OnScreenConstants.INTERVAL_MS))
    }

    private fun settle() = shadowOf(Looper.getMainLooper()).idle()

    private val names get() = model.listed.map { it.id }

    @Before
    fun forgetTheLastDevice() {
        OnScreenPeopleModel.wasUnfit = false
    }

    @After
    fun stop() = model.stop()

    @Test
    fun namesWhoeverIsInThePictureWhileTheControlsAreUp() {
        screen = ANN
        model.setControlsShown(true)
        model.setPeople(cast, "film", null)
        play(1)
        assertEquals(listOf("ann"), names)

        // A cut to somebody else: both, until the hold has passed for the first.
        screen = BO
        play(1)
        assertEquals(listOf("ann", "bo"), names)
        play(4)
        assertEquals(listOf("bo"), names)
    }

    @Test
    fun looksForNoFaceUnderHiddenControlsAndNamesWhoLeftJustBefore() {
        model.setPeople(cast, "film", null)
        screen = ANN
        play(1)
        screen = NOBODY
        play(1)
        assertEquals("neither a picture nor a portrait was read", emptyList<Int>(), read)
        assertEquals(emptyList<String>(), loaded)

        model.setControlsShown(true)
        settle()
        assertEquals(listOf("ann"), names)
    }

    @Test
    fun keepsOnlyTheLastSecondsUnderHiddenControls() {
        model.setPeople(cast, "film", null)
        screen = ANN
        play(1)
        for (shade in 1..5) {
            screen = Color.rgb(shade, shade, shade)
            play(1)
        }
        model.setControlsShown(true)
        settle()
        assertEquals(emptyList<String>(), names)
        assertFalse("Ann's picture had gone", ANN in read.drop(cast.size))
    }

    @Test
    fun looksAtAPausedPictureOnce() {
        screen = ANN
        model.setControlsShown(true)
        model.setPeople(cast, "film", null)
        play(1)
        val before = read.size
        repeat(3) { shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(1)) }
        assertEquals(before, read.size)
        assertEquals("a paused film keeps the names", listOf("ann"), names)
    }

    @Test
    fun aStillThatPlaysOnKeepsItsNames() {
        screen = ANN
        model.setControlsShown(true)
        model.setPeople(cast, "film", null)
        play(8)
        assertEquals(listOf("ann"), names)
    }

    @Test
    fun aPauseIsLookedAtAtOnce() {
        model.setControlsShown(true)
        model.setPeople(cast, "film", null)
        play(2)
        screen = BO
        model.lookNow()
        settle()
        assertEquals(listOf("bo"), names)
    }

    @Test
    fun aPictureFromBeforeASeekNamesNobody() {
        model.setControlsShown(true)
        model.setPeople(cast, "film", null)
        play(1)
        // The seek begins while the picture is copied.
        screen = ANN
        model.picture = { settled = false; picture(screen) }
        play(1)
        assertEquals(emptyList<String>(), names)
        // None is copied until it has landed.
        copies = 0
        model.picture = { copies += 1; picture(screen) }
        play(2)
        assertEquals(0, copies)
        settled = true
        play(1)
        assertEquals(listOf("ann"), names)
    }

    @Test
    fun offCopiesAndLoadsNothingAndIsRemembered() {
        choice.isEnabled = false
        screen = ANN
        model.setControlsShown(true)
        model.setPeople(cast, "film", null)
        play(2)
        assertEquals(0, copies)
        assertEquals(emptyList<String>(), loaded)
        assertTrue("still in the menu", model.canName)

        model.toggle()
        settle()
        assertEquals(listOf("ann"), names)
        assertTrue(choice.isEnabled)

        model.toggle()
        assertEquals(emptyList<String>(), names)
        assertFalse(choice.isEnabled)
    }

    @Test
    fun theNextEpisodeForgetsWhoWasSeenAndKeepsThePortraits() {
        screen = ANN
        model.setControlsShown(true)
        model.setPeople(cast, "one", null)
        play(1)
        // Another quality of the same one.
        model.setPeople(cast, "one", null)
        assertEquals(listOf("ann"), names)

        screen = NOBODY
        model.setPeople(cast, "two", null)
        assertEquals(emptyList<String>(), names)
        play(1)
        assertEquals("the portraits are loaded once", listOf("ann", "bo"), loaded)
        screen = BO
        play(1)
        assertEquals(listOf("bo"), names)
    }

    @Test
    fun theNextEpisodeNamesNobodyFromTheLastPictureOfTheOneBefore() {
        model.setControlsShown(true)
        model.setPeople(cast, "one", null)
        play(1)
        model.setControlsShown(false)
        screen = ANN
        play(1)

        // Loaded in place: the controls come up over the old picture, before the new stream has one.
        settled = false
        model.setPeople(cast, "two", null)
        model.setControlsShown(true)
        position = 0.0
        play(2)
        assertEquals(emptyList<String>(), names)
        screen = BO
        settled = true
        play(1)
        assertEquals(listOf("bo"), names)
    }

    /** What the session does to change episode, with either engine. */
    @Test
    fun anEpisodeLoadedInPlaceIsNotSettledBeforeItsOwnPicture() {
        val viewModel = PlayerViewModel()
        viewModel.nameOnScreenPeople(model)
        viewModel.onReadyToSeek()
        viewModel.onLoadingChanged(false)
        assertTrue(model.isSettled())

        viewModel.prepareForReload()
        viewModel.apply(PlayerPresentConfigRecord())
        assertFalse(model.isSettled())
        viewModel.onLoadingChanged(true)
        viewModel.onReadyToSeek()
        assertFalse("the file is open, its picture is not there", model.isSettled())
        viewModel.onLoadingChanged(false)
        assertTrue(model.isSettled())
    }

    @Test
    fun aPortraitThatFailedIsAskedForAgainWithTheControls() {
        missing += "ann"
        val crowd = cast + person("tree")
        screen = ANN
        model.setControlsShown(true)
        model.setPeople(crowd, "film", null)
        play(2)
        assertEquals("not again while the controls stay up", listOf("ann", "bo", "tree"), loaded)
        assertEquals(emptyList<String>(), names)

        missing.clear()
        loaded.clear()
        model.setControlsShown(false)
        model.setControlsShown(true)
        settle()
        assertEquals("neither one that came nor one without a face", listOf("ann"), loaded)
        assertEquals(listOf("ann"), names)

        loaded.clear()
        model.setControlsShown(false)
        model.setControlsShown(true)
        settle()
        assertEquals(emptyList<String>(), loaded)
    }

    @Test
    fun aPortraitThatCouldNotBeReadIsNotOneWithoutAFace() {
        unreadable += "ann"
        screen = ANN
        model.setControlsShown(true)
        model.setPeople(cast, "film", null)
        play(1)
        assertEquals(emptyList<String>(), names)

        unreadable.clear()
        loaded.clear()
        model.setControlsShown(false)
        model.setControlsShown(true)
        settle()
        assertEquals(listOf("ann"), loaded)
        assertEquals(listOf("ann"), names)
    }

    @Test
    fun theKeptPicturesWaitForPortraitsThatAllFailed() {
        missing += listOf("ann", "bo")
        model.setPeople(cast, "film", null)
        screen = ANN
        play(1)
        screen = NOBODY
        play(1)
        model.setControlsShown(true)
        settle()
        assertEquals(emptyList<Int>(), read)

        missing.clear()
        model.setControlsShown(false)
        model.setControlsShown(true)
        settle()
        assertEquals(listOf("ann"), names)
    }

    @Test
    fun aTitleWithoutACastIsLeftAlone() {
        model.setControlsShown(true)
        model.setPeople(emptyList(), "film", null)
        play(2)
        assertFalse(model.canName)
        assertEquals(0, copies)
    }

    @Test
    fun aDeviceThatIsTooSlowGivesUpForGood() {
        readTakes = OnScreenConstants.MAX_PORTRAIT_MS + 1
        val crowd = (1..10).map { person("p$it") }
        screen = ANN
        model.setControlsShown(true)
        model.setPeople(crowd, "film", null)
        play(3)
        assertFalse("out of the menu", model.canName)
        assertEquals("not a portrait more than it takes to know", 1 + OnScreenConstants.TIMED_PORTRAITS, read.size)
        copies = 0
        model.setPeople(cast, "next", null)
        play(2)
        assertEquals(0, copies)
        assertFalse(model.canName)
    }

    @Test
    fun aDeviceThatIsJustQuickEnoughGoesOn() {
        readTakes = OnScreenConstants.MAX_PORTRAIT_MS
        model.setControlsShown(true)
        model.setPeople((1..10).map { person("p$it") }, "film", null)
        play(1)
        assertTrue(model.canName)
    }

    @Test
    fun loadingTheModelsIsNotHeldAgainstTheDevice() {
        opens = { clock += OnScreenConstants.MAX_PORTRAIT_MS * 9; reader }
        model.setControlsShown(true)
        model.setPeople((1..10).map { person("p$it") }, "film", null)
        play(1)
        assertTrue(model.canName)
    }

    @Test
    fun onePictureThatCannotBeReadIsSkipped() {
        model.setControlsShown(true)
        model.setPeople(cast, "film", null)
        play(1)
        screen = BROKEN
        play(1)
        screen = ANN
        play(1)
        assertEquals(listOf("ann"), names)
        assertTrue(model.canName)
    }

    @Test
    fun modelsThatCannotBeLoadedAreTriedOnce() {
        var tries = 0
        opens = { tries += 1; throw UnsatisfiedLinkError("no library for this processor") }
        screen = ANN
        model.setControlsShown(true)
        model.setPeople(cast, "film", null)
        play(3)
        assertEquals(1, tries)
        assertEquals(emptyList<String>(), names)
        assertFalse(model.canName)
    }

    @Test
    fun closesTheModelsWithThePlayer() {
        model.setControlsShown(true)
        model.setPeople(cast, "film", null)
        play(1)
        model.stop()
        assertTrue(reader.closed)
        copies = 0
        play(2)
        assertEquals(0, copies)
    }
}
