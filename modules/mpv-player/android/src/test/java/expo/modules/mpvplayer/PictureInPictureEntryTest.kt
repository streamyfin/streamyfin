package expo.modules.mpvplayer

import android.app.PictureInPictureParams
import android.content.pm.PackageManager
import android.os.Looper
import androidx.activity.ComponentActivity
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import java.util.concurrent.TimeUnit

/**
 * Leaving the app while playing was taken for picture in picture before any window opened. With the
 * screen locked, or picture in picture refused, the end of that window was then reported: the
 * second lock paused the film, and the controls were gone on return.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PictureInPictureEntryTest {
    private lateinit var host: ActivityController<ComponentActivity>
    private lateinit var pip: PiPController
    private val reported = mutableListOf<String>()

    @Before
    fun openPlayer() {
        host = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        pip = PiPController(host.get())
        pip.delegate = object : PiPController.Delegate {
            override fun onPlay() {}
            override fun onPause() {}
            override fun onSeekBy(seconds: Double) {}
            override fun onPictureInPictureExpected(isExpected: Boolean) {
                reported += if (isExpected) "expected" else "not coming"
            }
            override fun onPictureInPictureModeChanged(isInPiP: Boolean) {
                reported += if (isInPiP) "opened" else "closed"
            }
        }
    }

    private fun openWindow() = host.get().run {
        enterPictureInPictureMode(PictureInPictureParams.Builder().build())
        onPictureInPictureModeChanged(true, resources.configuration)
    }

    // Robolectric's way out of the window: isInPictureInPictureMode reads false from here.
    private fun closeWindow() = host.get().run {
        moveTaskToBack(false)
        onPictureInPictureModeChanged(false, resources.configuration)
    }

    private fun stopForAWhile() {
        host.stop()
        shadowOf(Looper.getMainLooper()).idleFor(3, TimeUnit.SECONDS)
    }

    @Test
    fun leavingWithNoWindowReportsNoneHoweverOften() {
        pip.setPlaybackRate(1.0)
        repeat(2) {
            host.pause()
            stopForAWhile()
            assertEquals("while away", listOf("expected"), reported)
            host.start().resume()
            assertEquals("on return", listOf("expected", "not coming"), reported)
            reported.clear()
        }
    }

    @Test
    fun aWindowIsReportedOnceAndroidOpensIt() {
        pip.setPlaybackRate(1.0)
        host.pause()
        openWindow()
        assertEquals(listOf("expected", "opened"), reported)

        closeWindow()
        host.resume()
        assertEquals(listOf("expected", "opened", "closed"), reported)
    }

    @Test
    fun aWindowClosedFromItsButtonIsReported() {
        pip.setPlaybackRate(1.0)
        host.pause()
        openWindow()
        closeWindow()
        stopForAWhile()
        assertEquals(listOf("expected", "opened", "closed"), reported)
    }

    @Test
    fun theButtonOpensAWindowReportedOnce() {
        pip.setPlaybackRate(1.0)
        shadowOf(host.get().packageManager)
            .setSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE, true)
        pip.startPictureInPicture()
        openWindow()
        host.pause()
        assertEquals(listOf("opened"), reported)
    }

    @Test
    fun leavingAPausedFilmExpectsNoWindow() {
        pip.setPlaybackRate(1.0)
        pip.setPlaybackRate(0.0)
        host.pause()
        stopForAWhile()
        host.start().resume()
        assertEquals(emptyList<String>(), reported)
    }

    // The TV player and the subtitle preview.
    @Test
    fun aViewWithoutAutoEnterExpectsNoWindow() {
        pip.autoEnterAllowed = false
        pip.setPlaybackRate(1.0)
        host.pause()
        assertEquals(emptyList<String>(), reported)
    }
}
