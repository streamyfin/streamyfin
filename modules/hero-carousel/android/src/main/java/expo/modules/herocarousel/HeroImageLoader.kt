package expo.modules.herocarousel

import android.app.ActivityManager
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapRegionDecoder
import android.graphics.ImageDecoder
import android.graphics.Rect
import android.os.Build
import android.util.LruCache
import androidx.annotation.RequiresApi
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
import java.util.concurrent.atomic.AtomicBoolean

internal data class HeroBackdropPair(
  val sharp: Bitmap,
  val blurred: Bitmap
)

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
  private data class CacheKey(
    val url: String,
    val target: HeroImageTarget?
  )

  private sealed interface CacheEntry {
    data class Image(val bitmap: Bitmap) : CacheEntry
    data class Backdrop(val pair: HeroBackdropPair) : CacheEntry
  }

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val configured = AtomicBoolean(false)

  // Defaults to the iOS 64 MiB cap and scales down in configure() on low-RAM
  // devices. Cropped hardware backdrops stay smaller, while posters and logos
  // still decode at their encoded size.
  private val cache = object : LruCache<CacheKey, CacheEntry>(HERO_CACHE_BYTES_STANDARD) {
    override fun sizeOf(key: CacheKey, value: CacheEntry): Int = when (value) {
      is CacheEntry.Image -> value.bitmap.allocationByteCount
      is CacheEntry.Backdrop ->
        value.pair.sharp.allocationByteCount + value.pair.blurred.allocationByteCount
    }
  }

  private val inflight = ConcurrentHashMap<CacheKey, Deferred<CacheEntry?>>()

  fun configure(context: Context) {
    if (!configured.compareAndSet(false, true)) return
    // Register on applicationContext so the process-wide trim callback never
    // retains a destroyed Activity or View context.
    val appContext = context.applicationContext ?: context
    val activityManager = appContext.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
    if (activityManager != null) {
      val memInfo = ActivityManager.MemoryInfo()
      activityManager.getMemoryInfo(memInfo)
      val targetBytes = resolveHeroCacheBytes(
        isLowRamDevice = activityManager.isLowRamDevice,
        totalRamBytes = memInfo.totalMem
      )
      if (targetBytes != cache.maxSize()) {
        cache.resize(targetBytes)
      }
    }
    appContext.registerComponentCallbacks(
      object : ComponentCallbacks2 {
        override fun onTrimMemory(level: Int) {
          when (resolveHeroCacheTrimAction(level)) {
            HeroCacheTrimAction.EVICT_ALL -> cache.evictAll()
            HeroCacheTrimAction.TRIM_HALF -> cache.trimToSize(cache.maxSize() / 2)
            HeroCacheTrimAction.NONE -> Unit
          }
        }

        override fun onConfigurationChanged(newConfig: Configuration) = Unit

        @Suppress("OVERRIDE_DEPRECATION")
        override fun onLowMemory() {
          cache.evictAll()
        }
      }
    )
  }

  fun cached(url: String): Bitmap? =
    (cache.get(CacheKey(url, target = null)) as? CacheEntry.Image)?.bitmap

  fun cachedBackdrop(url: String, target: HeroImageTarget): HeroBackdropPair? =
    (cache.get(CacheKey(url, target)) as? CacheEntry.Backdrop)?.pair

  suspend fun load(
    url: String,
    headers: Map<String, String>
  ): Bitmap? = (loadEntry(CacheKey(url, target = null), headers) as? CacheEntry.Image)?.bitmap

  suspend fun loadBackdrop(
    url: String,
    headers: Map<String, String>,
    target: HeroImageTarget
  ): HeroBackdropPair? =
    (loadEntry(CacheKey(url, target), headers) as? CacheEntry.Backdrop)?.pair

  /** Starts a best-effort load without suspending the caller. */
  fun prefetch(
    url: String?,
    headers: Map<String, String>
  ) {
    prefetchEntry(url, headers, target = null)
  }

  /** Starts a best-effort paired sharp/blurred backdrop decode. */
  fun prefetchBackdrop(
    url: String?,
    headers: Map<String, String>,
    target: HeroImageTarget
  ) {
    prefetchEntry(url, headers, target)
  }

  private fun prefetchEntry(
    url: String?,
    headers: Map<String, String>,
    target: HeroImageTarget?
  ) {
    if (url.isNullOrEmpty()) return
    val key = CacheKey(url, target)
    if (cache.get(key) != null || inflight.containsKey(key)) return
    scope.launch {
      loadEntry(key, headers)
    }
  }

  private suspend fun loadEntry(key: CacheKey, headers: Map<String, String>): CacheEntry? {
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

  private fun fetch(key: CacheKey, headers: Map<String, String>): CacheEntry? {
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
        val target = key.target
        val decoded: CacheEntry? = if (target == null) {
          decodeImage(bytes, target = null)?.let(CacheEntry::Image)
        } else {
          decodeBackdropPair(bytes, target)?.let(CacheEntry::Backdrop)
        }
        decoded?.also { cache.put(key, it) }
      } finally {
        connection.disconnect()
      }
    } catch (_: Exception) {
      null
    } finally {
      inflight.remove(key)
    }
  }

  private fun decodeBackdropPair(bytes: ByteArray, target: HeroImageTarget): HeroBackdropPair? {
    val sharp = decodeImage(bytes, target) ?: return null
    val blurred = decodeBlurredHeroBackdrop(bytes, target)
    if (blurred == null) {
      sharp.recycle()
      return null
    }
    return HeroBackdropPair(sharp = sharp, blurred = blurred)
  }
}

// The app's minSdkVersion is 26 (app.json), so Bitmap.Config.HARDWARE is
// always defined on every supported device.
private fun decodeImage(bytes: ByteArray, target: HeroImageTarget?): Bitmap? =
  decodeHeroImageBytes(bytes, target, Bitmap.Config.HARDWARE)
    ?: decodeHeroImageBytes(bytes, target, Bitmap.Config.ARGB_8888)

internal fun decodeSoftwareHeroImage(bytes: ByteArray, target: HeroImageTarget): Bitmap? =
  decodeHeroImageBytes(bytes, target, Bitmap.Config.ARGB_8888)

private fun decodeHeroImageBytes(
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

@RequiresApi(Build.VERSION_CODES.P)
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
  val regionDecoder = try {
    BitmapRegionDecoder.newInstance(bytes, 0, bytes.size, true)
  } catch (_: Exception) {
    null
  }
  if (regionDecoder == null) {
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
  }
  return try {
    regionDecoder.decodeRegion(crop.sourceCrop.toAndroidRect(), options)
  } finally {
    regionDecoder.recycle()
  }
}

private fun HeroCropBounds.toAndroidRect(): Rect = Rect(left, top, right, bottom)
