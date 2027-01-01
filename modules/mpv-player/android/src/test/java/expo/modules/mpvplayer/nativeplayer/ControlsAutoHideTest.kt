package expo.modules.mpvplayer.nativeplayer

import android.app.Activity
import android.os.Looper
import expo.modules.mpvplayer.nativeplayer.engine.RecordingLocalEngine
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The controls leave after 4 s, never while something is open or held, and the whole delay starts over once it is
 * closed. A menu left open went away with them after 15 s. Twin: PlayerAutoHideTests.swift.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ControlsAutoHideTest {
    private val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
    private val viewModel = PlayerViewModel()

    @Before
    fun play() {
        PlayerTestLooper.holdFrames()
        viewModel.engine = RecordingLocalEngine()
        viewModel.applyCapabilities(pictureInPictureSupported = false)
        viewModel.onLoadingChanged(isLoading = false)
        viewModel.onPauseChanged(isPaused = false)
        viewModel.showControls()
    }

    @After
    fun close() {
        viewModel.willTeardown()
        PlayerTestLooper.releaseFrames()
    }

    private fun pass(ms: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

    /** Opened 2 s into the delay, and left open far longer than it. */
    private fun assertHolds(open: () -> Unit, close: () -> Unit) {
        pass(2_000)
        open()
        pass(20_000)
        assertTrue("the controls stay while it is open", viewModel.controlsVisible)
        close()
        // Resumed where it stopped, the delay would end 2 s from here.
        pass(3_500)
        assertTrue("the whole delay starts over", viewModel.controlsVisible)
        pass(1_000)
        assertFalse("the controls leave in the end", viewModel.controlsVisible)
    }

    @Test
    fun untouchedControlsLeaveOnTheirOwn() {
        pass(3_500)
        assertTrue(viewModel.controlsVisible)
        pass(1_000)
        assertFalse(viewModel.controlsVisible)
    }

    @Test
    fun anOpenMenuHoldsThem() = assertHolds(open = viewModel::menuOpened, close = viewModel::menuClosed)

    /** Too short for the delay to notice: it looks every 250 ms, here at 3750 and 4000. */
    @Test
    fun aMenuClosedAtOnceStillGivesTheWholeDelay() {
        pass(3_800)
        viewModel.menuOpened()
        pass(150)
        viewModel.menuClosed()
        pass(3_500)
        assertTrue("the whole delay starts over", viewModel.controlsVisible)
        pass(1_000)
        assertFalse("the controls leave in the end", viewModel.controlsVisible)
    }

    @Test
    fun theSubtitleSizePanelHoldsThem() = assertHolds(
        open = { viewModel.showSubtitleScaleOverlay = true },
        close = { viewModel.showSubtitleScaleOverlay = false },
    )

    @Test
    fun theSubtitleSearchHoldsThem() = assertHolds(
        open = { viewModel.showSubtitleSearch = true },
        close = { viewModel.showSubtitleSearch = false },
    )

    @Test
    fun aTvMenuHoldsThem() = assertHolds(
        open = { viewModel.openTvMenu(TvMenuScreen.AUDIO_ROOT) },
        close = { viewModel.popTvMenu() },
    )

    @Test
    fun aFingerOnTheVolumeHoldsThem() {
        val volume = SystemVolumeController(activity).also { viewModel.volumeController = it }
        assertHolds(open = { volume.isUserInteracting = true }, close = { volume.isUserInteracting = false })
    }

    @Test
    fun aFingerOnTheBrightnessHoldsThem() {
        val brightness = BrightnessController(activity).also { viewModel.brightnessController = it }
        assertHolds(open = { brightness.isUserInteracting = true }, close = { brightness.isUserInteracting = false })
    }

    @Test
    fun talkBackHoldsThem() {
        var talkBack = false
        viewModel.isTalkBackOn = { talkBack }
        assertHolds(open = { talkBack = true }, close = { talkBack = false })
    }

    @Test
    fun aPauseHoldsThem() = assertHolds(
        open = { viewModel.onPauseChanged(isPaused = true) },
        close = { viewModel.onPauseChanged(isPaused = false) },
    )
}
