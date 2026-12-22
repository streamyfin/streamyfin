package expo.modules.mpvplayer

import android.media.MediaCodecInfo.CodecProfileLevel as Level

// MediaCodec names a level by a bit flag per tier; Jellyfin counts level_idc (30 x the level).
private val levelIdc = mapOf(
    Level.HEVCMainTierLevel1 to 30, Level.HEVCHighTierLevel1 to 30,
    Level.HEVCMainTierLevel2 to 60, Level.HEVCHighTierLevel2 to 60,
    Level.HEVCMainTierLevel21 to 63, Level.HEVCHighTierLevel21 to 63,
    Level.HEVCMainTierLevel3 to 90, Level.HEVCHighTierLevel3 to 90,
    Level.HEVCMainTierLevel31 to 93, Level.HEVCHighTierLevel31 to 93,
    Level.HEVCMainTierLevel4 to 120, Level.HEVCHighTierLevel4 to 120,
    Level.HEVCMainTierLevel41 to 123, Level.HEVCHighTierLevel41 to 123,
    Level.HEVCMainTierLevel5 to 150, Level.HEVCHighTierLevel5 to 150,
    Level.HEVCMainTierLevel51 to 153, Level.HEVCHighTierLevel51 to 153,
    Level.HEVCMainTierLevel52 to 156, Level.HEVCHighTierLevel52 to 156,
    Level.HEVCMainTierLevel6 to 180, Level.HEVCHighTierLevel6 to 180,
    Level.HEVCMainTierLevel61 to 183, Level.HEVCHighTierLevel61 to 183,
    Level.HEVCMainTierLevel62 to 186, Level.HEVCHighTierLevel62 to 186,
)

/** The highest level_idc among a decoder's (profile, level) entries for Main and Main 10. */
internal fun highestHevcLevel(profileLevels: List<Pair<Int, Int>>): Int? =
    profileLevels
        .filter { (profile, _) -> profile == Level.HEVCProfileMain || profile == Level.HEVCProfileMain10 }
        .mapNotNull { (_, level) -> levelIdc[level] }
        .maxOrNull()
