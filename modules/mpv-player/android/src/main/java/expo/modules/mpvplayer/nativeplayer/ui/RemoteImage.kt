package expo.modules.mpvplayer.nativeplayer.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap

/**
 * Minimal bitmap loader for the player chrome (next-episode card, episode
 * list). The module pulls in no image library, so this mirrors the fetch
 * TrickplayProvider and MediaSessionController already do by hand — http(s)
 * plus the file:// URLs that offline downloads produce — behind an LruCache
 * and a per-URL inflight latch so a recomposition storm can't fan out fetches.
 * What came from the server stays on [disk] too: an artwork seen online is
 * still there when the app starts again with no network.
 */
internal class RemoteImageLoader(private val disk: RemoteImageDiskCache) {
    private val scope = CoroutineScope(Dispatchers.IO)
    private val cache = object : LruCache<String, Bitmap>(MAX_CACHE_BYTES) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.byteCount
    }
    private val inflight = ConcurrentHashMap<String, Deferred<Bitmap?>>()

    suspend fun load(url: String, headers: Map<String, String>?): Bitmap? {
        cache.get(url)?.let { return it }
        inflight[url]?.let { return it.await() }

        val deferred = scope.async {
            try {
                val bitmap = if (url.startsWith("file://")) {
                    val path = Uri.parse(url).path ?: url.removePrefix("file://")
                    BitmapFactory.decodeFile(File(path).absolutePath)
                } else {
                    disk.read(url)?.let(::decode) ?: fetch(url, headers)
                }
                bitmap?.also { cache.put(url, it) }
            } catch (e: Exception) {
                null
            } finally {
                inflight.remove(url)
            }
        }
        inflight[url] = deferred
        return deferred.await()
    }

    /** Kept on disk only once it proved to be an image, and only from a plain 200. */
    private fun fetch(url: String, headers: Map<String, String>?): Bitmap? {
        val request = remoteImageRequest(url, headers)
        val bytes = request.inputStream.use { it.readBytes() }
        val bitmap = decode(bytes)
        if (bitmap != null && request.responseCode == HttpURLConnection.HTTP_OK) disk.write(url, bytes)
        return bitmap
    }

    private fun decode(bytes: ByteArray): Bitmap? = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)

    companion object {
        private const val MAX_CACHE_BYTES = 16 * 1024 * 1024 // 16 MB

        // Some hundreds of artworks at the size the player asks for.
        private const val MAX_DISK_BYTES = 50L * 1024 * 1024

        @Volatile
        private var shared: RemoteImageLoader? = null

        fun of(context: Context): RemoteImageLoader = shared ?: synchronized(this) {
            shared ?: RemoteImageLoader(RemoteImageDiskCache(File(context.cacheDir, "player-images"), MAX_DISK_BYTES))
                .also { shared = it }
        }
    }
}

/**
 * The request for an image on the server, with [headers]: the user's proxy auth headers, without which a server
 * behind an access gateway answers 403. Nothing is sent until the caller reads it.
 */
internal fun remoteImageRequest(url: String, headers: Map<String, String>?): HttpURLConnection =
    (URL(url).openConnection() as HttpURLConnection).apply {
        connectTimeout = 10000
        readTimeout = 20000
        headers?.forEach { (name, value) -> setRequestProperty(name, value) }
    }

/**
 * The headers an image is asked for with: its own (the artwork's, typed loosely as the config sends them) when
 * there are some, else the server's; null when neither has any.
 */
internal fun remoteImageHeaders(own: Map<String, Any?>?, server: Map<String, String>?): Map<String, String>? {
    val strings = own?.mapNotNull { (name, value) -> (value as? String)?.let { name to it } }?.toMap()
    return strings?.takeIf { it.isNotEmpty() } ?: server?.takeIf { it.isNotEmpty() }
}

/**
 * Draws [url] once it resolves, holding a faint placeholder fill until then —
 * the card must not reflow when the image lands, so the caller always sizes it.
 */
@Composable
fun RemoteImage(
    url: String?,
    modifier: Modifier = Modifier,
    headers: Map<String, String>? = null,
    contentDescription: String? = null,
    contentScale: ContentScale = ContentScale.Crop
) {
    val images = RemoteImageLoader.of(LocalContext.current)
    var bitmap by remember(url) { mutableStateOf<Bitmap?>(null) }

    // Keyed on the headers too: the same URL refused for want of a header is asked again once it comes.
    LaunchedEffect(url, headers) {
        bitmap = url?.takeIf { it.isNotBlank() }?.let { images.load(it, headers) }
    }

    Box(modifier = modifier.background(Color.White.copy(alpha = 0.08f))) {
        bitmap?.let { bmp ->
            Image(
                bitmap = bmp.asImageBitmap(),
                contentDescription = contentDescription,
                contentScale = contentScale,
                modifier = Modifier.fillMaxSize()
            )
        }
    }
}
