package expo.modules.herocarousel

import android.content.ComponentCallbacks2
import org.junit.Assert.assertEquals
import org.junit.Test

class HeroImageCacheSizingTest {
  private val mib = 1024 * 1024
  private val gib = 1024L * 1024L * 1024L

  @Test
  fun lowRamFlagOverridesLargeTotalRam() {
    assertEquals(
      16 * mib,
      resolveHeroCacheBytes(isLowRamDevice = true, totalRamBytes = 16L * gib)
    )
    assertEquals(
      16 * mib,
      resolveHeroCacheBytes(isLowRamDevice = true, totalRamBytes = 0L)
    )
  }

  @Test
  fun oneToTwoGibDevicesUse16MiBCache() {
    assertEquals(
      16 * mib,
      resolveHeroCacheBytes(isLowRamDevice = false, totalRamBytes = 1L)
    )
    assertEquals(
      16 * mib,
      resolveHeroCacheBytes(isLowRamDevice = false, totalRamBytes = 1L * gib)
    )
    assertEquals(
      16 * mib,
      resolveHeroCacheBytes(isLowRamDevice = false, totalRamBytes = 2L * gib)
    )
  }

  @Test
  fun overTwoToFourGibDevicesUse32MiBCache() {
    assertEquals(
      32 * mib,
      resolveHeroCacheBytes(isLowRamDevice = false, totalRamBytes = 2L * gib + 1L)
    )
    assertEquals(
      32 * mib,
      resolveHeroCacheBytes(isLowRamDevice = false, totalRamBytes = 3L * gib)
    )
    assertEquals(
      32 * mib,
      resolveHeroCacheBytes(isLowRamDevice = false, totalRamBytes = 4L * gib)
    )
  }

  @Test
  fun overFourGibDevicesUse64MiBCache() {
    assertEquals(
      64 * mib,
      resolveHeroCacheBytes(isLowRamDevice = false, totalRamBytes = 4L * gib + 1L)
    )
    assertEquals(
      64 * mib,
      resolveHeroCacheBytes(isLowRamDevice = false, totalRamBytes = 6L * gib)
    )
    assertEquals(
      64 * mib,
      resolveHeroCacheBytes(isLowRamDevice = false, totalRamBytes = 16L * gib)
    )
  }

  // Unavailable MemoryInfo should not throttle standard devices that the OS
  // has not marked as low-RAM.
  @Test
  fun nonPositiveTotalRamFallsBackTo64MiBWhenNotLowRam() {
    assertEquals(
      64 * mib,
      resolveHeroCacheBytes(isLowRamDevice = false, totalRamBytes = 0L)
    )
    assertEquals(
      64 * mib,
      resolveHeroCacheBytes(isLowRamDevice = false, totalRamBytes = -1L)
    )
  }

  @Suppress("DEPRECATION")
  @Test
  fun criticalAndCompleteTrimLevelsEvictAll() {
    assertEquals(
      HeroCacheTrimAction.EVICT_ALL,
      resolveHeroCacheTrimAction(ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL)
    )
    assertEquals(
      HeroCacheTrimAction.EVICT_ALL,
      resolveHeroCacheTrimAction(ComponentCallbacks2.TRIM_MEMORY_COMPLETE)
    )
  }

  @Suppress("DEPRECATION")
  @Test
  fun runningLowModerateAndBackgroundTrimLevelsTrimHalf() {
    assertEquals(
      HeroCacheTrimAction.TRIM_HALF,
      resolveHeroCacheTrimAction(ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW)
    )
    assertEquals(
      HeroCacheTrimAction.TRIM_HALF,
      resolveHeroCacheTrimAction(ComponentCallbacks2.TRIM_MEMORY_MODERATE)
    )
    assertEquals(
      HeroCacheTrimAction.TRIM_HALF,
      resolveHeroCacheTrimAction(ComponentCallbacks2.TRIM_MEMORY_BACKGROUND)
    )
  }

  @Suppress("DEPRECATION")
  @Test
  fun uiHiddenRunningModerateAndUnknownTrimLevelsTakeNoAction() {
    assertEquals(
      HeroCacheTrimAction.NONE,
      resolveHeroCacheTrimAction(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN)
    )
    assertEquals(
      HeroCacheTrimAction.NONE,
      resolveHeroCacheTrimAction(ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE)
    )
    assertEquals(
      HeroCacheTrimAction.NONE,
      resolveHeroCacheTrimAction(0)
    )
  }
}
