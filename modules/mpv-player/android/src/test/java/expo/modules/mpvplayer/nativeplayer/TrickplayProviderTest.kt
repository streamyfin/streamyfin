package expo.modules.mpvplayer.nativeplayer

import android.graphics.Bitmap
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

// The real decoder: the default one takes any bytes for an image.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class TrickplayProviderTest {
    private val server = MockWebServer()
    private val other = MockWebServer()

    /** A sheet of two thumbnails, side by side. */
    private val sheet = ByteArrayOutputStream().also {
        Bitmap.createBitmap(32, 9, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, it)
    }.toByteArray()

    @After
    fun stop() {
        server.shutdown()
        other.shutdown()
    }

    private fun thumbnail() = runBlocking {
        TrickplayProvider(
            TrickplayRecord().apply {
                intervalMs = 10_000.0
                tileCols = 2
                tileRows = 1
                thumbWidth = 16.0
                thumbHeight = 9.0
                sheetUrls = listOf(server.url("/Trickplay/320/0.jpg").toString())
                headers = mapOf("X-Gateway-Token" to "invented")
            }
        ).thumbnail(12.0)
    }

    @Test
    fun aSheetIsAskedForWithTheHeaders() {
        server.enqueue(MockResponse().setBody(Buffer().write(sheet)))
        assertEquals(16, thumbnail()?.width)
        assertEquals("invented", server.takeRequest().getHeader("X-Gateway-Token"))
    }

    @Test
    fun aRedirectToAnotherServerGoesOnWithoutThem() {
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", other.url("/0.jpg").toString()))
        other.enqueue(MockResponse().setBody(Buffer().write(sheet)))
        assertEquals(16, thumbnail()?.width)
        assertNull(other.takeRequest().getHeader("X-Gateway-Token"))
    }

    @Test
    fun aRefusalShowsNothing() {
        server.enqueue(MockResponse().setResponseCode(403).setBody(Buffer().write(sheet)))
        assertNull(thumbnail())
    }
}
