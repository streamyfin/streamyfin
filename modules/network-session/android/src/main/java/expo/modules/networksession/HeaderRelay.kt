package expo.modules.networksession

import java.io.Closeable
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.Credentials
import okhttp3.EventListener
import okhttp3.Handshake
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.asResponseBody
import okio.AsyncTimeout
import okio.Buffer
import okio.BufferedSink
import okio.BufferedSource
import okio.ByteString
import okio.ByteString.Companion.encodeUtf8
import okio.ByteString.Companion.toByteString
import okio.GzipSource
import okio.buffer
import okio.sink
import okio.source

/**
 * Serves a stream on this device to a player that has its own HTTP client, and makes the requests
 * itself, with the app's: the same rules for [headers] ([HeaderScope], [RedirectHeaders]) as
 * everywhere else. The player is given [address] instead of each URL it is to open, and playlists
 * are rewritten so that what they lead to comes through here too.
 *
 * It listens on 127.0.0.1 only, and answers nobody who does not know the secret in its addresses:
 * other apps can reach that port. Neither the secret nor an address belongs in a log.
 *
 * Every failure past the first line of the answer, or before it, closes the player's connection:
 * the player then sees a lost connection, as it would without the relay.
 */
class HeaderRelay internal constructor(
  streamUrl: String,
  private val headers: Map<String, String>,
  private val client: OkHttpClient,
  // Spelled out: the system's own loopback address may be the IPv6 one.
  private val listener: ServerSocket = ServerSocket(0, BACKLOG, InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1))),
  private val stallMs: Long = STALL_MS,
  private val connectMs: Long = CONNECT_MS
) : Closeable {
  /** [streamUrl] is the address the player loads; its host and port decide where [headers] go. */
  constructor(streamUrl: String, headers: Map<String, String>) : this(streamUrl, headers, defaultClient)

  private val stream = streamUrl.toHttpUrl()
  private val secret = ByteArray(SECRET_BYTES).also(SecureRandom()::nextBytes).toByteString().hex()

  // An address holds the place of its server in this list, never its name.
  private val servers = CopyOnWriteArrayList<HttpUrl>()

  // Those that have not shown the secret yet, the oldest first, and those that have.
  private val waiting = ConcurrentLinkedQueue<Socket>()
  private val players = ConcurrentHashMap.newKeySet<Socket>()

  init {
    background { accept() }
  }

  /** Where the player finds [url]; what is not http or https comes back as it is. */
  fun address(url: String): String = url.toHttpUrlOrNull()?.let(::address) ?: url

  // The path and the query stay readable: a player tells some formats by the extension.
  private fun address(url: HttpUrl): String {
    val server = url.newBuilder().encodedPath("/").query(null).fragment(null).build()
    servers.addIfAbsent(server)
    val query = url.encodedQuery?.let { "?$it" }.orEmpty()
    return "http://127.0.0.1:${listener.localPort}/$secret/${servers.indexOf(server)}${url.encodedPath}$query"
  }

  /** The URL [address] was made of, or null without the secret. */
  private fun target(path: String): HttpUrl? {
    val parts = path.split("/", limit = 4)
    if (parts.size < 4 || parts[1] != secret) return null
    val server = parts[2].toIntOrNull()?.let(servers::getOrNull) ?: return null
    return server.newBuilder()
      .encodedPath("/" + parts[3].substringBefore('?'))
      .encodedQuery(parts[3].substringAfter('?', "").ifEmpty { null })
      .build()
  }

  override fun close() {
    listener.close()
    // In this order: one that shows the secret meanwhile joins the second before it leaves the first.
    (waiting + players).forEach { runCatching { it.close() } }
  }

  private fun accept() {
    while (true) {
      val player = try {
        listener.accept()
      } catch (_: IOException) {
        if (listener.isClosed) return
        // No free file descriptor, for instance: the port stays open, so somebody has to answer.
        Thread.sleep(ACCEPT_RETRY_MS)
        continue
      }
      // A player asks at once: the one that has said nothing for the longest is none.
      if (waiting.size >= MAX_WAITING) waiting.poll()?.let { runCatching { it.close() } }
      waiting += player
      background { serve(player) }
    }
  }

  private fun serve(player: Socket) {
    try {
      // Closed between the accept and its place among those waiting.
      if (!listener.isClosed) player.use(::answer)
    } catch (_: Exception) {
      // A server or a player that left, or a request that is none. An error message may quote an address.
    } finally {
      runCatching { player.close() }
      waiting -= player
      players -= player
    }
  }

  private fun answer(player: Socket) {
    player.tcpNoDelay = true
    val input = player.source().buffer()
    // For the whole request: one byte now and then does not hold a connection.
    input.timeout().deadline(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    val output = player.sink().buffer()
    val (method, path) = input.readUtf8LineStrict(MAX_LINE_BYTES).split(' ')
    val asked = generateSequence { input.readUtf8LineStrict(MAX_LINE_BYTES).ifEmpty { null } }
      .take(MAX_HEADERS)
      .associate { it.substringBefore(':').lowercase() to it.substringAfter(':').trim() }
    val target = target(path)
    if (target == null || (method != "GET" && method != "HEAD")) {
      output.writeUtf8("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").flush()
      return
    }
    if (players.size >= MAX_CONNECTIONS) return
    players += player
    waiting -= player
    if (listener.isClosed) return
    input.timeout().clearDeadline()
    val current = AtomicReference<Call?>(client.newCall(request(method, target, asked)))
    background { cancelOnceGone(input, current) }
    execute(current).use {
      // Without a length it may have no end, and nobody can take it up where it stopped.
      if (it.body!!.contentLength() != -1L) it.body!!.source().timeout().timeout(stallMs, TimeUnit.MILLISECONDS)
      send(unzipped(it), target, output, withBody = method == "GET")
    }
  }

  /**
   * An address that lets no connection through is tried again for as long as a player with its own
   * client would wait for one: it only tries a few times, one right after the other.
   */
  private fun execute(current: AtomicReference<Call?>): Response {
    val startedAt = System.nanoTime()
    while (true) {
      // Null once the player is gone.
      val call = current.get() ?: throw IOException("Nobody waits for the answer")
      try {
        return call.execute()
      } catch (e: IOException) {
        val isOutOfReach = (listOf<Throwable>(e) + e.suppressed).any { it is SocketTimeoutException }
        val isLate = System.nanoTime() - startedAt >= TimeUnit.MILLISECONDS.toNanos(connectMs)
        if (!isOutOfReach || isLate || !current.compareAndSet(call, call.clone())) throw e
      }
    }
  }

  /** A proxy may compress whatever the request accepts. The lengths and ranges are then those of the zipped bytes. */
  private fun unzipped(response: Response): Response {
    if (response.code != 200 || !response.header("Content-Encoding").equals("gzip", ignoreCase = true)) return response
    return response.newBuilder()
      .removeHeader("Content-Encoding")
      .removeHeader("Content-Length")
      .removeHeader("Accept-Ranges")
      .body(GzipSource(response.body!!.source()).buffer().asResponseBody())
      .build()
  }

  private fun request(method: String, target: HttpUrl, asked: Map<String, String>): Request {
    // The lengths and ranges the player gets are those of the file, and a playlist has to be read here.
    val request = Request.Builder().url(target).method(method, null).header("Accept-Encoding", "identity")
    asked["range"]?.let { request.header("Range", it) }
    val covered = HeaderScope.covers(stream, target)
    // The user's own name for the client wins, and withHeaders keeps what is already there.
    val isNamed = covered && headers.keys.any { it.equals("User-Agent", ignoreCase = true) }
    asked["user-agent"]?.takeUnless { isNamed }?.let { request.header("User-Agent", it) }
    val sent = request.build().let { if (covered) it.withHeaders(headers) else it }
    // OkHttp leaves the login of an address unused.
    if (target.username.isEmpty() || sent.header("Authorization") != null) return sent
    val login = Credentials.basic(target.username, target.password, Charsets.UTF_8)
    return sent.newBuilder().header("Authorization", login).build()
  }

  /** The player sends nothing more: this read ends when it hangs up, a seek for instance, or at [close]. */
  private fun cancelOnceGone(input: BufferedSource, current: AtomicReference<Call?>) {
    try {
      while (!input.exhausted()) input.skip(input.buffer.size)
    } catch (_: IOException) {
    }
    current.getAndSet(null)?.cancel()
  }

  private fun send(response: Response, target: HttpUrl, output: BufferedSink, withBody: Boolean) {
    val playlist = if (withBody) playlistIn(response, target) else null
    val sent = if (playlist == null) {
      PASSED_ON.mapNotNull { name -> response.header(name)?.let { name to it } }
    } else {
      listOf("Content-Type" to PLAYLIST_TYPE, "Content-Length" to "${playlist.size}")
    }
    // Without a length, the chunks are what tells a cut from the end.
    val chunked = withBody && sent.none { it.first == "Content-Length" }
    // A rewritten playlist is whole, whatever part of it was asked for.
    output.writeUtf8("HTTP/1.1 ${if (playlist == null) response.code else 200} ${response.message}\r\n")
    sent.forEach { (name, value) -> output.writeUtf8("$name: $value\r\n") }
    if (chunked) output.writeUtf8("Transfer-Encoding: chunked\r\n")
    output.writeUtf8("Connection: close\r\n\r\n")
    if (playlist != null) output.write(playlist) else if (withBody) copy(response.body!!.source(), output, chunked)
    output.flush()
  }

  /** Reads no faster than the player takes it: a paused one holds the server back, not the memory. */
  private fun copy(source: BufferedSource, output: BufferedSink, chunked: Boolean) {
    output.flush()
    val part = Buffer()
    while (true) {
      val size = source.read(part, PART_BYTES)
      if (size == -1L) break
      if (chunked) output.writeHexadecimalUnsignedLong(size).writeUtf8("\r\n")
      output.write(part, size)
      if (chunked) output.writeUtf8("\r\n")
      output.flush()
    }
    if (chunked) output.writeUtf8("0\r\n\r\n")
  }

  /** The playlist in the [response] to [target], its addresses replaced by the relay's; null for anything else. */
  private fun playlistIn(response: Response, target: HttpUrl): ByteString? {
    val url = response.request.url
    // By either address: a redirect may lead to one that names no format.
    val isNamedOne = listOf(target, url).any { it.encodedPath.endsWith(".m3u8", ignoreCase = true) } ||
      response.header("Content-Type")?.contains("mpegurl", ignoreCase = true) == true
    val startsLater = response.header("Content-Range")?.startsWith("bytes 0-") == false
    if (!isNamedOne || !response.isSuccessful || startsLater) return null
    val source = response.body!!.source()
    if (!source.rangeEquals(0, PLAYLIST_START) || source.request(MAX_PLAYLIST_BYTES)) return null
    return source.readUtf8().lineSequence().joinToString("\n") { line ->
      when {
        line.isBlank() -> line
        // Resolved against where the playlist was found, after any redirect.
        line.startsWith("#") -> URI_ATTRIBUTE.replace(line) { "URI=\"${relayed(it.groupValues[1], url)}\"" }
        else -> relayed(line.trim(), url)
      }
    }.encodeUtf8()
  }

  private fun relayed(reference: String, playlist: HttpUrl) = playlist.resolve(reference)?.let(::address) ?: reference

  private fun background(work: () -> Unit) {
    thread(name = "header-relay", isDaemon = true, block = work)
  }

  internal companion object {
    private const val SECRET_BYTES = 16
    private const val BACKLOG = 16
    private const val ACCEPT_RETRY_MS = 200L

    // Far more than a player opens at once: a stream, its subtitles, a few segments.
    const val MAX_CONNECTIONS = 32
    const val MAX_WAITING = 32
    private const val REQUEST_TIMEOUT_SECONDS = 10L
    private const val MAX_LINE_BYTES = 64L * 1024
    private const val MAX_HEADERS = 100
    private const val PART_BYTES = 64L * 1024
    private const val MAX_PLAYLIST_BYTES = 16L * 1024 * 1024

    // How long an answer under way may bring nothing before it counts as lost.
    private const val STALL_MS = 60_000L

    // As long as mpv's own client waits for a connection, its handshake included.
    private const val CONNECT_MS = 30_000L

    // Below what a router forgets: nothing limits the wait on a connection that no longer leads anywhere.
    private const val KEEP_ALIVE_SECONDS = 10L
    private const val MAX_IDLE_CONNECTIONS = 5

    private val PASSED_ON =
      listOf("Content-Type", "Content-Length", "Content-Encoding", "Content-Range", "Accept-Ranges")
    private const val PLAYLIST_TYPE = "application/vnd.apple.mpegurl"
    private val PLAYLIST_START = "#EXTM3U".encodeUtf8()
    private val URI_ATTRIBUTE = Regex("URI=\"([^\"]*)\"")

    // A player with its own client follows a redirect from https to http, or back.
    val defaultClient: OkHttpClient = UpgradeRedirectDataSource.client.newBuilder()
      .followSslRedirects(true)
      .connectTimeout(CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
      // The first answer has no limit, as in mpv: Jellyfin may read a whole film for one subtitle.
      // A player that leaves ends the call.
      .readTimeout(0, TimeUnit.SECONDS)
      .eventListenerFactory { HandshakeLimit(it, CONNECT_MS) }
      .connectionPool(ConnectionPool(MAX_IDLE_CONNECTIONS, KEEP_ALIVE_SECONDS, TimeUnit.SECONDS))
      .build()
  }
}

/** Ends a [call] whose TLS handshake takes longer than [limitMs]: OkHttp only has the read timeout for it. */
internal class HandshakeLimit(call: Call, limitMs: Long) : EventListener() {
  private val limit = object : AsyncTimeout() {
    override fun timedOut() = call.cancel()
  }.apply { timeout(limitMs, TimeUnit.MILLISECONDS) }

  override fun secureConnectStart(call: Call) = limit.enter()

  override fun secureConnectEnd(call: Call, handshake: Handshake?) {
    limit.exit()
  }

  override fun connectFailed(
    call: Call,
    inetSocketAddress: InetSocketAddress,
    proxy: Proxy,
    protocol: Protocol?,
    ioe: IOException
  ) {
    limit.exit()
  }
}
