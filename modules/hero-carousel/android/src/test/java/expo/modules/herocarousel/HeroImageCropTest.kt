package expo.modules.herocarousel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HeroImageCropTest {
  @Test
  fun aWideBackdropIsCenterCroppedToThePortraitishViewport() {
    val crop = computeHeroImageCrop(
      sourceWidthPx = 1920,
      sourceHeightPx = 1080,
      viewportWidthPx = 1080,
      viewportHeightPx = 1014
    )!!

    assertEquals(HeroCropBounds(left = 385, top = 0, right = 1535, bottom = 1080), crop.sourceCrop)
    assertEquals(1080, crop.targetWidthPx)
    assertEquals(1014, crop.targetHeightPx)
  }

  @Test
  fun aSquareBackdropIsCenterCroppedVerticallyWithoutUpscaling() {
    val crop = computeHeroImageCrop(
      sourceWidthPx = 1000,
      sourceHeightPx = 1000,
      viewportWidthPx = 1080,
      viewportHeightPx = 1014
    )!!

    assertEquals(HeroCropBounds(left = 0, top = 30, right = 1000, bottom = 969), crop.sourceCrop)
    assertEquals(1000, crop.targetWidthPx)
    assertEquals(939, crop.targetHeightPx)
  }

  @Test
  fun theScaledCropUsesImageDecoderOutputCoordinates() {
    val crop = computeHeroImageCrop(
      sourceWidthPx = 1920,
      sourceHeightPx = 1080,
      viewportWidthPx = 1080,
      viewportHeightPx = 1014
    )!!

    assertEquals(1803, crop.scaledWidthPx)
    assertEquals(1014, crop.scaledHeightPx)
    assertEquals(HeroCropBounds(left = 361, top = 0, right = 1441, bottom = 1014), crop.scaledCrop)
  }

  @Test
  fun aPortraitBackdropIsCenterCroppedToTheViewportAspect() {
    val crop = computeHeroImageCrop(
      sourceWidthPx = 1080,
      sourceHeightPx = 1920,
      viewportWidthPx = 1080,
      viewportHeightPx = 1014
    )!!

    assertEquals(HeroCropBounds(left = 0, top = 453, right = 1080, bottom = 1467), crop.sourceCrop)
    assertEquals(1080, crop.targetWidthPx)
    assertEquals(1014, crop.targetHeightPx)
  }

  @Test
  fun aBackdropSmallerThanTheViewportIsCroppedWithoutUpscaling() {
    val crop = computeHeroImageCrop(
      sourceWidthPx = 800,
      sourceHeightPx = 450,
      viewportWidthPx = 1080,
      viewportHeightPx = 1014
    )!!

    assertEquals(HeroCropBounds(left = 160, top = 0, right = 639, bottom = 450), crop.sourceCrop)
    assertEquals(479, crop.targetWidthPx)
    assertEquals(450, crop.targetHeightPx)
    assertEquals(crop.sourceCrop, crop.scaledCrop)
  }

  @Test
  fun nearbyViewportSizesShareOneDecodeTarget() {
    assertEquals(HeroImageTarget(1344, 896), quantizedHeroImageTarget(1281, 833))
    assertEquals(HeroImageTarget(1344, 896), quantizedHeroImageTarget(1344, 896))
  }

  @Test
  fun invalidDimensionsHaveNoCrop() {
    assertNull(computeHeroImageCrop(0, 1080, 1080, 1014))
    assertNull(computeHeroImageCrop(1920, 0, 1080, 1014))
    assertNull(computeHeroImageCrop(1920, 1080, 0, 1014))
    assertNull(computeHeroImageCrop(1920, 1080, 1080, 0))
    assertNull(computeHeroImageCrop(-1920, 1080, 1080, 1014))
  }

  @Test
  fun theRegionSampleSizeNeverDropsBelowTheTarget() {
    val crop = computeHeroImageCrop(
      sourceWidthPx = 3840,
      sourceHeightPx = 2160,
      viewportWidthPx = 1080,
      viewportHeightPx = 1014
    )!!

    assertEquals(2, crop.regionSampleSize)
  }

  @Test
  fun aCropThatAlreadyAvoidsUpscalingKeepsSampleSizeOne() {
    val crop = computeHeroImageCrop(
      sourceWidthPx = 800,
      sourceHeightPx = 450,
      viewportWidthPx = 1080,
      viewportHeightPx = 1014
    )!!

    assertEquals(1, crop.regionSampleSize)
  }
}
