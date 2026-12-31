package expo.modules.networksession

import java.io.IOException
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketAddress
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.URL
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import javax.net.SocketFactory
import okhttp3.Call
import okhttp3.Credentials
import okhttp3.EventListener
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import okio.Buffer
import okio.GzipSink
import okio.buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** The player asks the relay; behind it, the user's server and the one a redirect or a playlist leads to. */
class HeaderRelayTest {
  private val server = MockWebServer()
  private val other = MockWebServer()
  private val canceled = CountDownLatch(1)
  private val upstream = OkHttpClient.Builder()
    .addNetworkInterceptor(RedirectHeaders())
    .eventListener(object : EventListener() {
      override fun canceled(call: Call) = canceled.countDown()
    })
    .build()
  // What the player does with an address: no header of the user's, whatever it asks for.
  private val player = OkHttpClient.Builder().retryOnConnectionFailure(false).build()
  private lateinit var relay: HeaderRelay

  @Before
  fun start() {
    server.start(InetAddress.getByName("127.0.0.1"), 0)
    other.start(InetAddress.getByName("127.0.0.1"), 0)
    relay = relayWith(mapOf("X-Gateway-Token" to "invented"))
  }

  @After
  fun stop() {
    relay.close()
    server.shutdown()
    other.shutdown()
  }

  private fun relayWith(headers: Map<String, String>) = HeaderRelay(onServer(STREAM), headers, upstream)

  private fun onServer(path: String) = "http://127.0.0.1:${server.port}$path"

  private fun onOther(path: String) = "http://127.0.0.1:${other.port}$path"

  private fun ask(address: String, vararg headers: Pair<String, String>): Response =
    player.newCall(Request.Builder().url(address).apply { headers.forEach { header(it.first, it.second) } }.build())
      .execute()

  private fun text(address: String) = ask(address).use { it.body!!.string() }

  private fun redirectTo(url: String) = MockResponse().setResponseCode(302).setHeader("Location", url)

  private fun playlist(vararg lines: String) = MockResponse()
    .setHeader("Content-Type", "application/vnd.apple.mpegurl")
    .setBody((listOf("#EXTM3U") + lines).joinToString("\n"))

  private fun MockWebServer.next(): RecordedRequest = checkNotNull(takeRequest(5, TimeUnit.SECONDS))

  private fun RecordedRequest.token() = getHeader("X-Gateway-Token")

  @Test
  fun theServerGetsTheHeaders() {
    server.enqueue(MockResponse().setBody("film"))

    assertEquals("film", text(relay.address(onServer(STREAM))))

    val asked = server.next()
    assertEquals(STREAM, asked.path)
    assertEquals("invented", asked.token())
  }

  @Test
  fun aRedirectToAnotherServerIsFollowed() {
    server.enqueue(redirectTo(onOther("/there")))
    other.enqueue(MockResponse().setBody("film"))

    assertEquals("film", text(relay.address(onServer(STREAM))))

    assertEquals("invented", server.next().token())
    assertNull(other.next().token())
  }

  @Test
  fun aRedirectOnTheSameServerIsFollowed() {
    server.enqueue(redirectTo("/there"))
    server.enqueue(MockResponse().setBody("film"))

    assertEquals("film", text(relay.address(onServer(STREAM))))

    server.next()
    assertEquals("invented", server.next().token())
  }

  @Test
  fun anAddressOfAnotherServerIsServed() {
    other.enqueue(MockResponse().setBody("subtitle"))

    assertEquals("subtitle", text(relay.address(onOther("/sub.srt"))))

    assertNull(other.next().token())
  }

  @Test
  fun aSeekGetsThePartItAskedFor() {
    server.enqueue(
      MockResponse().setResponseCode(206)
        .setHeader("Content-Range", "bytes 5-8/9")
        .setHeader("Accept-Ranges", "bytes")
        .setHeader("Content-Type", "video/x-matroska")
        .setBody("film")
    )

    ask(relay.address(onServer(STREAM)), "Range" to "bytes=5-").use {
      assertEquals(206, it.code)
      assertEquals("bytes 5-8/9", it.header("Content-Range"))
      assertEquals("bytes", it.header("Accept-Ranges"))
      assertEquals("video/x-matroska", it.header("Content-Type"))
      assertEquals("4", it.header("Content-Length"))
      assertEquals("film", it.body!!.string())
    }
    assertEquals("bytes=5-", server.next().getHeader("Range"))
  }

  @Test
  fun aRefusalStaysARefusal() {
    server.enqueue(MockResponse().setResponseCode(403).setBody("no"))

    ask(relay.address(onServer(STREAM))).use { assertEquals(403, it.code) }
  }

  @Test
  fun aHeadIsAnsweredWithoutABody() {
    server.enqueue(MockResponse().setHeader("Content-Length", "9"))

    val connection = URL(relay.address(onServer(STREAM))).openConnection() as HttpURLConnection
    connection.requestMethod = "HEAD"
    assertEquals(200, connection.responseCode)
    assertEquals("9", connection.getHeaderField("Content-Length"))
    connection.disconnect()

    assertEquals("HEAD", server.next().method)
  }

  @Test
  fun aLiveStreamOfNoKnownLengthArrivesWhole() {
    server.enqueue(MockResponse().setChunkedBody("x".repeat(200_000), 4096))

    assertEquals(200_000, text(relay.address(onServer(STREAM))).length)
  }

  @Test
  fun aCutIsNotTakenForTheEnd() {
    val cut = SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY
    server.enqueue(MockResponse().setBody("x".repeat(200_000)).setSocketPolicy(cut))
    server.enqueue(MockResponse().setChunkedBody("x".repeat(200_000), 4096).setSocketPolicy(cut))

    assertThrows(IOException::class.java) { text(relay.address(onServer(STREAM))) }
    assertThrows(IOException::class.java) { text(relay.address(onServer(STREAM))) }
  }

  @Test
  fun aServerThatDoesNotAnswerIsALostConnection() {
    server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))

    assertThrows(IOException::class.java) { text(relay.address(onServer(STREAM))) }
  }

  @Test
  fun aPlaylistsAddressesAreAllServed() {
    server.enqueue(
      playlist(
        "#EXT-X-MAP:URI=\"init.mp4\"",
        "#EXTINF:3,",
        "hls1/0.ts?ApiKey=a",
        "/Videos/1/hls1/1.ts",
        onServer("/Videos/1/hls1/2.ts"),
        onOther("/3.ts")
      )
    )
    val lines = text(relay.address(onServer("/Videos/1/main.m3u8"))).lines()
    server.next()
    repeat(4) { server.enqueue(MockResponse()) }
    other.enqueue(MockResponse())

    assertEquals("#EXTM3U", lines[0])
    assertEquals("#EXTINF:3,", lines[2])
    val asked = listOf(lines[1].substringAfter("URI=\"").removeSuffix("\"")) + lines.drop(3)
    asked.forEach { text(it) }

    val paths = List(4) { server.next().also { request -> assertEquals("invented", request.token()) }.path }
    assertEquals(
      listOf("/Videos/1/init.mp4", "/Videos/1/hls1/0.ts?ApiKey=a", "/Videos/1/hls1/1.ts", "/Videos/1/hls1/2.ts"),
      paths
    )
    assertNull(other.next().token())
  }

  /** Its own addresses are then the other server's, and one back to the user's server still has the headers. */
  @Test
  fun aPlaylistFoundOnAnotherServerLeadsWhereItSays() {
    server.enqueue(redirectTo(onOther("/cdn/main.m3u8")))
    other.enqueue(playlist("0.ts", onServer("/1.ts")))
    val lines = text(relay.address(onServer("/Videos/1/main.m3u8"))).lines()
    server.next()
    other.next()
    other.enqueue(MockResponse())
    server.enqueue(MockResponse())

    text(lines[1])
    text(lines[2])

    val segment = other.next()
    assertEquals("/cdn/0.ts", segment.path)
    assertNull(segment.token())
    assertEquals("invented", server.next().token())
  }

  @Test
  fun aPlaylistIsKnownByTheAddressAskedToo() {
    server.enqueue(redirectTo(onOther("/cdn/abc?sig=1")))
    other.enqueue(playlist("0.ts").setHeader("Content-Type", "application/octet-stream"))
    val lines = text(relay.address(onServer("/Videos/1/main.m3u8"))).lines()
    other.next()
    other.enqueue(MockResponse())

    text(lines[1])

    assertEquals("/cdn/0.ts", other.next().path)
  }

  /** Some proxies compress whatever the request accepts. */
  @Test
  fun aCompressedAnswerIsReadable() {
    fun zipped(text: String) = MockResponse()
      .setHeader("Content-Encoding", "gzip")
      .setBody(Buffer().also { zip -> GzipSink(zip).buffer().use { it.writeUtf8(text) } })
    server.enqueue(zipped("subtitle"))
    server.enqueue(zipped("#EXTM3U\n0.ts"))

    assertEquals("subtitle", text(relay.address(onServer("/sub.srt"))))
    assertTrue(text(relay.address(onServer("/main.m3u8"))).endsWith("/0.ts"))
  }

  /** A part of zipped bytes cannot be read alone: the player is told what it gets. */
  @Test
  fun aCompressedPartSaysSo() {
    server.enqueue(
      MockResponse().setResponseCode(206).setHeader("Content-Encoding", "gzip")
        .setHeader("Content-Range", "bytes 5-8/9").setBody("part")
    )

    ask(relay.address(onServer(STREAM)), "Range" to "bytes=5-").use {
      assertEquals("gzip", it.header("Content-Encoding"))
      assertEquals("part", it.body!!.string())
    }
  }

  /** The player may ask for a playlist by its first byte; its length is no longer the one the server said. */
  @Test
  fun aPlaylistAskedForByRangeIsWhole() {
    server.enqueue(
      playlist("0.ts").setResponseCode(206).setHeader("Content-Range", "bytes 0-11/12")
    )

    ask(relay.address(onServer("/main.m3u8")), "Range" to "bytes=0-").use {
      val body = it.body!!.string()
      assertEquals(200, it.code)
      assertNull(it.header("Content-Range"))
      assertEquals("${body.length}", it.header("Content-Length"))
      assertTrue(body.endsWith("/0.ts"))
    }
  }

  private fun MockWebServer.nextLogin() = next().getHeader("Authorization")

  /** As a player with its own client does. */
  @Test
  fun aLoginInTheAddressIsUsed() {
    server.enqueue(redirectTo("/there"))
    server.enqueue(MockResponse())

    text(relay.address(onServer(STREAM).replace("://", "://user:p%C3%A9@")))

    val login = Credentials.basic("user", "p\u00e9", Charsets.UTF_8)
    assertEquals(login, server.nextLogin())
    assertEquals(login, server.nextLogin())
  }

  @Test
  fun aLoginInTheAddressStaysWithItsServer() {
    server.enqueue(redirectTo(onOther("/there")))
    server.enqueue(playlist(onOther("/0.ts")))
    repeat(2) { other.enqueue(MockResponse()) }

    text(relay.address(onServer(STREAM).replace("://", "://user:pass@")))
    text(text(relay.address(onServer("/main.m3u8").replace("://", "://user:pass@"))).lines()[1])

    repeat(2) { assertNull(other.nextLogin()) }
  }

  @Test
  fun anotherServersOwnLoginGoesThereOnly() {
    other.enqueue(redirectTo(onServer("/back")))
    server.enqueue(MockResponse())

    text(relay.address(onOther("/sub.srt").replace("://", "://sub:pass@")))

    assertEquals(Credentials.basic("sub", "pass"), other.nextLogin())
    assertNull(server.nextLogin())
  }

  @Test
  fun aHeaderOfThatNameComesBeforeTheLogin() {
    server.enqueue(MockResponse())
    relay.close()
    relay = relayWith(mapOf("Authorization" to "chosen"))

    text(relay.address(onServer(STREAM).replace("://", "://user:pass@")))

    assertEquals(listOf("chosen"), server.next().headers.values("Authorization"))
  }

  @Test
  fun thePlayerNamesItselfUnlessTheUserDid() {
    repeat(2) { server.enqueue(MockResponse()) }

    ask(relay.address(onServer(STREAM)), "User-Agent" to "libmpv").close()
    assertEquals("libmpv", server.next().getHeader("User-Agent"))

    relay.close()
    relay = relayWith(mapOf("user-agent" to "chosen"))
    ask(relay.address(onServer(STREAM)), "User-Agent" to "libmpv").close()
    assertEquals(listOf("chosen"), server.next().headers.values("User-Agent"))
  }

  @Test
  fun aRequestWithoutTheSecretReachesNoServer() {
    val address = URL(relay.address(onServer(STREAM)))
    val secret = address.path.split("/")[1]
    val guess = "0".repeat(secret.length)

    ask(address.toString().replace(secret, guess)).use { assertEquals(404, it.code) }
    ask("http://127.0.0.1:${address.port}$STREAM").use { assertEquals(404, it.code) }

    assertEquals(0, server.requestCount)
    assertTrue(secret.length >= 32)
    val again = relayWith(emptyMap())
    again.use { assertFalse(it.address(onServer(STREAM)).contains(secret)) }
  }

  @Test
  fun onlyThisDeviceCanReachIt() {
    val address = URL(relay.address(onServer(STREAM)))
    assertEquals("127.0.0.1", address.host)
    val reachable = NetworkInterface.getNetworkInterfaces().toList()
      .flatMap { it.inetAddresses.toList() }
      .filterNot { it.hostAddress == "127.0.0.1" }
      .filter { local ->
        runCatching { Socket().use { it.connect(InetSocketAddress(local, address.port), 500) } }.isSuccess
      }

    assertEquals(emptyList<InetAddress>(), reachable)
  }

  @Test
  fun aRequestThatIsNoneDoesNotStopIt() {
    val address = relay.address(onServer(STREAM))
    Socket("127.0.0.1", URL(address).port).use {
      it.getOutputStream().write("nonsense\r\n\r\n".toByteArray())
      assertEquals(-1, it.getInputStream().read())
    }
    server.enqueue(MockResponse().setBody("film"))

    assertEquals("film", text(address))
  }

  @Test
  fun aConnectionThatFailsDoesNotStopIt() {
    val listener = object : ServerSocket(0, 16, InetAddress.getByName("127.0.0.1")) {
      private val hasFailed = AtomicBoolean()

      override fun accept(): Socket = if (hasFailed.getAndSet(true)) super.accept() else throw SocketException("EMFILE")
    }
    server.enqueue(MockResponse().setBody("film"))

    HeaderRelay(onServer(STREAM), emptyMap(), upstream, listener).use {
      assertEquals("film", text(it.address(onServer(STREAM))))
    }
  }

  /** Another app may find the port: it holds only so many of this one's threads, and none of the player's places. */
  @Test
  fun connectionsThatAskNothingGiveWayToThePlayer() {
    server.enqueue(MockResponse().setBody("film"))
    val address = relay.address(onServer(STREAM))
    val held = List(HeaderRelay.MAX_WAITING + 1) { Socket("127.0.0.1", URL(address).port) }
    try {
      held.first().soTimeout = 5_000
      assertEquals(-1, held.first().getInputStream().read())
      assertEquals("film", text(address))
    } finally {
      held.forEach { it.close() }
    }
  }

  @Test
  fun aPlayerHasOnlySoManyPlaces() {
    val url = URL(relay.address(onServer(STREAM)))
    repeat(HeaderRelay.MAX_CONNECTIONS) { server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)) }
    val held = List(HeaderRelay.MAX_CONNECTIONS) {
      Socket("127.0.0.1", url.port).apply {
        getOutputStream().write("GET ${url.file} HTTP/1.1\r\nHost: x\r\n\r\n".toByteArray())
      }
    }
    try {
      repeat(held.size) { server.next() }
      assertThrows(IOException::class.java) { text(url.toString()) }
      assertEquals(held.size, server.requestCount)
    } finally {
      held.forEach { it.close() }
    }
  }

  @Test
  fun aServerThatStopsHalfwayIsALostConnection() {
    server.enqueue(MockResponse().setBody("x".repeat(2_000)).throttleBody(1_000, 2, TimeUnit.SECONDS))

    HeaderRelay(onServer(STREAM), emptyMap(), upstream, stallMs = 200).use {
      assertThrows(IOException::class.java) { text(it.address(onServer(STREAM))) }
    }
  }

  /** Nobody can take up a stream without an end where it stopped: the player waits, as long as it is there. */
  @Test
  fun aStreamWithoutAnEndMayPause() {
    server.enqueue(MockResponse().setChunkedBody("x".repeat(2_000), 1_000).throttleBody(1_100, 1, TimeUnit.SECONDS))

    HeaderRelay(onServer(STREAM), emptyMap(), upstream, stallMs = 200).use {
      assertEquals(2_000, text(it.address(onServer(STREAM))).length)
    }
  }

  private fun unreachable(times: Int) = object : SocketFactory() {
    val tries = AtomicInteger()

    override fun createSocket() = object : Socket() {
      override fun connect(endpoint: SocketAddress?, timeout: Int) {
        if (tries.incrementAndGet() <= times) throw SocketTimeoutException("connect timed out")
        super.connect(endpoint, timeout)
      }
    }

    override fun createSocket(host: String?, port: Int) = throw UnsupportedOperationException()
    override fun createSocket(host: String?, port: Int, local: InetAddress?, localPort: Int) =
      throw UnsupportedOperationException()
    override fun createSocket(host: InetAddress?, port: Int) = throw UnsupportedOperationException()
    override fun createSocket(host: InetAddress?, port: Int, local: InetAddress?, localPort: Int) =
      throw UnsupportedOperationException()
  }

  /** The player only tries a few times, one right after the other. */
  @Test
  fun aServerOutOfReachIsTriedForAWhile() {
    server.enqueue(MockResponse().setBody("film"))
    val network = unreachable(times = 3)

    HeaderRelay(onServer(STREAM), emptyMap(), upstream.newBuilder().socketFactory(network).build()).use {
      assertEquals("film", text(it.address(onServer(STREAM))))
    }
    assertEquals(4, network.tries.get())
  }

  @Test
  fun aServerOutOfReachIsNotTriedForever() {
    val network = unreachable(times = Int.MAX_VALUE)
    val client = upstream.newBuilder().socketFactory(network).build()

    HeaderRelay(onServer(STREAM), emptyMap(), client, connectMs = 200).use {
      assertThrows(IOException::class.java) { text(it.address(onServer(STREAM))) }
    }
    assertTrue(network.tries.get() > 1)
  }

  @Test
  fun aHandshakeThatNeverEndsIsGivenUp() {
    ServerSocket(0, 16, InetAddress.getByName("127.0.0.1")).use { silent ->
      val client = HeaderRelay.defaultClient.newBuilder().eventListenerFactory { HandshakeLimit(it, 200) }.build()
      val call = client.newCall(Request.Builder().url("https://127.0.0.1:${silent.localPort}/").build())
      val ended = CountDownLatch(1)
      Thread { runCatching { call.execute() }.onFailure { ended.countDown() } }.start()

      assertTrue(ended.await(5, TimeUnit.SECONDS))
    }
    val call = HeaderRelay.defaultClient.newCall(Request.Builder().url(onServer("/")).build())
    assertTrue(HeaderRelay.defaultClient.eventListenerFactory.create(call) is HandshakeLimit)
  }

  /** An address that never answers must not hold the next one back, but a first answer may take long. */
  @Test
  fun itWaitsForAnAnswerAndNotForAConnection() {
    assertEquals(4_000, HeaderRelay.defaultClient.connectTimeoutMillis)
    assertEquals(0, HeaderRelay.defaultClient.readTimeoutMillis)
  }

  @Test
  fun aPlayerThatLeavesEndsTheRequest() {
    // The server says nothing more: only the player's leaving can end it.
    server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
    val address = URL(relay.address(onServer(STREAM)))
    val socket = Socket("127.0.0.1", address.port)
    socket.getOutputStream().write("GET ${address.file} HTTP/1.1\r\nHost: x\r\n\r\n".toByteArray())
    server.next()

    socket.close()

    assertTrue(canceled.await(5, TimeUnit.SECONDS))
  }

  @Test
  fun closingItEndsWhatItCarriesAndTakesNothingMore() {
    server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
    val address = relay.address(onServer(STREAM))
    val failed = CountDownLatch(1)
    Thread { runCatching { text(address) }.onFailure { failed.countDown() } }.start()
    server.next()

    relay.close()

    assertTrue(canceled.await(5, TimeUnit.SECONDS))
    assertTrue(failed.await(5, TimeUnit.SECONDS))
    assertThrows(IOException::class.java) { text(address) }
  }

  @Test
  fun whatIsNoWebAddressIsLeftAlone() {
    listOf("file:///data/sub.srt", "rtsp://camera/1", "").forEach { assertEquals(it, relay.address(it)) }
  }

  private companion object {
    const val STREAM = "/Videos/1/stream.mkv?static=true&ApiKey=a%20b"
  }
}
