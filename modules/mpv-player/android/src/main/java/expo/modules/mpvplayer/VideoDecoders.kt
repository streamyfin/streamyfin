@file:OptIn(androidx.media3.common.util.UnstableApi::class)

package expo.modules.mpvplayer

import android.media.MediaCodecInfo.CodecProfileLevel as Level
import androidx.media3.common.MimeTypes
import androidx.media3.exoplayer.mediacodec.MediaCodecUtil

private const val WIDTH_8K = 7680
private const val HEIGHT_8K = 4320

// The usual rates, highest first: a decoder answers for one rate at a time.
private val frameRates = listOf(120, 60, 30, 24)

/** One hardware decoder: its (profile, level) entries, and whether it takes 8K at a rate. */
internal class HardwareDecoder(
    val profileLevels: List<Pair<Int, Int>>,
    private val takes8kAt: (frameRate: Int) -> Boolean,
) {
    fun declares(profile: Int) = profileLevels.any { it.first == profile }

    fun max8kFrameRate() = frameRates.firstOrNull(takes8kAt) ?: 0
}

/**
 * `VideoDecoders` in utils/profiles/codecSupport.ts. FFmpeg opens the first hardware decoder that
 * declares the file's profile, so that one answers alone, however capable the next is.
 */
internal fun videoDecoders(
    hevc: List<HardwareDecoder> = emptyList(),
    av1: List<HardwareDecoder> = emptyList(),
    vp9: List<HardwareDecoder> = emptyList(),
): Map<String, Any?> {
    // Main 10 first, as on iOS: the answer covers 8 and 10-bit files alike.
    val hevcDecoder = hevc.firstOrNull { it.declares(Level.HEVCProfileMain10) }
        ?: hevc.firstOrNull { it.declares(Level.HEVCProfileMain) }
    return mapOf(
        "hevcLevel" to hevcDecoder?.let { highestHevcLevel(it.profileLevels) },
        "max8kFrameRate" to mapOf(
            "hevc" to (hevcDecoder?.max8kFrameRate() ?: 0),
            "av1" to (av1.firstOrNull()?.max8kFrameRate() ?: 0),
            "vp9" to (vp9.firstOrNull()?.max8kFrameRate() ?: 0),
        ),
    )
}

/** What this device's decoders declare, or null when its codec list does not load. */
internal fun deviceVideoDecoders(): Map<String, Any?>? =
    try {
        videoDecoders(
            hevc = hardwareDecoders(MimeTypes.VIDEO_H265),
            av1 = hardwareDecoders(MimeTypes.VIDEO_AV1),
            vp9 = hardwareDecoders(MimeTypes.VIDEO_VP9),
        )
    } catch (e: Exception) {
        null
    }

private fun hardwareDecoders(mimeType: String): List<HardwareDecoder> =
    MediaCodecUtil.getDecoderInfos(mimeType, /* secure= */ false, /* tunneling= */ false)
        .filter { it.hardwareAccelerated && !it.softwareOnly }
        .map { info ->
            HardwareDecoder(info.profileLevels.map { it.profile to it.level }) { frameRate ->
                // Media3 trusts the maker's performance points, which a 32-bit process, held to
                // 4096x4096, cannot reach: the size is asked on its own.
                info.capabilities?.videoCapabilities?.isSizeSupported(WIDTH_8K, HEIGHT_8K) == true &&
                    info.isVideoSizeAndRateSupported(WIDTH_8K, HEIGHT_8K, frameRate.toDouble())
            }
        }
