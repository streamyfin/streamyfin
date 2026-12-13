package expo.modules.mpvplayer.cast.target

import android.content.Context
import android.content.ContextWrapper
import android.content.res.Resources
import android.os.Handler
import android.os.Looper
import androidx.mediarouter.media.MediaControlIntent
import androidx.mediarouter.media.MediaRouteDiscoveryRequest
import androidx.mediarouter.media.MediaRouteProvider
import androidx.mediarouter.media.MediaRouteSelector
import androidx.mediarouter.media.MediaRouter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

// Google Play services serves the Cast routes from a provider service that keeps an active scan 30 s from the last
// discovery request that changed, and MediaRouter drops the same request again on its way (androidx mediarouter
// 1.8). Renewed that way, the scan stopped at 30 s all the same: a list left open 100 s had stale routes, and the TV
// tapped there was dropped at once, its session ended 50 ms after it started (bench, 03/12).
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [23])
class ActiveScanRenewalTest {
    /** The unit tests run without the libraries' resources: MediaRouter names its phone route as it starts. */
    private class App(base: Context) : ContextWrapper(base) {
        @Suppress("DEPRECATION")
        private val strings = object : Resources(base.resources.assets, base.resources.displayMetrics, base.resources.configuration) {
            override fun getText(id: Int): CharSequence = runCatching { super.getText(id) }.getOrDefault("Phone")
        }

        override fun getApplicationContext(): Context = this

        override fun getResources(): Resources = strings
    }

    /** Stands in for the Cast provider: what reaches it is what the provider service would hear. */
    private class Provider(context: Context) : MediaRouteProvider(context) {
        val requests = mutableListOf<MediaRouteDiscoveryRequest?>()

        override fun onDiscoveryRequestChanged(request: MediaRouteDiscoveryRequest?) {
            requests += request
        }
    }

    private val main = shadowOf(Looper.getMainLooper())

    @Test
    fun aRenewalReachesTheProviderAsAnActiveScanAgainWithoutStoppingDiscovery() {
        val context = App(RuntimeEnvironment.getApplication())
        val router = MediaRouter.getInstance(context)
        val provider = Provider(context)
        router.addProvider(provider)
        val selector = MediaRouteSelector.Builder().addControlCategory(MediaControlIntent.CATEGORY_REMOTE_PLAYBACK).build()
        val callback = object : MediaRouter.Callback() {}
        router.addCallback(selector, callback, GoogleCastTargetPort.DISCOVERY_FLAGS)
        main.idle()
        assertEquals(true, provider.requests.last()?.isActiveScan)
        provider.requests.clear()

        val handler = Handler(Looper.getMainLooper())
        GoogleCastTargetPort.renewActiveScan(router, selector, callback) { handler.post(it) }
        main.idle()

        assertTrue("no discovery request reached the provider", provider.requests.isNotEmpty())
        assertEquals(true, provider.requests.last()?.isActiveScan)
        // The routes stay: discovery is never stopped on the way.
        assertTrue(provider.requests.none { it == null })
        router.removeCallback(callback)
        router.removeProvider(provider)
    }
}
