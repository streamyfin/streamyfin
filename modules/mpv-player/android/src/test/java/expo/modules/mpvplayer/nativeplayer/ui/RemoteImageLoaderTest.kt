package expo.modules.mpvplayer.nativeplayer.ui

import android.graphics.Bitmap
import java.io.ByteArrayOutputStream
import java.io.File
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

// An artwork seen online is still there once the app starts again with no network. The real decoder: the default one
// takes any bytes for an image.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RemoteImageLoaderTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val server = MockWebServer()
    private val dir by lazy { File(folder.root, "images") }
    private val url by lazy { server.url("/Items/1/Images/Primary").toString() }

    private val png = ByteArrayOutputStream().also {
        Bitmap.createBitmap(3, 2, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, it)
    }.toByteArray()

    @After
    fun stop() = server.shutdown()

    /** The app started again: nothing in memory, the same folder. */
    private fun started() = RemoteImageLoader(RemoteImageDiskCache(dir, 1_000_000))

    private fun load(loader: RemoteImageLoader = started(), headers: Map<String, String>? = null) =
        runBlocking { loader.load(url, headers) }

    private fun answer(code: Int, body: ByteArray) =
        server.enqueue(MockResponse().setResponseCode(code).setBody(Buffer().write(body)))

    @Test
    fun anArtworkSeenOnlineShowsWithNoNetwork() {
        answer(200, png)
        assertEquals(3, load()?.width)
        server.shutdown()
        assertEquals(3, load()?.width)
    }

    @Test
    fun aRefusalIsNeverKept() {
        answer(403, png)
        assertNull(load())
        assertEquals(0, dir.listFiles().orEmpty().size)
        answer(200, png)
        assertNotNull(load())
    }

    @Test
    fun whatIsNoImageIsNeverKept() {
        answer(200, "<html>sign in</html>".toByteArray())
        assertNull(load())
        assertEquals(0, dir.listFiles().orEmpty().size)
    }

    @Test
    fun aDamagedFileIsAskedForAgain() {
        answer(200, png)
        load()
        dir.listFiles().orEmpty().forEach { it.writeBytes(it.readBytes().copyOf(20)) }
        answer(200, png)
        assertEquals(3, load()?.width)
        assertEquals(2, server.requestCount)
        server.shutdown()
        assertEquals(3, load()?.width)
    }

    // A download is on the phone already.
    @Test
    fun aDownloadedImageIsNotCopied() {
        val file = File(folder.root, "poster.png").apply { writeBytes(png) }
        assertEquals(3, runBlocking { started().load("file://${file.absolutePath}", null) }?.width)
        assertEquals(0, dir.listFiles().orEmpty().size)
    }

    @Test
    fun anArtworkIsAskedForWithTheHeadersOfItsServerOnly() {
        val other = MockWebServer()
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", other.url("/poster").toString()))
        other.enqueue(MockResponse().setBody(Buffer().write(png)))
        assertEquals(3, load(headers = mapOf("X-Gateway-Token" to "invented"))?.width)
        assertEquals("invented", server.takeRequest().getHeader("X-Gateway-Token"))
        assertNull(other.takeRequest().getHeader("X-Gateway-Token"))
        other.shutdown()
    }
}
