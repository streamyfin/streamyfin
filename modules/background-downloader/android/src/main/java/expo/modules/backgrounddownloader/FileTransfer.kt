package expo.modules.backgrounddownloader

import okhttp3.Call
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.MediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream

internal class TransferRequest(
  val url: String,
  val destination: File,
  /** Sent to the server of [url] only, see [coversHeaders]. */
  val headers: Map<String, String>,
  /** The server converts the file as it sends it: there is no byte to resume from. */
  val transcoded: Boolean,
  /** Continue what an earlier transfer left. Without it, that is deleted. */
  val resume: Boolean
)

internal sealed interface TransferResult {
  object Completed : TransferResult

  /** [FileTransfer.stop] ended it. */
  data class Stopped(val keptBytes: Long) : TransferResult

  data class Failed(
    val failure: TransferFailure,
    /** What the next transfer can resume from, 0 for nothing. */
    val keptBytes: Long,
    val message: String
  ) : TransferResult
}

/**
 * One try at one file: a single request, resumed at the right byte when it can be. It knows
 * nothing of the queue, of new tries or of what keeps the process alive, and nothing of Android.
 */
internal class FileTransfer(
  client: OkHttpClient,
  private val request: TransferRequest,
  /** The bytes on disk and the total, -1 when the server does not say. On the thread of [run]. */
  private val onProgress: (bytesWritten: Long, totalBytes: Long) -> Unit
) : Transfer {
  private val client = client.newBuilder()
    .addNetworkInterceptor(ScopedHeaders(request.headers))
    .build()
  private val partial = PartialFile(request.destination)

  // Both under the lock: a stop either finds the call or keeps it from being made.
  private val lock = Any()
  private var call: Call? = null
  private var stopped = false

  /** The connection broke, as opposed to the disk: both throw an IOException. */
  private class BrokenConnection(cause: IOException) : IOException(cause.message, cause)

  private class ChangedFile(message: String) : IOException(message)

  /** Any thread, any time. [run] then returns, [TransferResult.Completed] if it was too late. */
  override fun stop() {
    synchronized(lock) {
      stopped = true
      call
    }?.cancel()
  }

  /** Blocks until the file is in place, the transfer fails or [stop] is called. */
  override fun run(): TransferResult {
    if (!request.resume || request.transcoded) partial.discard()
    val kept = partial.kept()
    val overlap = ResumeValidation.verifyOverlap(kept?.bytes ?: 0)
    val httpRequest = try {
      buildRequest(kept, overlap)
    } catch (e: IllegalArgumentException) {
      return failed(TransferFailure.OTHER, "Invalid address or header")
    }
    val call = synchronized(lock) {
      if (stopped) return TransferResult.Stopped(partial.settle())
      client.newCall(httpRequest).also { call = it }
    }

    val response = try {
      call.execute()
    } catch (e: IOException) {
      return ended(TransferFailure.beforeResponse(e), e)
    }
    return try {
      response.use { receive(it, kept, overlap) }
    } catch (e: BrokenConnection) {
      ended(TransferFailure.CUT, e)
    } catch (e: ChangedFile) {
      partial.discard()
      ended(TransferFailure.FILE_CHANGED, e)
    } catch (e: IOException) {
      ended(TransferFailure.onWrite(e), e)
    }
  }

  private fun buildRequest(kept: PartialFile.Kept?, overlap: Long): Request {
    val builder = Request.Builder().url(request.url)
      // OkHttp would accept gzip otherwise and hide the length, and a range is of the real bytes.
      .header("Accept-Encoding", "identity")
    if (kept != null) {
      builder.header("Range", "bytes=${kept.bytes - overlap}-")
      builder.header("If-Range", kept.validator)
    }
    return builder.build()
  }

  private fun receive(response: Response, kept: PartialFile.Kept?, overlap: Long): TransferResult {
    if (!response.isSuccessful) {
      // The file is now shorter than what is here.
      if (response.code == 416) partial.discard()
      return failed(
        TransferFailure(TransferFailure.Kind.HTTP, response.code),
        "HTTP error: ${response.code} ${response.message}"
      )
    }
    val body = response.body ?: throw BrokenConnection(IOException("No response body"))
    // The sign-in of a proxy or of a public Wi-Fi: neither the file nor proof that it changed.
    if (isWebPage(body.contentType())) {
      return failed(
        TransferFailure(TransferFailure.Kind.HTTP, response.code),
        "The server sent a web page instead of the file"
      )
    }
    if (kept == null) {
      if (response.code == 206) {
        return failed(TransferFailure.OTHER, "Unexpected partial response")
      }
      val totalBytes = if (body.contentLength() > 0) body.contentLength() else -1
      val validator = if (isResumable(response, totalBytes)) validatorOf(response) else null
      return write(body.byteStream(), partial.restart(validator, totalBytes), 0, totalBytes)
    }

    // A whole file in answer to a range is another file than the one the bytes here are from.
    if (response.code != 206) throw ChangedFile("The file changed on the server")
    val totalBytes = continuedTotal(response, kept, overlap)
      ?: throw ChangedFile("The range does not continue the partial file")
    val input = body.byteStream()
    if (!ResumeValidation.tailMatches(readFully(input, overlap), partial.tail(overlap))) {
      throw ChangedFile("The server's bytes do not match the partial file")
    }
    return write(input, partial.append(), kept.bytes, totalBytes)
  }

  private fun isWebPage(type: MediaType?) =
    type != null && "${type.type}/${type.subtype}" in WEB_PAGES

  private fun isResumable(response: Response, totalBytes: Long) =
    !request.transcoded && totalBytes > 0 && response.header("Accept-Ranges") == "bytes"

  private fun validatorOf(response: Response) =
    ResumeValidation.ifRangeValidator(response.header("ETag"), response.header("Last-Modified"))

  /** The length of the file a 206 continues, or null when it does not continue ours. */
  private fun continuedTotal(response: Response, kept: PartialFile.Kept, overlap: Long): Long? {
    val range = response.header("Content-Range")?.let(CONTENT_RANGE::find)?.groupValues
      ?: return null
    val total = range[3].toLongOrNull() ?: -1
    val continues = ResumeValidation.rangeContinuesPart(
      kept.bytes, range[1].toLongOrNull(), range[2].toLongOrNull(), total, kept.totalBytes, overlap
    )
    return if (continues) total else null
  }

  private fun write(
    input: InputStream,
    output: FileOutputStream,
    from: Long,
    totalBytes: Long
  ): TransferResult {
    var bytesWritten = from
    output.use {
      onProgress(bytesWritten, totalBytes)
      var lastProgress = System.nanoTime()
      val buffer = ByteArray(BUFFER_BYTES)
      while (true) {
        val count = receiving { input.read(buffer) }
        if (count < 0) break
        output.write(buffer, 0, count)
        bytesWritten += count
        val now = System.nanoTime()
        if (now - lastProgress >= PROGRESS_INTERVAL_NS) {
          onProgress(bytesWritten, totalBytes)
          lastProgress = now
        }
      }
      // Orders the bytes before the rename: a power cut must not leave a whole name on half a file.
      output.fd.sync()
    }
    onProgress(bytesWritten, totalBytes)

    // The conversion died before its first byte. An empty file is no download.
    if (bytesWritten == 0L) {
      partial.discard()
      return failed(TransferFailure.INCOMPLETE, "The server sent an empty file")
    }
    // Measured, not counted. Bytes that do not add up are worth nothing.
    if (partial.length != bytesWritten || (totalBytes > 0 && bytesWritten != totalBytes)) {
      // Without the numbers: the app reports each wording as an issue of its own.
      throw ChangedFile("The file does not have the length the server gave")
    }
    // A stop that lands with the last bytes wins until here, and has no effect after.
    synchronized(lock) {
      if (stopped) return TransferResult.Stopped(partial.settle())
      partial.moveIntoPlace()
    }
    return TransferResult.Completed
  }

  private inline fun <T> receiving(read: () -> T): T = try {
    read()
  } catch (e: IOException) {
    throw BrokenConnection(e)
  }

  private fun readFully(input: InputStream, count: Long): ByteArray {
    val bytes = ByteArray(count.toInt())
    var offset = 0
    while (offset < bytes.size) {
      val read = receiving { input.read(bytes, offset, bytes.size - offset) }
      if (read < 0) throw BrokenConnection(IOException("unexpected end of stream"))
      offset += read
    }
    return bytes
  }

  /** A stopped call ends in an error like any other, which is then not one. */
  private fun ended(failure: TransferFailure, error: IOException): TransferResult =
    if (synchronized(lock) { stopped }) {
      TransferResult.Stopped(partial.settle())
    } else {
      failed(failure, error.message ?: "Download failed")
    }

  private fun failed(failure: TransferFailure, message: String) =
    TransferResult.Failed(failure, partial.settle(), message)

  private companion object {
    const val BUFFER_BYTES = 8192
    const val PROGRESS_INTERVAL_NS = 500_000_000L
    val WEB_PAGES = setOf("text/html", "application/xhtml+xml")
    val CONTENT_RANGE = Regex("""bytes (\d+)-(\d+)/(\d+|\*)""")
  }
}

/**
 * Puts the app's headers on each request of a call, redirects included, when its address is
 * covered. OkHttp by itself only drops Authorization on the way to another server: the secret of
 * a proxy would follow a redirect anywhere.
 */
private class ScopedHeaders(private val headers: Map<String, String>) : Interceptor {
  override fun intercept(chain: Interceptor.Chain): Response {
    val request = chain.request()
    if (!coversHeaders(chain.call().request().url, request.url)) return chain.proceed(request)
    val builder = request.newBuilder()
    for ((name, value) in headers) builder.header(name, value)
    return chain.proceed(builder.build())
  }
}

/**
 * The rule of the players (StreamHeaderScope): the same host and port, a scheme's default port
 * counting as none, and never over http once the download is on https.
 */
private fun coversHeaders(download: HttpUrl, target: HttpUrl): Boolean {
  fun port(url: HttpUrl) = url.port.takeIf { it != HttpUrl.defaultPort(url.scheme) }
  return target.host == download.host && port(target) == port(download) &&
    (target.isHttps || !download.isHttps)
}

internal fun coversHeaders(downloadUrl: String, targetUrl: String): Boolean {
  val download = downloadUrl.toHttpUrlOrNull() ?: return false
  val target = targetUrl.toHttpUrlOrNull() ?: return false
  return coversHeaders(download, target)
}
