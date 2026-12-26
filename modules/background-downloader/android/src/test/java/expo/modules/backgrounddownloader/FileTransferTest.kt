package expo.modules.backgrounddownloader

import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread
import kotlin.random.Random

private const val DATE = "Wed, 23 Dec 2026 00:00:00 GMT"

class FileTransferTest {
  @get:Rule
  val folder = TemporaryFolder()

  private val server = MockWebServer()
  private val client = OkHttpClient.Builder().readTimeout(5, TimeUnit.SECONDS).build()
  private val content = Random(1).nextBytes(300_000)
  private lateinit var destination: File
  private val part get() = File("${destination.path}.part")
  private val validator get() = File("${destination.path}.part.validator")

  @Before
  fun setUp() {
    destination = File(folder.root, "downloads/film.mkv")
    server.start()
  }

  @After
  fun tearDown() = server.shutdown()

  /** Serves [file] the way Jellyfin serves an original: a date, a length and ranges. */
  private fun serve(file: ByteArray = content, date: String = DATE) {
    server.dispatcher = object : Dispatcher() {
      override fun dispatch(request: RecordedRequest): MockResponse {
        val from = request.getHeader("Range")?.removePrefix("bytes=")?.removeSuffix("-")?.toInt()
        val response = MockResponse().setHeader("Accept-Ranges", "bytes").setHeader("Last-Modified", date)
        if (from == null || request.getHeader("If-Range") != date) {
          return response.setBody(Buffer().write(file))
        }
        if (from >= file.size) return MockResponse().setResponseCode(416)
        return response.setResponseCode(206)
          .setHeader("Content-Range", "bytes $from-${file.size - 1}/${file.size}")
          .setBody(Buffer().write(file, from, file.size - from))
      }
    }
  }

  private fun leftover(bytes: ByteArray, date: String = DATE, total: Int = content.size) {
    destination.parentFile!!.mkdirs()
    part.writeBytes(bytes)
    validator.writeText("$date\n$total")
  }

  private fun transfer(
    resume: Boolean = true,
    transcoded: Boolean = false,
    headers: Map<String, String> = emptyMap(),
    url: String = server.url("/Items/1/Download").toString(),
    onProgress: (Long, Long) -> Unit = { _, _ -> }
  ) = FileTransfer(client, TransferRequest(url, destination, headers, transcoded, resume), onProgress)

  private fun assertFailed(expected: TransferFailure, keptBytes: Long, result: TransferResult) {
    val failed = result as TransferResult.Failed
    assertEquals(expected, failed.failure)
    assertEquals(keptBytes, failed.keptBytes)
  }

  @Test
  fun movesAWholeFileIntoPlaceAndLeavesNothingElse() {
    serve()
    val totals = mutableSetOf<Long>()
    assertEquals(TransferResult.Completed, transfer(onProgress = { _, total -> totals += total }).run())
    assertArrayEquals(content, destination.readBytes())
    assertEquals(setOf(content.size.toLong()), totals)
    assertFalse(part.exists())
    assertFalse(validator.exists())
  }

  @Test
  fun continuesAtTheByteItStoppedAt() {
    serve()
    leftover(content.copyOf(200_000))
    val progress = mutableListOf<Long>()
    assertEquals(TransferResult.Completed, transfer(onProgress = { bytes, _ -> progress += bytes }).run())
    assertArrayEquals(content, destination.readBytes())
    // The last bytes on the disk are asked for again, to prove that they belong to this file.
    assertEquals("bytes=${200_000 - 64 * 1024}-", server.takeRequest().getHeader("Range"))
    assertTrue("$progress", progress.first() >= 200_000)
  }

  // Killed between the last byte and the rename.
  @Test
  fun finishesAFileThatWasAlreadyWhole() {
    serve()
    leftover(content)
    assertEquals(TransferResult.Completed, transfer().run())
    assertArrayEquals(content, destination.readBytes())
  }

  @Test
  fun startsOverWhenItIsNotAskedToResume() {
    serve()
    leftover(content.copyOf(200_000))
    assertEquals(TransferResult.Completed, transfer(resume = false).run())
    assertNull(server.takeRequest().getHeader("Range"))
    assertArrayEquals(content, destination.readBytes())
  }

  @Test
  fun neverSplicesOntoBytesOfAnUnknownFile() {
    serve()
    leftover(content.copyOf(200_000))
    validator.delete()
    assertEquals(TransferResult.Completed, transfer().run())
    assertNull(server.takeRequest().getHeader("Range"))
    assertArrayEquals(content, destination.readBytes())
  }

  @Test
  fun aFileWithAnotherDateHasChanged() {
    serve(date = "Thu, 24 Dec 2026 00:00:00 GMT")
    leftover(content.copyOf(200_000))
    assertFailed(TransferFailure.FILE_CHANGED, 0, transfer().run())
    assertFalse(part.exists())
    assertFalse(validator.exists())
  }

  // A date is worth one second: a file replaced within it, of the same length, answers a 206.
  @Test
  fun aFileWithTheSameDateAndOtherBytesHasChanged() {
    serve(file = Random(2).nextBytes(content.size))
    leftover(content.copyOf(200_000))
    assertFailed(TransferFailure.FILE_CHANGED, 0, transfer().run())
  }

  @Test
  fun aFileWithTheSameDateAndAnotherLengthHasChanged() {
    serve(file = content + 1)
    leftover(content.copyOf(200_000))
    assertFailed(TransferFailure.FILE_CHANGED, 0, transfer().run())
  }

  @Test
  fun aFileNowShorterThanWhatIsHereKeepsNothing() {
    serve(file = content.copyOf(1000))
    leftover(content.copyOf(200_000))
    assertFailed(TransferFailure(TransferFailure.Kind.HTTP, 416), 0, transfer().run())
    assertFalse(part.exists())
  }

  @Test
  fun aCutOriginalKeepsWhatItReceived() {
    server.enqueue(
      MockResponse().setHeader("Accept-Ranges", "bytes").setHeader("Last-Modified", DATE)
        .setBody(Buffer().write(content)).setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY)
    )
    val result = transfer().run() as TransferResult.Failed
    assertEquals(TransferFailure.CUT, result.failure)
    assertEquals(part.length(), result.keptBytes)
    assertTrue(result.keptBytes > 0)

    serve()
    assertEquals(TransferResult.Completed, transfer().run())
    assertArrayEquals(content, destination.readBytes())
  }

  @Test
  fun aCutConversionKeepsNothing() {
    // Even when a proxy that buffers it gives it a length and a date.
    server.enqueue(
      MockResponse().setHeader("Accept-Ranges", "bytes").setHeader("Last-Modified", DATE)
        .setBody(Buffer().write(content)).setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY)
    )
    assertFailed(TransferFailure.CUT, 0, transfer(transcoded = true).run())
    assertFalse(part.exists())
  }

  @Test
  fun aConversionHasNoLengthAndCompletes() {
    server.enqueue(MockResponse().setChunkedBody(Buffer().write(content), 10_000))
    val totals = mutableSetOf<Long>()
    val result = transfer(transcoded = true, onProgress = { _, total -> totals += total }).run()
    assertEquals(TransferResult.Completed, result)
    assertArrayEquals(content, destination.readBytes())
    assertEquals(setOf(-1L), totals)
  }

  // The server's encoder died before its first byte. An empty file is no download.
  @Test
  fun anEmptyAnswerIsIncomplete() {
    server.enqueue(MockResponse().setChunkedBody("", 10))
    assertFailed(TransferFailure.INCOMPLETE, 0, transfer(transcoded = true).run())
    assertFalse(destination.exists())
  }

  @Test
  fun aRefusalKeepsWhatAnEarlierTransferLeft() {
    server.enqueue(MockResponse().setResponseCode(503))
    leftover(content.copyOf(200_000))
    assertFailed(TransferFailure(TransferFailure.Kind.HTTP, 503), 200_000, transfer().run())
  }

  private fun page(type: String, status: Int = 200) = MockResponse().setResponseCode(status)
    .setHeader("Content-Type", type).setHeader("Last-Modified", DATE).setBody("<html>Sign in</html>")

  // The sign-in of a proxy or of a hotel's Wi-Fi, answered in place of the file.
  @Test
  fun aWebPageIsNeverTheFile() {
    for (type in listOf("text/html", "Text/HTML; charset=utf-8", "application/xhtml+xml")) {
      server.enqueue(page(type))
      assertFailed(TransferFailure(TransferFailure.Kind.HTTP, 200), 0, transfer().run())
      assertFalse(type, destination.exists())
      assertFalse(type, part.exists())
    }
  }

  @Test
  fun aWebPageKeepsWhatAnEarlierTransferLeft() {
    for (status in listOf(200, 206)) {
      server.enqueue(page("text/html", status))
      leftover(content.copyOf(200_000))
      assertFailed(TransferFailure(TransferFailure.Kind.HTTP, status), 200_000, transfer().run())
    }
    serve()
    assertEquals(TransferResult.Completed, transfer().run())
    assertArrayEquals(content, destination.readBytes())
  }

  @Test
  fun aTypeThatIsMissingOrNotAPageIsTheFile() {
    for (type in listOf(null, "video/x-matroska", "application/octet-stream", "text/plain", "nonsense")) {
      val response = MockResponse().setBody(Buffer().write(content))
      server.enqueue(if (type == null) response else response.setHeader("Content-Type", type))
      assertEquals("$type", TransferResult.Completed, transfer().run())
      assertArrayEquals("$type", content, destination.readBytes())
    }
  }

  @Test
  fun aServerThatIsDownKeepsWhatAnEarlierTransferLeft() {
    val url = server.url("/Items/1/Download").toString()
    server.shutdown()
    leftover(content.copyOf(200_000))
    assertFailed(TransferFailure.UNREACHABLE, 200_000, transfer(url = url).run())
  }

  @Test
  fun anAddressThatIsNotOneFails() {
    assertFailed(TransferFailure.OTHER, 0, transfer(url = "not an address").run())
  }

  @Test
  fun aFolderThatCannotBeWrittenFailsWithoutBlamingTheServer() {
    serve()
    folder.newFile("downloads")
    assertFailed(TransferFailure.OTHER, 0, transfer().run())
  }

  @Test
  fun aStoppedTransferSaysWhatItKept() {
    server.enqueue(
      MockResponse().setHeader("Accept-Ranges", "bytes").setHeader("Last-Modified", DATE)
        .setBody(Buffer().write(content)).throttleBody(20_000, 200, TimeUnit.MILLISECONDS)
    )
    val receiving = CountDownLatch(1)
    val transfer = transfer(onProgress = { bytes, _ -> if (bytes > 0) receiving.countDown() })
    val result = AtomicReference<TransferResult>()
    val worker = thread { result.set(transfer.run()) }
    assertTrue(receiving.await(5, TimeUnit.SECONDS))
    transfer.stop()
    worker.join(5_000)
    val stopped = result.get() as TransferResult.Stopped
    assertEquals(part.length(), stopped.keptBytes)
    assertTrue(stopped.keptBytes in 1 until content.size)
    assertFalse(destination.exists())
  }

  @Test
  fun aTransferStoppedBeforeItRanAsksForNothing() {
    serve()
    leftover(content.copyOf(200_000))
    val transfer = transfer()
    transfer.stop()
    assertEquals(TransferResult.Stopped(200_000), transfer.run())
    assertEquals(0, server.requestCount)
  }

  @Test
  fun replacesAnOlderFileOnlyOnceTheNewOneIsWhole() {
    destination.parentFile!!.mkdirs()
    destination.writeText("older")
    server.enqueue(MockResponse().setResponseCode(500))
    transfer().run()
    assertEquals("older", destination.readText())
    serve()
    transfer().run()
    assertArrayEquals(content, destination.readBytes())
  }

  // ---- who gets the headers ----

  @Test
  fun theServerGetsTheHeadersAfterARedirectOfItsOwn() {
    server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", "/moved"))
    server.enqueue(MockResponse().setBody("film"))
    transfer(headers = mapOf("Authorization" to "secret", "X-Proxy" to "secret")).run()
    server.takeRequest()
    val second = server.takeRequest()
    assertEquals("/moved", second.path)
    assertEquals("secret", second.getHeader("Authorization"))
    assertEquals("secret", second.getHeader("X-Proxy"))
  }

  @Test
  fun anotherServerNeverGetsThem() {
    MockWebServer().use { other ->
      other.enqueue(MockResponse().setBody("film"))
      other.start()
      server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", other.url("/film").toString()))
      val result = transfer(headers = mapOf("Authorization" to "secret", "X-Proxy" to "secret")).run()
      assertEquals(TransferResult.Completed, result)
      assertEquals("secret", server.takeRequest().getHeader("X-Proxy"))
      val elsewhere = other.takeRequest()
      assertNull(elsewhere.getHeader("Authorization"))
      assertNull(elsewhere.getHeader("X-Proxy"))
    }
  }

  @Test
  fun theHttpsSideOfAServerIsTheSameServerAndNotTheReverse() {
    assertTrue(coversHeaders("http://jf.example/a", "https://JF.example/b"))
    assertTrue(coversHeaders("http://jf.example:8096/a", "http://jf.example:8096/b"))
    assertFalse(coversHeaders("https://jf.example/a", "http://jf.example/b"))
    assertFalse(coversHeaders("http://jf.example:8096/a", "http://jf.example:8920/b"))
    assertFalse(coversHeaders("https://jf.example/a", "https://cdn.example/a"))
  }

  /** Its name is longer than the one of the file: it can be too long where the other is not. */
  @Test
  fun aValidatorThatCannotBeWrittenOnlyCostsTheResume() {
    serve()
    validator.mkdirs()
    File(validator, "x").writeText("x")
    assertEquals(TransferResult.Completed, transfer(resume = false).run())
    assertArrayEquals(content, destination.readBytes())
  }
}
