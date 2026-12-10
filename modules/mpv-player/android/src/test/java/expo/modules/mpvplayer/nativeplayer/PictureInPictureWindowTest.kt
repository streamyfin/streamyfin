package expo.modules.mpvplayer.nativeplayer

import android.app.Activity
import android.app.PictureInPictureParams
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Rect
import android.util.Rational
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import expo.modules.kotlin.Promise
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The picture in picture window on a phone. The JS player shapes it after the video; the native
 * player always asked for 16:9, so a 4:3 episode or a scope film sat in black bars.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PictureInPictureWindowTest {
    /** Keeps the params the player hands the activity: the shadow does not. */
    class RecordingActivity : ComponentActivity() {
        val params = mutableListOf<PictureInPictureParams>()

        override fun setPictureInPictureParams(params: PictureInPictureParams) {
            this.params += params
            super.setPictureInPictureParams(params)
        }

        /** The system merges each set into the last, a field left unset keeps its value. */
        val aspectRatio: Rational? get() = params.mapNotNull { it.aspectRatio }.lastOrNull()

        val sourceRectHint: Rect? get() = params.mapNotNull { it.sourceRectHint }.lastOrNull()
    }

    private val promise = object : Promise {
        override fun resolve(value: Any?) {}
        override fun reject(code: String?, message: String?, cause: Throwable?) {}
    }

    private val sessions = mutableListOf<NativePlayerSession>()

    @Before
    fun holdTheFrames() {
        PlayerTestLooper.holdFrames()
    }

    // The renderer token is process-wide and released from the main looper: a test that left it
    // held would keep the next test's engine from ever starting.
    @After
    fun releaseTheRenderer() {
        sessions.forEach { it.teardownImmediately() }
        PlayerTestLooper.run()
        PlayerTestLooper.releaseFrames()
    }

    private fun config(
        videoWidth: Int?,
        videoHeight: Int?,
        url: String = "http://127.0.0.1:9/Videos/item/stream.mkv",
    ) = PlayerPresentConfigRecord().apply {
        // ExoPlayer: mpv's native library does not load on the JVM.
        engine = "exoplayer"
        // Nothing listens on the discard port: the load never gets media, which these tests do not need.
        stream = StreamConfigRecord().apply {
            this.url = url
            this.videoWidth = videoWidth
            this.videoHeight = videoHeight
        }
        metadata = MetadataRecord().apply { itemId = "episode" }
    }

    private fun present(videoWidth: Int?, videoHeight: Int?): Pair<NativePlayerSession, RecordingActivity> {
        val activity = Robolectric.buildActivity(RecordingActivity::class.java).setup().get()
        shadowOf(activity.packageManager).setSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE, true)
        val session = NativePlayerSession(emit = { _, _ -> }, onTornDown = {}, presenterProvider = { activity })
        sessions += session
        session.present(config(videoWidth, videoHeight), promise)
        PlayerTestLooper.run()
        return session to activity
    }

    /** The player's own view: the parent of its video surface. */
    private fun playerView(activity: Activity): View {
        fun surface(view: View): SurfaceView? = when (view) {
            is SurfaceView -> view
            is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { surface(view.getChildAt(it)) }
            else -> null
        }
        return surface(activity.window.decorView)!!.parent as View
    }

    /** Where a 16:9 picture sits in the player's view at this size, in window coordinates. */
    private fun pictureIn(view: View, width: Int, height: Int): Rect {
        val hint = pictureInPictureGeometry(1920, 1080, width, height).sourceRectHint!!
        val origin = IntArray(2).also { view.getLocationInWindow(it) }
        hint.offset(origin[0], origin[1])
        return hint
    }

    @Test
    fun theWindowTakesTheShapeOfTheVideo() {
        val (_, activity) = present(videoWidth = 1440, videoHeight = 1080)

        assertEquals(Rational(4, 3), activity.aspectRatio)
    }

    // The media source does not always carry the size; the decoder reports it once it plays.
    @Test
    fun theWindowFollowsASizeOnlyTheDecoderKnows() {
        val (session, activity) = present(videoWidth = null, videoHeight = null)

        session.viewModel.onVideoDimensionsChanged(1440, 1080)

        assertEquals(Rational(4, 3), activity.aspectRatio)
    }

    // A rotation lays the player out again once the video's size is known: the window grew out of
    // where the picture was before it.
    @Test
    fun theWindowGrowsFromThePictureAfterARotation() {
        val (_, activity) = present(videoWidth = 1920, videoHeight = 1080)
        val view = playerView(activity)

        view.layout(0, 0, 1080, 1920)

        assertEquals(pictureIn(view, 1080, 1920), activity.sourceRectHint)
    }

    @Test
    fun aZoomedPictureSuppliesAViewportCropWithTheWindowShape() {
        val (session, activity) = present(videoWidth = 1800, videoHeight = 600)
        val view = playerView(activity)
        view.layout(0, 0, 1920, 1080)
        val fittedHint = activity.sourceRectHint

        session.viewModel.toggleZoomToFill()

        val origin = IntArray(2).also { view.getLocationInWindow(it) }
        val viewport = Rect(0, 0, 1920, 1080).apply { offset(origin[0], origin[1]) }
        val hint = checkNotNull(activity.sourceRectHint)
        val aspectRatio = checkNotNull(activity.aspectRatio)
        assertTrue(viewport.contains(hint))
        assertTrue(hint.height() > checkNotNull(fittedHint).height())
        assertEquals(Rect(0, 138, 1920, 941).apply { offset(origin[0], origin[1]) }, hint)
        assertEquals(aspectRatio.toDouble(), hint.width().toDouble() / hint.height(), 0.01)
    }

    // In the window the player is laid out at the window's size: a hint taken from that layout
    // would grow the next window out of a thumbnail.
    @Test
    fun aLayoutInTheWindowLeavesItsHintAlone() {
        val (_, activity) = present(videoWidth = 1920, videoHeight = 1080)
        val view = playerView(activity)
        view.layout(0, 0, 1080, 1920)
        activity.enterPictureInPictureMode(PictureInPictureParams.Builder().build())
        val sets = activity.params.size

        view.layout(0, 0, 320, 180)

        assertEquals(sets, activity.params.size)
    }

    // The window's play button sets its buttons again while the player is laid out at the
    // window's size: no hint comes from that layout, the last one handed over is full screen's.
    @Test
    fun aPlayButtonInTheWindowLeavesItsHintAlone() {
        val (_, activity) = present(videoWidth = 1920, videoHeight = 1080)
        val view = playerView(activity)
        view.layout(0, 0, 1080, 1920)
        activity.enterPictureInPictureMode(PictureInPictureParams.Builder().build())
        view.layout(0, 0, 320, 180)
        val sets = activity.params.size

        activity.sendBroadcast(Intent(PiPActions.ACTION_PIP_PLAY_PAUSE).setPackage(activity.packageName))
        PlayerTestLooper.run()

        assertTrue(activity.params.size > sets)
        assertEquals(pictureIn(view, 1080, 1920), activity.sourceRectHint)
    }

    // An audio or subtitle change loads the same stream again, without a size when its media
    // source had none. The engine skips a load of the stream it already plays, so no size comes
    // back from the decoder: the window went back to 16:9.
    @Test
    fun theWindowKeepsTheDecodersShapeWhenTheSameStreamLoadsAgain() {
        val (session, activity) = present(videoWidth = null, videoHeight = null)
        session.viewModel.onVideoDimensionsChanged(1440, 1080)

        session.load(config(videoWidth = null, videoHeight = null))
        PlayerTestLooper.run()

        assertEquals(Rational(4, 3), activity.aspectRatio)
    }

    // The media source carries the stored size, 1440x1080 for an anamorphic file shown at 16:9.
    // Loaded again with it, the same stream got no size back from the decoder: the window went 4:3.
    @Test
    fun theDecodersShapeWinsOverTheStoredSizeWhenTheSameStreamLoadsAgain() {
        val (session, activity) = present(videoWidth = 1440, videoHeight = 1080)
        session.viewModel.onVideoDimensionsChanged(1920, 1080)

        session.load(config(videoWidth = 1440, videoHeight = 1080))
        PlayerTestLooper.run()

        assertEquals(Rational(16, 9), activity.aspectRatio)
    }

    // Another stream with no size in its media source: the window falls back to 16:9, and so
    // must the hint, or the window would grow out of where the last video was.
    @Test
    fun anotherStreamWithNoSizeDropsTheHintOfTheLastOne() {
        val (session, activity) = present(videoWidth = 1440, videoHeight = 1080)
        val view = playerView(activity)
        view.layout(0, 0, 2400, 1080)

        session.load(config(videoWidth = null, videoHeight = null, url = "http://127.0.0.1:9/Videos/other/stream.mkv"))
        PlayerTestLooper.run()

        // The frames that ran laid the view out again at its own size.
        assertEquals(pictureIn(view, view.width, view.height), activity.sourceRectHint)
    }

    @Test
    fun anotherStreamDropsTheShapeOfTheLastOne() {
        val (session, activity) = present(videoWidth = null, videoHeight = null)
        session.viewModel.onVideoDimensionsChanged(1440, 1080)

        session.load(config(videoWidth = null, videoHeight = null, url = "http://127.0.0.1:9/Videos/other/stream.mkv"))
        PlayerTestLooper.run()

        assertEquals(Rational(16, 9), activity.aspectRatio)
    }
}
