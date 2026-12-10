package expo.modules.mpvplayer.nativeplayer

import android.graphics.Rect
import android.util.Rational
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The picture in picture window's shape, and the picture it grows from. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PictureInPictureGeometryTest {
    @Test
    fun theWindowTakesTheVideosShape() {
        assertEquals(Rational(4, 3), pictureInPictureGeometry(1440, 1080, 0, 0).aspectRatio)
    }

    // The hint follows the window's 16:9 too: none would leave the last video's in place, as
    // Android keeps a hint it is not handed again.
    @Test
    fun withNoSizeYetTheWindowIsSixteenByNine() {
        val geometry = pictureInPictureGeometry(0, 0, 2400, 1080)

        assertEquals(Rational(16, 9), geometry.aspectRatio)
        assertEquals(Rect(240, 0, 2160, 1080), geometry.sourceRectHint)
    }

    // Android refuses a window past 2.39:1 either way: setting it throws.
    @Test
    fun aScopeFilmGetsTheWidestWindowAndroidAllows() {
        assertEquals(Rational(239, 100), pictureInPictureGeometry(1920, 800, 0, 0).aspectRatio)
    }

    @Test
    fun aTallVideoGetsTheTallestWindowAndroidAllows() {
        assertEquals(Rational(100, 239), pictureInPictureGeometry(800, 1920, 0, 0).aspectRatio)
    }

    @Test
    fun theWindowCapDoesNotIncludeBlackBarsInTheTransition() {
        val wide = pictureInPictureGeometry(1800, 600, 1920, 1080)
        val tall = pictureInPictureGeometry(600, 1800, 1080, 1920)

        val wideHint = checkNotNull(wide.sourceRectHint)
        assertTrue(Rect(0, 220, 1920, 860).contains(wideHint))
        assertEquals(Rect(195, 220, 1724, 860), wideHint)
        assertEquals(wide.aspectRatio.toDouble(), wideHint.width().toDouble() / wideHint.height(), 0.01)

        val tallHint = checkNotNull(tall.sourceRectHint)
        assertTrue(Rect(220, 0, 860, 1920).contains(tallHint))
        assertEquals(Rect(220, 195, 860, 1724), tallHint)
        assertEquals(tall.aspectRatio.toDouble(), tallHint.width().toDouble() / tallHint.height(), 0.01)
    }

    // The system grows the window out of this rectangle: the whole view would start it from the
    // black bars.
    @Test
    fun theWindowGrowsFromThePictureBetweenTheBars() {
        // 4:3 on a wide phone: bars left and right.
        assertEquals(Rect(480, 0, 1920, 1080), pictureInPictureGeometry(1440, 1080, 2400, 1080).sourceRectHint)
        // 2:1 on a 4:3 tablet: bars above and below.
        assertEquals(Rect(0, 200, 1600, 1000), pictureInPictureGeometry(2000, 1000, 1600, 1200).sourceRectHint)
    }

    @Test
    fun beforeTheViewIsLaidOutThereIsNoPictureToGrowFrom() {
        assertNull(pictureInPictureGeometry(1440, 1080, 0, 0).sourceRectHint)
    }
}
