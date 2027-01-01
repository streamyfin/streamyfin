@file:OptIn(androidx.media3.common.util.UnstableApi::class)

package expo.modules.networksession

import android.net.Uri
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.HttpDataSource.HttpDataSourceException
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.okhttp.OkHttpDataSource
import java.io.IOException
import java.net.SocketTimeoutException
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Protocol

/**
 * Which requests carry a stream's headers (the Jellyfin token, custom proxy headers): those
 * [HeaderScope] covers from the stream's own address. An HLS child playlist, a segment or a
 * subtitle on another host gets none, whatever sent the player there.
 */
internal class StreamHeaderScope(private val streamUrl: String) {
  fun covers(url: String): Boolean = HeaderScope.covers(streamUrl, url)

  companion object {
    private val REDIRECT_CODES = setOf(300, 301, 302, 303, 307, 308)

    /**
     * Where a redirect from [from] to [location] leads when it is the one the client is not left
     * to follow by itself, from http to https; null for any other response.
     */
    fun upgradeTarget(from: String, responseCode: Int, location: String?): String? {
      if (responseCode !in REDIRECT_CODES || location == null) return null
      val source = from.toHttpUrlOrNull() ?: return null
      // A relative or scheme-relative location keeps the protocol: not an upgrade.
      return source.resolve(location)?.takeIf { it.isHttps && !source.isHttps }?.toString()
    }
  }
}

/**
 * The HTTP source of both ExoPlayer paths. Each request goes out with the stream's headers only
 * when [StreamHeaderScope] covers its address, and [RedirectHeaders] takes them off a redirect
 * that leaves it. The client follows no redirect that changes the protocol: http to https is
 * followed here, and https to http still fails.
 */
class UpgradeRedirectDataSource private constructor(private val source: HttpDataSource) : DataSource {
  /** The file this source opened last, and whether it was asked for once more since. */
  private var openedUri: Uri? = null
  private var askedOnceMore = false

  override fun addTransferListener(transferListener: TransferListener) =
    source.addTransferListener(transferListener)

  /**
   * Asks once more for a file already open when the server took too long to answer. Media3 asks
   * again by itself, but after a seek it asks for the byte the load before the seek had stopped
   * at. To remove with Media3 1.12, which asks for the right one (androidx/media #3440).
   */
  override fun open(dataSpec: DataSpec): Long {
    val length = try {
      openOnce(dataSpec)
    } catch (error: HttpDataSourceException) {
      // A load Media3 cancelled fails as interrupted, not as a timeout: nobody waits for it.
      val again = error.cause is SocketTimeoutException && dataSpec.uri == openedUri && !askedOnceMore
      if (!again) throw error
      askedOnceMore = true
      source.close()
      openOnce(dataSpec)
    }
    openedUri = dataSpec.uri
    askedOnceMore = false
    return length
  }

  private fun openOnce(dataSpec: DataSpec): Long {
    try {
      return openSource(dataSpec)
    } catch (redirect: HttpDataSource.InvalidResponseCodeException) {
      val location = redirect.headerFields["location"]?.firstOrNull()
      val target = StreamHeaderScope.upgradeTarget(dataSpec.uri.toString(), redirect.responseCode, location)
        ?: throw redirect
      source.close()
      try {
        return openSource(dataSpec.withUri(Uri.parse(target)))
      } catch (hop: IOException) {
        // The hop's own failure, with the redirect that led to it.
        hop.addSuppressed(redirect)
        throw hop
      }
    }
  }

  /** OkHttpDataSource wraps what stops a request, and a timeout then reads as any lost connection. */
  private fun openSource(dataSpec: DataSpec): Long {
    try {
      return source.open(dataSpec)
    } catch (error: HttpDataSourceException) {
      val failure = (error.cause?.cause as? ExecutionException)?.cause as? IOException ?: throw error
      throw HttpDataSourceException.createForIOException(failure, dataSpec, HttpDataSourceException.TYPE_OPEN)
    }
  }

  override fun read(buffer: ByteArray, offset: Int, length: Int): Int = source.read(buffer, offset, length)

  override fun getUri(): Uri? = source.uri

  override fun getResponseHeaders(): Map<String, List<String>> = source.responseHeaders

  override fun close() = source.close()

  class Factory internal constructor(
    headers: Map<String, String>,
    streamUrl: String,
    client: OkHttpClient
  ) : DataSource.Factory {
    private val scope = StreamHeaderScope(streamUrl)
    private val sources = OkHttpDataSource.Factory { request ->
      client.newCall(if (scope.covers(request.url.toString())) request.withHeaders(headers) else request)
    }

    /** [streamUrl] is the address the player loads; its host and port decide where [headers] go. */
    constructor(headers: Map<String, String>, streamUrl: String) : this(headers, streamUrl, client)

    override fun createDataSource(): DataSource = UpgradeRedirectDataSource(sources.createDataSource())
  }

  internal companion object {
    val client: OkHttpClient = OkHttpClient.Builder()
      .connectTimeout(DefaultHttpDataSource.DEFAULT_CONNECT_TIMEOUT_MILLIS.toLong(), TimeUnit.MILLISECONDS)
      .readTimeout(DefaultHttpDataSource.DEFAULT_READ_TIMEOUT_MILLIS.toLong(), TimeUnit.MILLISECONDS)
      // Over HTTP/2, OkHttp goes on receiving a load the player holds back, up to 16 MB of heap for
      // each: too much next to the buffer the players size for themselves.
      .protocols(listOf(Protocol.HTTP_1_1))
      .followSslRedirects(false)
      .addNetworkInterceptor(RedirectHeaders())
      .build()
  }
}
