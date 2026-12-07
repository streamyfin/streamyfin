package expo.modules.herocarousel

import android.graphics.Bitmap

private const val BOX_BLUR_PASSES = 3
private const val BACKDROP_BLUR_DOWNSCALE = 8
private const val BACKDROP_BLUR_RADIUS_PX = 4

/**
 * Decodes the cropped backdrop small enough that blurring it is a one-time
 * image-load cost rather than per-frame GPU work. The blurred copy stays in
 * software memory only long enough to read, blur, and write its pixels; the
 * bitmap handed to Compose is hardware-backed whenever the device allows it.
 */
internal fun decodeBlurredHeroBackdrop(
  bytes: ByteArray,
  target: HeroImageTarget
): Bitmap? {
  if (target.widthPx <= 0 || target.heightPx <= 0) return null

  val blurredTarget = HeroImageTarget(
    widthPx = (target.widthPx + BACKDROP_BLUR_DOWNSCALE - 1) / BACKDROP_BLUR_DOWNSCALE,
    heightPx = (target.heightPx + BACKDROP_BLUR_DOWNSCALE - 1) / BACKDROP_BLUR_DOWNSCALE
  )
  val decoded = decodeSoftwareHeroImage(bytes, blurredTarget) ?: return null
  val width = decoded.width
  val height = decoded.height

  val software = try {
    val pixels = IntArray(width * height)
    decoded.getPixels(pixels, 0, width, 0, 0, width, height)
    val blurredPixels = blurHeroArgbPixels(
      pixels,
      width = width,
      height = height,
      radius = BACKDROP_BLUR_RADIUS_PX
    )
    Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply {
      setPixels(blurredPixels, 0, width, 0, 0, width, height)
    }
  } catch (_: Exception) {
    null
  } finally {
    decoded.recycle()
  } ?: return null

  // The app's minSdkVersion is 26 (app.json), so Bitmap.Config.HARDWARE is
  // always defined on every supported device.
  val hardware = try {
    software.copy(Bitmap.Config.HARDWARE, false)
  } catch (_: Exception) {
    null
  }
  return if (hardware != null) {
    software.recycle()
    hardware
  } else {
    software
  }
}

/**
 * Three passes of a separable box blur approximate the Gaussian material the
 * info panel needs, while staying small enough to run once during image load.
 * Edge indices are clamped rather than treated as transparent black, so the
 * low-resolution result keeps opaque borders when it is scaled back up.
 */
internal fun blurHeroArgbPixels(
  pixels: IntArray,
  width: Int,
  height: Int,
  radius: Int,
  passes: Int = BOX_BLUR_PASSES
): IntArray {
  require(width > 0 && height > 0 && pixels.size == width * height) {
    "Pixel dimensions must match the ARGB buffer"
  }
  if (radius <= 0 || passes <= 0) return pixels.copyOf()

  val input = pixels.copyOf()
  val output = IntArray(pixels.size)
  repeat(passes) {
    boxBlurHorizontal(input, output, width, height, radius)
    boxBlurVertical(output, input, width, height, radius)
  }
  return input
}

private fun boxBlurHorizontal(
  source: IntArray,
  destination: IntArray,
  width: Int,
  height: Int,
  radius: Int
) {
  val kernelSize = radius * 2 + 1
  for (y in 0 until height) {
    val row = y * width
    var alphaSum = 0
    var redSum = 0
    var greenSum = 0
    var blueSum = 0

    for (offset in -radius..radius) {
      val pixel = source[row + offset.coerceIn(0, width - 1)]
      alphaSum += pixel ushr 24
      redSum += (pixel ushr 16) and 0xFF
      greenSum += (pixel ushr 8) and 0xFF
      blueSum += pixel and 0xFF
    }

    for (x in 0 until width) {
      destination[row + x] = packArgb(
        alphaSum, redSum, greenSum, blueSum, kernelSize
      )

      val removePixel = source[row + (x - radius).coerceIn(0, width - 1)]
      alphaSum -= removePixel ushr 24
      redSum -= (removePixel ushr 16) and 0xFF
      greenSum -= (removePixel ushr 8) and 0xFF
      blueSum -= removePixel and 0xFF

      val addPixel = source[row + (x + radius + 1).coerceIn(0, width - 1)]
      alphaSum += addPixel ushr 24
      redSum += (addPixel ushr 16) and 0xFF
      greenSum += (addPixel ushr 8) and 0xFF
      blueSum += addPixel and 0xFF
    }
  }
}

private fun boxBlurVertical(
  source: IntArray,
  destination: IntArray,
  width: Int,
  height: Int,
  radius: Int
) {
  val kernelSize = radius * 2 + 1
  for (x in 0 until width) {
    var alphaSum = 0
    var redSum = 0
    var greenSum = 0
    var blueSum = 0

    for (offset in -radius..radius) {
      val pixel = source[offset.coerceIn(0, height - 1) * width + x]
      alphaSum += pixel ushr 24
      redSum += (pixel ushr 16) and 0xFF
      greenSum += (pixel ushr 8) and 0xFF
      blueSum += pixel and 0xFF
    }

    for (y in 0 until height) {
      destination[y * width + x] = packArgb(
        alphaSum, redSum, greenSum, blueSum, kernelSize
      )

      val removePixel = source[(y - radius).coerceIn(0, height - 1) * width + x]
      alphaSum -= removePixel ushr 24
      redSum -= (removePixel ushr 16) and 0xFF
      greenSum -= (removePixel ushr 8) and 0xFF
      blueSum -= removePixel and 0xFF

      val addPixel = source[(y + radius + 1).coerceIn(0, height - 1) * width + x]
      alphaSum += addPixel ushr 24
      redSum += (addPixel ushr 16) and 0xFF
      greenSum += (addPixel ushr 8) and 0xFF
      blueSum += addPixel and 0xFF
    }
  }
}

private fun packArgb(
  alphaSum: Int,
  redSum: Int,
  greenSum: Int,
  blueSum: Int,
  kernelSize: Int
): Int {
  val halfKernel = kernelSize / 2
  val alpha = (alphaSum + halfKernel) / kernelSize
  val red = (redSum + halfKernel) / kernelSize
  val green = (greenSum + halfKernel) / kernelSize
  val blue = (blueSum + halfKernel) / kernelSize
  return (alpha shl 24) or (red shl 16) or (green shl 8) or blue
}
