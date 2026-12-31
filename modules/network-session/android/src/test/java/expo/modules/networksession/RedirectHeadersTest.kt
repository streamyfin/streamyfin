package expo.modules.networksession

import java.net.InetAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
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
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Two local servers: the user's, and the one a redirect leads to. */
class RedirectHeadersTest {
  private val server = MockWebServer()
  private val other = MockWebServer()
  private val client = OkHttpClient.Builder().addNetworkInterceptor(RedirectHeaders()).build()

  @Before
  fun start() {
    server.start(InetAddress.getByName("127.0.0.1"), 0)
    other.start(InetAddress.getByName("127.0.0.1"), 0)
  }

  @After
  fun stop() {
    server.shutdown()
    other.shutdown()
  }

  private fun request(url: String) = Request.Builder()
    .url(url)
    .header("X-Gateway-Token", "invented")
    .header("X-Emby-Token", "invented")
    .header("User-Agent", "invented")
    .header("Accept", "application/json")
    .header("Range", "bytes=5-")
    .build()

  private fun redirectTo(url: String) = MockResponse().setResponseCode(302).setHeader("Location", url)

  private fun MockWebServer.next(): RecordedRequest = checkNotNull(takeRequest(5, TimeUnit.SECONDS))

  @Test
  fun anotherServerGetsTheRequestWithoutTheAppsHeaders() {
    server.enqueue(redirectTo("http://127.0.0.1:${other.port}/there"))
    other.enqueue(MockResponse().setBody("there"))

    val body = client.newCall(request("http://127.0.0.1:${server.port}/here")).execute().use { it.body!!.string() }

    assertEquals("there", body)
    assertEquals("invented", server.next().getHeader("X-Gateway-Token"))
    val redirected = other.next()
    assertNull(redirected.getHeader("X-Gateway-Token"))
    assertNull(redirected.getHeader("X-Emby-Token"))
    assertFalse(redirected.getHeader("User-Agent") == "invented")
    // What the answer depends on, and tells nothing about the user.
    assertEquals("application/json", redirected.getHeader("Accept"))
    assertEquals("bytes=5-", redirected.getHeader("Range"))
  }

  /** A Host the user set names their own server: the other one would look for it among its sites. */
  @Test
  fun anotherServerIsAskedByItsOwnName() {
    server.enqueue(redirectTo("http://127.0.0.1:${other.port}/there"))
    other.enqueue(MockResponse())
    val named = request("http://127.0.0.1:${server.port}/here").newBuilder().header("Host", "jf.internal").build()

    client.newCall(named).execute().close()

    assertEquals("jf.internal", server.next().getHeader("Host"))
    assertEquals("127.0.0.1:${other.port}", other.next().getHeader("Host"))
  }

  @Test
  fun aFormSentOnToAnotherServerArrivesWhole() {
    server.enqueue(redirectTo("http://127.0.0.1:${other.port}/there").setResponseCode(307))
    other.enqueue(MockResponse())
    val form = request("http://127.0.0.1:${server.port}/here").newBuilder()
      .header("Content-Length", "7")
      .post("a=1&b=2".toRequestBody())
      .build()

    client.newCall(form).execute().close()

    val redirected = other.next()
    assertEquals("a=1&b=2", redirected.body.readUtf8())
    assertNull(redirected.getHeader("X-Gateway-Token"))
  }

  @Test
  fun anotherNameForTheSameMachineIsAnotherServer() {
    server.enqueue(redirectTo("http://localhost:${server.port}/there"))
    server.enqueue(MockResponse())

    client.newCall(request("http://127.0.0.1:${server.port}/here")).execute().close()

    assertEquals("invented", server.next().getHeader("X-Gateway-Token"))
    assertNull(server.next().getHeader("X-Gateway-Token"))
  }

  @Test
  fun theSameServerKeepsThem() {
    server.enqueue(redirectTo("/there"))
    server.enqueue(MockResponse())

    client.newCall(request("http://127.0.0.1:${server.port}/here")).execute().close()

    server.next()
    assertEquals("invented", server.next().getHeader("X-Gateway-Token"))
  }

  @Test
  fun theHttpsSideOfTheServerKeepsThem() {
    val certificate = HeldCertificate.Builder().addSubjectAlternativeName("jf.example").build()
    val trust = HandshakeCertificates.Builder().addTrustedCertificate(certificate.certificate).build()
    server.useHttps(HandshakeCertificates.Builder().heldCertificate(certificate).build().sslSocketFactory(), true)
    server.enqueue(redirectTo("https://jf.example/there"))
    server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.UPGRADE_TO_SSL_AT_END).clearHeaders())
    server.enqueue(MockResponse().setBody("there"))
    // As a proxy, the server stands for jf.example on the usual ports.
    val proxied = client.newBuilder()
      .proxy(server.toProxyAddress())
      .sslSocketFactory(trust.sslSocketFactory(), trust.trustManager)
      .build()

    val body = proxied.newCall(request("http://jf.example/here")).execute().use { it.body!!.string() }

    assertEquals("there", body)
    server.next()
    assertEquals("CONNECT", server.next().method)
    assertEquals("invented", server.next().getHeader("X-Gateway-Token"))
  }

  /** The status the socket was opened or refused with. */
  private fun openSocket(url: String): Int? {
    val sockets = OkHttpClient.Builder()
      .followRedirects(false)
      .followSslRedirects(false)
      .addInterceptor(ScopedRedirects())
      .build()
    val answered = CountDownLatch(1)
    var status: Int? = null
    val socket = sockets.newWebSocket(
      request(url),
      object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
          status = response.code
          answered.countDown()
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
          status = response?.code
          answered.countDown()
        }
      }
    )
    assertTrue(answered.await(5, TimeUnit.SECONDS))
    // Read first: cancelling an open socket reports a failure, which clears it.
    val answer = status
    socket.cancel()
    return answer
  }

  @Test
  fun aSocketFollowsARedirectOfItsOwnServer() {
    server.enqueue(redirectTo("/there"))
    server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {}))

    assertEquals(101, openSocket("ws://127.0.0.1:${server.port}/socket"))

    server.next()
    val followed = server.next()
    assertEquals("/there", followed.path)
    assertEquals("invented", followed.getHeader("X-Gateway-Token"))
  }

  @Test
  fun aSocketGoesNowhereElse() {
    server.enqueue(redirectTo("http://127.0.0.1:${other.port}/there"))

    assertEquals(302, openSocket("ws://127.0.0.1:${server.port}/socket"))

    assertEquals(0, other.requestCount)
  }

  @Test
  fun aSocketGivesUpOnARedirectThatNeverEnds() {
    repeat(30) { server.enqueue(redirectTo("/again")) }

    assertEquals(302, openSocket("ws://127.0.0.1:${server.port}/socket"))

    assertTrue(server.requestCount <= 21)
  }
}
