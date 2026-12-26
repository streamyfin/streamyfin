package expo.modules.herocarousel

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class HeroBlurTest {
  @Test
  fun uniformPixelsStayUniform() {
    val pixels = IntArray(12) { 0x80345678.toInt() }

    val blurred = blurHeroArgbPixels(pixels, width = 4, height = 3, radius = 2)

    assertArrayEquals(pixels, blurred)
  }

  @Test
  fun aSharpEdgeSoftensMonotonicallyAcrossPasses() {
    val width = 24
    val edge = width / 2
    val pixels = IntArray(width * 3) { index ->
      if (index % width < edge) 0xFF000000.toInt() else 0xFFFFFFFF.toInt()
    }

    val passResults = (1..3).map { passes ->
      blurHeroArgbPixels(pixels, width = width, height = 3, radius = 3, passes = passes)
        .take(width)
        .map { (it ushr 16) and 0xFF }
    }

    for (redValues in passResults) {
      assertTrue(redValues.take(edge).any { it in 1..254 })
      assertTrue(redValues.drop(edge).any { it in 1..254 })
      assertTrue(redValues.zipWithNext().all { (left, right) -> right >= left })
    }

    val intermediateCounts = passResults.map { row ->
      row.count { it in 1..254 }
    }
    assertTrue(intermediateCounts[0] < intermediateCounts[1])
    assertTrue(intermediateCounts[1] < intermediateCounts[2])

    val maxGradients = passResults.map { row ->
      row.zipWithNext().maxOf { (left, right) -> right - left }
    }
    assertTrue(maxGradients[0] >= maxGradients[1])
    assertTrue(maxGradients[1] > maxGradients[2])

    val verticalPixels = IntArray(3 * width) { index ->
      val y = index / 3
      if (y < edge) 0xFF000000.toInt() else 0xFFFFFFFF.toInt()
    }
    val verticalRed = blurHeroArgbPixels(verticalPixels, width = 3, height = width, radius = 3)
      .filterIndexed { index, _ -> index % 3 == 0 }
      .map { (it ushr 16) and 0xFF }
    assertTrue(verticalRed.take(edge).any { it in 1..254 })
    assertTrue(verticalRed.drop(edge).any { it in 1..254 })
    assertTrue(verticalRed.zipWithNext().all { (top, bottom) -> bottom >= top })
  }

  @Test
  fun aNonPositiveRadiusLeavesPixelsUntouched() {
    val pixels = intArrayOf(
      0xFF112233.toInt(), 0x80445566.toInt(),
      0xFF778899.toInt(), 0xFF000000.toInt()
    )

    assertArrayEquals(pixels, blurHeroArgbPixels(pixels, width = 2, height = 2, radius = 0))
    assertArrayEquals(pixels, blurHeroArgbPixels(pixels, width = 2, height = 2, radius = -3))
  }

  @Test
  fun tinyImagesClampEdgesInsteadOfSamplingTransparency() {
    val oneByOne = intArrayOf(0xFF336699.toInt())
    val twoByTwo = IntArray(4) { 0xFF336699.toInt() }
    val narrow = IntArray(12) { 0xFFF4F0E8.toInt() }
    val mixedOpaque = intArrayOf(
      0xFF000000.toInt(), 0xFFFFFFFF.toInt(),
      0xFFFF0000.toInt(), 0xFF0000FF.toInt()
    )

    assertArrayEquals(oneByOne, blurHeroArgbPixels(oneByOne, width = 1, height = 1, radius = 4))
    assertArrayEquals(twoByTwo, blurHeroArgbPixels(twoByTwo, width = 2, height = 2, radius = 4))
    assertArrayEquals(narrow, blurHeroArgbPixels(narrow, width = 2, height = 6, radius = 5))

    val blurredMixed = blurHeroArgbPixels(mixedOpaque, width = 2, height = 2, radius = 4)
    assertTrue(blurredMixed.all { (it ushr 24) == 0xFF })
  }
}
