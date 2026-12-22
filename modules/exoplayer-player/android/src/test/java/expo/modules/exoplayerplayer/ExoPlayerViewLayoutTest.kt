package expo.modules.exoplayerplayer

import android.app.Activity
import android.content.Context
import android.graphics.Rect
import android.os.Looper
import android.view.SurfaceView
import android.view.View
import android.view.View.MeasureSpec
import android.view.ViewGroup
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import com.facebook.react.bridge.BridgeReactContext
import expo.modules.core.ModuleRegistry
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.ModulesProvider
import expo.modules.kotlin.modules.Module
import java.lang.ref.WeakReference
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Mounts ExoPlayerView the way React Native does: the parent lays it out once and ignores every
 * later requestLayout(). The surface is sized when the video size arrives, after that one pass,
 * and used to keep the full view size, which stretched every film that is not 16:9.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ExoPlayerViewLayoutTest {
    private class ReactParent(context: Context) : ViewGroup(context) {
        override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) = Unit
        override fun requestLayout() = Unit
    }

    // AppContext only holds it weakly.
    private lateinit var reactContext: BridgeReactContext
    private lateinit var view: ExoPlayerView

    @Before fun mount() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val modules = object : ModulesProvider {
            override fun getModulesMap(): Map<Class<out Module>, String?> = emptyMap()
        }
        reactContext = BridgeReactContext(activity)
        val appContext = AppContext(
            modules,
            ModuleRegistry(emptyList(), emptyList()),
            WeakReference(reactContext),
        )
        view = ExoPlayerView(activity, appContext)
        val parent = ReactParent(activity)
        activity.setContentView(parent)
        parent.addView(view)
        view.measure(
            MeasureSpec.makeMeasureSpec(1920, MeasureSpec.EXACTLY),
            MeasureSpec.makeMeasureSpec(1080, MeasureSpec.EXACTLY),
        )
        view.layout(0, 0, 1920, 1080)
        shadowOf(Looper.getMainLooper()).idle()
    }

    private fun surfaceBoundsFor(width: Int, height: Int): Rect {
        val listener = ExoPlayerView::class.java.getDeclaredField("playerListener")
            .apply { isAccessible = true }
            .get(view) as Player.Listener
        listener.onVideoSizeChanged(VideoSize(width, height))
        return surfaceBounds()
    }

    private fun surfaceBounds(): Rect {
        shadowOf(Looper.getMainLooper()).idle()
        val surface = requireNotNull(findSurface(view))
        return Rect(surface.left, surface.top, surface.right, surface.bottom)
    }

    private fun findSurface(root: View): SurfaceView? = when (root) {
        is SurfaceView -> root
        is ViewGroup -> (0 until root.childCount).firstNotNullOfOrNull { findSurface(root.getChildAt(it)) }
        else -> null
    }

    @Test fun `a film wider than the view keeps its ratio, with bands above and below`() {
        assertEquals(Rect(0, 136, 1920, 944), surfaceBoundsFor(1920, 808))
    }

    @Test fun `a film narrower than the view keeps its ratio, with bands left and right`() {
        assertEquals(Rect(220, 0, 1700, 1080), surfaceBoundsFor(1480, 1080))
    }

    // 1920 / 2.4f is 799.99994: truncated, the scaler squeezed 800 lines into 799.
    @Test fun `a 1920x800 film is shown at its own height`() {
        assertEquals(Rect(0, 140, 1920, 940), surfaceBoundsFor(1920, 800))
    }

    @Test fun `zoom fills the view, then the bands come back, also for the next film`() {
        surfaceBoundsFor(1920, 800)
        view.setZoomedToFill(true)
        assertEquals(Rect(-336, 0, 2256, 1080), surfaceBounds())
        view.setZoomedToFill(false)
        assertEquals(Rect(0, 140, 1920, 940), surfaceBounds())
        assertEquals(Rect(240, 0, 1680, 1080), surfaceBoundsFor(640, 480))
    }
}
