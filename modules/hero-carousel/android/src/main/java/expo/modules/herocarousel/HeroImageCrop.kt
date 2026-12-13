package expo.modules.herocarousel

import kotlin.math.roundToInt

/** Pure JVM crop bounds; converted to `android.graphics.Rect` only at decode time. */
internal data class HeroCropBounds(
  val left: Int,
  val top: Int,
  val right: Int,
  val bottom: Int
) {
  val width: Int get() = right - left
  val height: Int get() = bottom - top
}

internal data class HeroImageTarget(
  val widthPx: Int,
  val heightPx: Int
)

private const val TARGET_STEP_PX = 64

/**
 * Rounds a viewport up to the next step, as iOS does. Targets are cache keys, so
 * an exact size would reload every backdrop for each pixel of a window resize.
 */
internal fun quantizedHeroImageTarget(widthPx: Int, heightPx: Int): HeroImageTarget =
  HeroImageTarget(widthPx = roundUpToStep(widthPx), heightPx = roundUpToStep(heightPx))

private fun roundUpToStep(px: Int): Int = (px + TARGET_STEP_PX - 1) / TARGET_STEP_PX * TARGET_STEP_PX

internal data class HeroImageCrop(
  /** Original-encoded-pixel crop, used by `BitmapRegionDecoder`. */
  val sourceCrop: HeroCropBounds,
  /** Full-image dimensions after the uniform decode scale, used by `ImageDecoder.setTargetSize`. */
  val scaledWidthPx: Int,
  val scaledHeightPx: Int,
  /** Crop inside the scaled image, the coordinate space `ImageDecoder.setCrop` requires. */
  val scaledCrop: HeroCropBounds
) {
  val targetWidthPx: Int get() = scaledCrop.width
  val targetHeightPx: Int get() = scaledCrop.height

  /** Largest power-of-two region sample that still decodes at or above the target. */
  val regionSampleSize: Int
    get() {
      var sampleSize = 1
      while (sampleSize <= Int.MAX_VALUE / 2) {
        val next = sampleSize * 2
        if (sourceCrop.width / next < targetWidthPx ||
          sourceCrop.height / next < targetHeightPx
        ) {
          break
        }
        sampleSize = next
      }
      return sampleSize
    }
}

internal fun computeHeroImageCrop(
  sourceWidthPx: Int,
  sourceHeightPx: Int,
  viewportWidthPx: Int,
  viewportHeightPx: Int
): HeroImageCrop? {
  if (sourceWidthPx <= 0 || sourceHeightPx <= 0 || viewportWidthPx <= 0 || viewportHeightPx <= 0) {
    return null
  }

  val sourceIsWider = sourceWidthPx.toLong() * viewportHeightPx >
    sourceHeightPx.toLong() * viewportWidthPx
  val cropWidth: Int
  val cropHeight: Int
  if (sourceIsWider) {
    cropWidth = (sourceHeightPx.toDouble() * viewportWidthPx / viewportHeightPx)
      .roundToInt()
      .coerceIn(1, sourceWidthPx)
    cropHeight = sourceHeightPx
  } else {
    cropWidth = sourceWidthPx
    cropHeight = (sourceWidthPx.toDouble() * viewportHeightPx / viewportWidthPx)
      .roundToInt()
      .coerceIn(1, sourceHeightPx)
  }

  val left = (sourceWidthPx - cropWidth) / 2
  val top = (sourceHeightPx - cropHeight) / 2
  val coverScale = maxOf(
    viewportWidthPx / sourceWidthPx.toFloat(),
    viewportHeightPx / sourceHeightPx.toFloat()
  )
  val upscaleRequired = coverScale > 1f
  val outputWidth = if (upscaleRequired) cropWidth else viewportWidthPx
  val outputHeight = if (upscaleRequired) cropHeight else viewportHeightPx
  val decodeScale = minOf(1f, coverScale)
  val scaledWidth = (sourceWidthPx * decodeScale).roundToInt()
    .coerceAtLeast(outputWidth)
    .coerceAtLeast(1)
  val scaledHeight = (sourceHeightPx * decodeScale).roundToInt()
    .coerceAtLeast(outputHeight)
    .coerceAtLeast(1)
  val scaledLeft = (scaledWidth - outputWidth) / 2
  val scaledTop = (scaledHeight - outputHeight) / 2
  return HeroImageCrop(
    sourceCrop = HeroCropBounds(left, top, left + cropWidth, top + cropHeight),
    scaledWidthPx = scaledWidth,
    scaledHeightPx = scaledHeight,
    scaledCrop = HeroCropBounds(
      scaledLeft,
      scaledTop,
      scaledLeft + outputWidth,
      scaledTop + outputHeight
    )
  )
}
