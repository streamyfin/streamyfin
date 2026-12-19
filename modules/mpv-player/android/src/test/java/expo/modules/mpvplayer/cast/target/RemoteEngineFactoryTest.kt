package expo.modules.mpvplayer.cast.target

import android.content.Context
import androidx.activity.ComponentActivity
import expo.modules.mpvplayer.cast.receiver.ReceiverServer
import org.junit.Assert.assertSame
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner

// The holder of the remote engine lives as long as the process: the factory it keeps must hold the application's
// context, never the React context it was wired from, which a reload of the JS replaces.
@RunWith(RobolectricTestRunner::class)
class RemoteEngineFactoryTest {
    @Test
    fun theRealEngineIsMadeOverTheApplicationContext() {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        var seen: Context? = null
        val factory = RemoteTargets.castEngineFactory(activity) { context, _ ->
            seen = context
            null
        }

        factory(ReceiverServer("https://jellyfin.example.test", "tok-123", "user-1"))

        assertSame(activity.applicationContext, seen)
    }
}
