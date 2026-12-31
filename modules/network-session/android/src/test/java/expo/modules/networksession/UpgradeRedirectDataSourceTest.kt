package expo.modules.networksession

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.PlaybackException
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import java.io.InterruptedIOException
import java.net.InetAddress
import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import okhttp3.OkHttp
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Drives UpgradeRedirectDataSource through its own client against two local servers: the
 * Jellyfin stand-in over http on 127.0.0.1, and a CDN over https on localhost, another host.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class UpgradeRedirectDataSourceTest {
    private val server = MockWebServer()
    private val cdn = MockWebServer()
    private val headers = mapOf("Authorization" to "MediaBrowser Token=\"secret\"", "X-Proxy-Key" to "proxy-secret")
    private lateinit var client: OkHttpClient
    private lateinit var streamUrl: String

    @Before fun start() {
        val certificate = HeldCertificate.Builder().addSubjectAlternativeName("localhost").build()
        cdn.useHttps(HandshakeCertificates.Builder().heldCertificate(certificate).build().sslSocketFactory(), false)
        val trust = HandshakeCertificates.Builder().addTrustedCertificate(certificate.certificate).build()
        client = UpgradeRedirectDataSource.client.newBuilder()
            .sslSocketFactory(trust.sslSocketFactory(), trust.trustManager)
            .build()
        server.start(InetAddress.getByName("127.0.0.1"), 0)
        cdn.start(InetAddress.getByName("localhost"), 0)
        streamUrl = "http://127.0.0.1:${server.port}/Videos/abc/stream?static=true"
    }

    @After fun stop() {
        server.shutdown()
        cdn.shutdown()
    }

    private fun cdnUrl(path: String) = "https://localhost:${cdn.port}$path"

    private fun source(headers: Map<String, String> = this.headers) =
        UpgradeRedirectDataSource.Factory(headers, streamUrl, client).createDataSource()

    /** Opens [url] as the player does, reads it through and returns the address it reports. */
    private fun load(url: String, headers: Map<String, String> = this.headers): String? {
        val source = source(headers)
        try {
            source.open(DataSpec(Uri.parse(url)))
            val buffer = ByteArray(1024)
            while (source.read(buffer, 0, buffer.size) != C.RESULT_END_OF_INPUT) Unit
            return source.uri?.toString()
        } finally {
            source.close()
        }
    }

    private fun MockWebServer.next(): RecordedRequest = checkNotNull(takeRequest(5, TimeUnit.SECONDS))

    private fun RecordedRequest.carriesHeaders() =
        getHeader("Authorization") != null || getHeader("X-Proxy-Key") != null

    @Test fun theStreamsHostGetsTheHeaders() {
        server.enqueue(MockResponse().setBody("media"))
        load(streamUrl)
        val request = server.next()
        assertEquals("MediaBrowser Token=\"secret\"", request.getHeader("Authorization"))
        assertEquals("proxy-secret", request.getHeader("X-Proxy-Key"))
    }

    @Test fun anUpgradeToTheCdnIsFollowedWithoutTheHeaders() {
        server.enqueue(MockResponse().setResponseCode(307).setHeader("Location", cdnUrl("/hls/master.m3u8")))
        cdn.enqueue(MockResponse().setBody("#EXTM3U"))
        assertEquals(cdnUrl("/hls/master.m3u8"), load(streamUrl))
        assertTrue(server.next().carriesHeaders())
        assertFalse(cdn.next().carriesHeaders())
    }

    @Test fun anHlsChildOnTheCdnGetsNoHeaders() {
        // Media3 resolves child playlists and segments against the address the source reports.
        cdn.enqueue(MockResponse().setBody("#EXTM3U"))
        cdn.enqueue(MockResponse().setBody("segment"))
        load(cdnUrl("/hls/main.m3u8"))
        load(cdnUrl("/hls/main/0.ts"))
        assertFalse(cdn.next().carriesHeaders())
        assertFalse(cdn.next().carriesHeaders())
    }

    @Test fun aDowngradeFailsWithTheRedirect() {
        cdn.enqueue(MockResponse().setResponseCode(307).setHeader("Location", streamUrl))
        val error = assertThrows(HttpDataSource.InvalidResponseCodeException::class.java) { load(cdnUrl("/x")) }
        assertEquals(307, error.responseCode)
        assertEquals(0, server.requestCount)
    }

    @Test fun aFailedHopKeepsTheRedirectThatLedToIt() {
        server.enqueue(MockResponse().setResponseCode(307).setHeader("Location", cdnUrl("/gone")))
        cdn.enqueue(MockResponse().setResponseCode(404))
        val error = assertThrows(HttpDataSource.InvalidResponseCodeException::class.java) { load(streamUrl) }
        assertEquals(404, error.responseCode)
        assertEquals(307, (error.suppressed.single() as HttpDataSource.InvalidResponseCodeException).responseCode)
    }

    @Test fun aRedirectToAnotherServerIsFollowedWithoutTheHeaders() {
        val other = MockWebServer()
        other.start(InetAddress.getByName("127.0.0.1"), 0)
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", other.url("/v").toString()))
        other.enqueue(MockResponse().setBody("media"))
        assertEquals(other.url("/v").toString(), load(streamUrl))
        assertTrue(server.next().carriesHeaders())
        val redirected = other.next()
        assertFalse(redirected.carriesHeaders())
        // The player reads the bytes as they are: a compressed answer would be no media.
        assertEquals("identity", redirected.getHeader("Accept-Encoding"))
        other.shutdown()
    }

    @Test fun aRedirectOfTheStreamsServerKeepsTheHeaders() {
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", "/there"))
        server.enqueue(MockResponse().setBody("media"))
        load(streamUrl)
        server.next()
        assertEquals("proxy-secret", server.next().getHeader("X-Proxy-Key"))
    }

    @Test fun aHeaderOfThePlayerIsNotSentTwice() {
        server.enqueue(MockResponse().setBody("media"))
        load(streamUrl, mapOf("accept-encoding" to "gzip"))
        assertEquals(listOf("identity"), server.next().headers.values("Accept-Encoding"))
    }

    @Test fun theUserAgentTheUserChoseIsTheOneSent() {
        repeat(2) { server.enqueue(MockResponse().setBody("media")) }
        load(streamUrl, mapOf("user-agent" to "Chosen/1.0"))
        assertEquals(listOf("Chosen/1.0"), server.next().headers.values("User-Agent"))
        load(streamUrl)
        assertEquals("okhttp/${OkHttp.VERSION}", server.next().getHeader("User-Agent"))
    }

    @Test fun aHeaderValueOutsideAsciiArrivesWhole() {
        server.enqueue(MockResponse().setBody("media"))
        load(streamUrl, mapOf("X-Proxy-Key" to "clé"))
        assertEquals("clé", server.next().getHeader("X-Proxy-Key"))
    }

    @Test fun aServerThatDoesNotAnswerIsATimeout() {
        client = client.newBuilder().readTimeout(200, TimeUnit.MILLISECONDS).build()
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        val error = assertThrows(HttpDataSource.HttpDataSourceException::class.java) { load(streamUrl) }
        assertEquals(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT, error.reason)
    }

    @Test fun aLoadHeldBackSharesItsConnectionWithNoOther() {
        repeat(2) { cdn.enqueue(MockResponse().setBody("media")) }
        val held = source()
        held.open(DataSpec(Uri.parse(cdnUrl("/video"))))
        load(cdnUrl("/audio"))
        held.close()
        // Its place on its connection: the first each time.
        assertEquals(listOf(0, 0), List(2) { cdn.next().sequenceNumber })
    }

    /** The source of a player whose read timeout the held answers outlast. */
    private fun impatientSource(): DataSource {
        client = client.newBuilder().readTimeout(300, TimeUnit.MILLISECONDS).build()
        return source()
    }

    private fun DataSource.openAt(position: Long) {
        open(DataSpec.Builder().setUri(streamUrl).setPosition(position).build())
        close()
    }

    /** Asks for [position] while the server holds its answers; the requests that made. */
    private fun DataSource.requestsHeldAt(position: Long): Int {
        val before = server.requestCount
        repeat(2) { server.enqueue(MockResponse().setHeadersDelay(1, TimeUnit.SECONDS)) }
        val error = assertThrows(HttpDataSource.HttpDataSourceException::class.java) { openAt(position) }
        assertTrue(error.cause is SocketTimeoutException)
        close()
        return server.requestCount - before
    }

    @Test fun aSlowAnswerInAnOpenFileIsAskedForOnceMore() {
        server.enqueue(MockResponse().setBody("media"))
        val source = impatientSource()
        source.openAt(0)
        assertEquals(2, source.requestsHeldAt(1_000))
        server.next()
        assertEquals(List(2) { "bytes=1000-" }, List(2) { server.next().getHeader("Range") })
    }

    @Test fun theStartOfAnOpenFileIsAskedForOnceMoreToo() {
        server.enqueue(MockResponse().setBody("media"))
        val source = impatientSource()
        source.openAt(0)
        assertEquals(2, source.requestsHeldAt(0))
    }

    @Test fun aFileThatNeverOpenedIsLeftToThePlayer() {
        assertEquals(1, impatientSource().requestsHeldAt(0))
    }

    @Test fun aServerThatStaysSilentIsNotAskedTwiceEachTime() {
        server.enqueue(MockResponse().setBody("media"))
        val source = impatientSource()
        source.openAt(0)
        assertEquals(2, source.requestsHeldAt(1_000))
        assertEquals(1, source.requestsHeldAt(500))
    }

    @Test fun aCancelledLoadIsNotAskedForAgain() {
        server.enqueue(MockResponse().setBody("media"))
        val source = source()
        source.openAt(0)
        server.next()
        repeat(2) { server.enqueue(MockResponse().setHeadersDelay(1, TimeUnit.SECONDS)) }
        // Media3 interrupts the thread of a load it cancels, which the next seek waits for.
        val load = Thread.currentThread()
        val cancel = thread {
            server.next()
            load.interrupt()
        }
        val error = assertThrows(HttpDataSource.HttpDataSourceException::class.java) { source.openAt(1_000) }
        cancel.join()
        assertTrue(error.cause is InterruptedIOException)
        assertNull(server.takeRequest(500, TimeUnit.MILLISECONDS))
    }
}
