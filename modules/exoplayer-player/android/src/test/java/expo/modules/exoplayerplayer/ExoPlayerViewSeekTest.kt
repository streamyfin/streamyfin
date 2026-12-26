package expo.modules.exoplayerplayer

import android.app.Activity
import androidx.media3.exoplayer.ExoPlayer
import com.facebook.react.bridge.BridgeReactContext
import com.facebook.react.bridge.NativeModule
import com.facebook.react.uimanager.ThemedReactContext
import expo.modules.core.ModuleRegistry
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.ModulesProvider
import expo.modules.kotlin.modules.Module
import java.lang.ref.WeakReference
import java.lang.reflect.Proxy
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The page used to seek to the resume position once the tracks were in, and the view dropped the
 * first seek near it. The page no longer does, so the first seek there is the viewer's.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ExoPlayerViewSeekTest {
    // AppContext only holds it weakly.
    private lateinit var reactContext: BridgeReactContext
    private lateinit var view: ExoPlayerView

    @Before fun mount() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        val modules = object : ModulesProvider {
            override fun getModulesMap(): Map<Class<out Module>, String?> = emptyMap()
        }
        // The load sends events: they look for the Expo module here, find none and stop.
        reactContext = object : BridgeReactContext(activity) {
            override fun isBridgeless() = true
            override fun getNativeModules() = emptyList<NativeModule>()
        }
        val appContext = AppContext(
            modules,
            ModuleRegistry(emptyList(), emptyList()),
            WeakReference(reactContext),
        )
        view = ExoPlayerView(ThemedReactContext(reactContext, activity, null, -1), appContext)
    }

    private val seeks = mutableListOf<Long>()

    /** Stands in for the player the load made, and keeps the seeks it gets. */
    private fun recordSeeks() {
        val recorder = Proxy.newProxyInstance(
            ExoPlayer::class.java.classLoader,
            arrayOf(ExoPlayer::class.java),
        ) { _, method, args ->
            if (method.name == "seekTo" && args.size == 1) seeks += args[0] as Long
            null
        }
        ExoPlayerView::class.java.getDeclaredField("player").apply { isAccessible = true }.run {
            (get(view) as ExoPlayer?)?.release()
            set(view, recorder)
        }
    }

    @Test fun `skips back to the resume position`() {
        view.loadVideo(VideoLoadConfig(url = "https://server.invalid/film", startPosition = 600.0))
        recordSeeks()

        view.seekTo(600.0)

        assertEquals(listOf(600_000L), seeks)
    }
}
