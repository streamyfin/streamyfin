package expo.modules.herocarousel

import android.content.ComponentCallbacks2

// 64 MiB matches the iOS loader and holds all 10 hero slides; lower tiers
// scale down on <= 2 GiB (Android Go / low-RAM) and <= 4 GiB phones to avoid
// GPU memory pressure and LMK kills.
private const val HERO_CACHE_BYTES_LOW_MEMORY = 16 * 1024 * 1024
private const val HERO_CACHE_BYTES_MEDIUM_MEMORY = 32 * 1024 * 1024
internal const val HERO_CACHE_BYTES_STANDARD = 64 * 1024 * 1024

private const val TWO_GIB_BYTES = 2L * 1024L * 1024L * 1024L
private const val FOUR_GIB_BYTES = 4L * 1024L * 1024L * 1024L

internal enum class HeroCacheTrimAction {
  NONE,
  TRIM_HALF,
  EVICT_ALL
}

/**
 * Computes the in-memory hero bitmap cache cap from device RAM rather than
 * Java heap: `Bitmap.Config.HARDWARE` pixels live in graphic/native memory,
 * and Android's default heap cap stays ~256 MiB even on 12–16 GiB flagships.
 * Non-positive `totalRamBytes` (unavailable `MemoryInfo`) keeps the standard
 * cap when the OS has not flagged `isLowRamDevice`.
 */
internal fun resolveHeroCacheBytes(
  isLowRamDevice: Boolean,
  totalRamBytes: Long
): Int = when {
  isLowRamDevice || totalRamBytes in 1L..TWO_GIB_BYTES -> HERO_CACHE_BYTES_LOW_MEMORY
  totalRamBytes in (TWO_GIB_BYTES + 1L)..FOUR_GIB_BYTES -> HERO_CACHE_BYTES_MEDIUM_MEMORY
  else -> HERO_CACHE_BYTES_STANDARD
}

@Suppress("DEPRECATION")
internal fun resolveHeroCacheTrimAction(level: Int): HeroCacheTrimAction = when (level) {
  ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL,
  ComponentCallbacks2.TRIM_MEMORY_COMPLETE -> HeroCacheTrimAction.EVICT_ALL

  ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW,
  ComponentCallbacks2.TRIM_MEMORY_MODERATE,
  ComponentCallbacks2.TRIM_MEMORY_BACKGROUND -> HeroCacheTrimAction.TRIM_HALF

  else -> HeroCacheTrimAction.NONE
}
