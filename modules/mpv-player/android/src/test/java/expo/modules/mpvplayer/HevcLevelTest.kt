package expo.modules.mpvplayer

import android.media.MediaCodecInfo.CodecProfileLevel as Level
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HevcLevelTest {
    @Test fun theHighestLevelAcrossProfilesAndTiersWins() {
        assertEquals(
            183,
            highestHevcLevel(
                listOf(
                    Level.HEVCProfileMain to Level.HEVCMainTierLevel51,
                    Level.HEVCProfileMain10 to Level.HEVCHighTierLevel61,
                    Level.HEVCProfileMain to Level.HEVCHighTierLevel52,
                ),
            ),
        )
    }

    @Test fun mainAndHighTierOfALevelAreTheSameNumber() {
        assertEquals(186, highestHevcLevel(listOf(Level.HEVCProfileMain to Level.HEVCMainTierLevel62)))
        assertEquals(186, highestHevcLevel(listOf(Level.HEVCProfileMain to Level.HEVCHighTierLevel62)))
    }

    @Test fun otherProfilesAndUnknownLevelsDoNotCount() {
        assertNull(highestHevcLevel(listOf(Level.HEVCProfileMainStill to Level.HEVCMainTierLevel62)))
        assertNull(highestHevcLevel(listOf(Level.HEVCProfileMain to 0x40000000)))
        assertNull(highestHevcLevel(emptyList()))
    }
}
