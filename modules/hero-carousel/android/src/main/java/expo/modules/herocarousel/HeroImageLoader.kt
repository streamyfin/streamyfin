package expo.modules.herocarousel

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.ImageDecoder
import android.graphics.Rect
import android.os.Build
import android.util.LruCache
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.util.concurrent.ConcurrentHashMap

/**
 * Header-aware image loader with an in-memory cache, mirroring
 * `HeroImageLoader` on iOS. The Jellyfin server can sit behind an auth proxy
 * (Cloudflare Access, Pangolin, ...), so every request carries the custom
 * headers passed down from JS.
 *
 * Fetches run on a process-wide scope with a per-cache-key inflight latch
 * rather than in the caller's coroutine: paging swaps cards in and out
 * constantly, and a card that scrolls away mid-download should hand its work
 * to the next one that asks instead of cancelling it and starting over.
 */
internal object HeroImageLoader {
  // Matches the iOS loader. Cropped hardware backdrops stay smaller, while
  // posters and logos still decode at their encoded size.
  private const val MAX_CACHE_BYTES = 64 * 1024 * 1024

  private data class CacheKey(
    val url: String,
    val target: HeroImageTarget?
  )

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

  private val cache = object : LruCache<CacheKey, Bitmap>(MAX_CACHE_BYTES) {
    override fun sizeOf(key: CacheKey, value: Bitmap): Int = value.allocationByteCount
  }

  private val inflight = ConcurrentHashMap<CacheKey, Deferred<Bitmap?>>()

  fun cached(url: String, target: HeroImageTarget? = null): Bitmap? =
    cache.get(CacheKey(url, target))

  suspend fun load(
    url: String,
    headers: Map<String, String>,
    target: HeroImageTarget? = null
  ): Bitmap? {
    val key = CacheKey(url, target)
    cache.get(key)?.let { return it }

    val deferred = inflight[key] ?: run {
      val fetch = scope.async(start = CoroutineStart.LAZY) { fetch(key, headers) }
      // Another caller may have registered between the read and the write;
      // whoever lands first owns the fetch and the loser is never started.
      val existing = inflight.putIfAbsent(key, fetch)
      if (existing != null) {
        fetch.cancel()
        existing
      } else {
        fetch.start()
        fetch
      }
    }
    return deferred.await()
  }

  /** Starts a best-effort load without suspending the caller. */
  fun prefetch(
    url: String?,
    headers: Map<String, String>,
    target: HeroImageTarget? = null
  ) {
    if (url.isNullOrEmpty()) return
    val key = CacheKey(url, target)
    if (cache.get(key) != null || inflight.containsKey(key)) return
    scope.launch {
      load(url, headers, target)
    }
  }

  private fun fetch(key: CacheKey, headers: Map<String, String>): Bitmap? {
    return try {
      val connection = (URL(key.url).openConnection() as HttpURLConnection).apply {
        connectTimeout = 10_000
        readTimeout = 20_000
        for ((name, value) in headers) {
          setRequestProperty(name, value)
        }
      }
      try {
        if (connection.responseCode !in 200..299) {
          return null
        }
        val bytes = connection.inputStream.use { it.readBytes() }
        decodeImage(bytes, key.target)
          ?.also { cache.put(key, it) }
      } finally {
        connection.disconnect()
      }
    } catch (_: Exception) {
      null
    } finally {
      inflight.remove(key)
    }
  }

  private fun decodeImage(bytes: ByteArray, target: HeroImageTarget?): Bitmap? =
    decodeWithConfig(bytes, target, Bitmap.Config.HARDWARE)
      ?: decodeWithConfig(bytes, target, Bitmap.Config.ARGB_8888)

  private fun decodeWithConfig(
    bytes: ByteArray,
    target: HeroImageTarget?,
    config: Bitmap.Config
  ): Bitmap? {
    return try {
      // API 28–29 mis-scale a combined setTargetSize/setCrop decode (AOSP bug
      // 141735646). Cropped backdrops use BitmapRegionDecoder there instead;
      // uncropped posters and logos are unaffected and still use ImageDecoder.
      val canUseImageDecoder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R ||
        (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && target == null)
      if (canUseImageDecoder) {
        decodeWithImageDecoder(bytes, target, config)
      } else {
        decodeWithBitmapFactory(bytes, target, config)
      }
    } catch (_: Exception) {
      null
    }
  }

  private fun decodeWithImageDecoder(
    bytes: ByteArray,
    target: HeroImageTarget?,
    config: Bitmap.Config
  ): Bitmap? {
    val source = ImageDecoder.createSource(ByteBuffer.wrap(bytes))
    return ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
      decoder.allocator = if (config == Bitmap.Config.HARDWARE) {
        ImageDecoder.ALLOCATOR_HARDWARE
      } else {
        ImageDecoder.ALLOCATOR_SOFTWARE
      }
      if (target != null) {
        computeHeroImageCrop(
          sourceWidthPx = info.size.width,
          sourceHeightPx = info.size.height,
          viewportWidthPx = target.widthPx,
          viewportHeightPx = target.heightPx
        )?.let { crop ->
          decoder.setTargetSize(crop.scaledWidthPx, crop.scaledHeightPx)
          decoder.setCrop(crop.scaledCrop.toAndroidRect())
        }
      }
    }
  }

  private fun decodeWithBitmapFactory(
    bytes: ByteArray,
    target: HeroImageTarget?,
    config: Bitmap.Config
  ): Bitmap? {
    val options = BitmapFactory.Options().apply {
      inPreferredConfig = config
    }
    if (target == null) {
      return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    }

    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    val crop = computeHeroImageCrop(
      sourceWidthPx = bounds.outWidth,
      sourceHeightPx = bounds.outHeight,
      viewportWidthPx = target.widthPx,
      viewportHeightPx = target.heightPx
    ) ?: return null

    options.inSampleSize = crop.regionSampleSize
    val regionDecoder = BitmapRegionDecoder.newInstance(bytes, 0, bytes.size, true)
    return try {
      regionDecoder.decodeRegion(crop.sourceCrop.toAndroidRect(), options)
    } finally {
      regionDecoder.recycle()
    }
  }

  private fun HeroCropBounds.toAndroidRect(): Rect = Rect(left, top, right, bottom)
}
