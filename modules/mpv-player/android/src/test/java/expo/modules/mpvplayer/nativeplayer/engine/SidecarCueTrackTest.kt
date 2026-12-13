@file:OptIn(androidx.media3.common.util.UnstableApi::class)

package expo.modules.mpvplayer.nativeplayer.engine

import androidx.media3.common.C
import androidx.media3.common.text.Cue
import androidx.media3.extractor.text.CuesWithTiming
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Unit tests for [SidecarCueTrack] against the shared subtitle fixtures.
 * Robolectric provides the Android text/span primitives that Media3's SSA and
 * SubRip parsers call during parsing.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SidecarCueTrackTest {
    private val fixturesDir = File(
        System.getProperty("nativeSubtitleFixtures")
            ?: error("nativeSubtitleFixtures is not set"),
    )

    private fun fixtureBytes(name: String): ByteArray = File(fixturesDir, name).readBytes()

    private fun cueTexts(cues: List<Cue>): List<String> = cues.map { it.text?.toString() ?: "" }

    @Test
    fun parsesViewportAssFixture() {
        val track = SidecarCueTrack.parse(fixtureBytes("viewport.ass"), "text/x-ssa")
        assertNotNull(track)
        track!!

        val firstCues = track.cuesAt(0L)
        assertEquals(1, firstCues.size)
        val firstText = firstCues.single().text?.toString() ?: ""
        assertTrue("expected line break from \\N in first cue: $firstText", firstText.contains('\n'))
        assertEquals(firstText, track.cuesAt(5_000_000L).single().text?.toString())
        assertEquals(10_000_000L, track.nextBoundaryAfter(0L))

        val secondCues = track.cuesAt(10_000_000L)
        assertEquals(1, secondCues.size)
        val topCue = secondCues.single()
        assertEquals(
            "Top-aligned dialogue keeps its original color and margin.",
            topCue.text?.toString(),
        )
        // SSA alignment 8 (top-center) anchors the cue to the top edge of the viewport.
        assertEquals(Cue.ANCHOR_TYPE_START, topCue.lineAnchor)
        assertEquals(Cue.LINE_TYPE_FRACTION, topCue.lineType)
        assertTrue("expected top-half line position, got ${topCue.line}", topCue.line in 0f..0.25f)
        assertEquals(Cue.ANCHOR_TYPE_MIDDLE, topCue.positionAnchor)
        assertEquals(20_000_000L, track.nextBoundaryAfter(10_000_000L))

        assertEquals(emptyList<Cue>(), track.cuesAt(20_000_000L))
        assertNull(track.nextBoundaryAfter(20_000_000L))
    }

    @Test
    fun resolvesBoundariesOverlapsGapsAndBackwardSeeksFromSidecarSrt() {
        val track = SidecarCueTrack.parse(fixtureBytes("sidecar.srt"), "application/x-subrip")
        assertNotNull(track)
        track!!

        // Before first cue.
        assertEquals(emptyList<String>(), cueTexts(track.cuesAt(0L)))
        assertEquals(1_000_000L, track.nextBoundaryAfter(0L))

        // Start boundary of cue 1.
        assertEquals(listOf("First line"), cueTexts(track.cuesAt(1_000_000L)))
        assertEquals(3_000_000L, track.nextBoundaryAfter(1_000_000L))

        // Inside cue 1.
        assertEquals(listOf("First line"), cueTexts(track.cuesAt(2_000_000L)))
        assertEquals(3_000_000L, track.nextBoundaryAfter(2_000_000L))

        // Inside the overlap of cues 1 and 2.
        assertEquals(listOf("First line", "Overlapping line"), cueTexts(track.cuesAt(3_500_000L)))
        assertEquals(4_000_000L, track.nextBoundaryAfter(3_500_000L))

        // After cue 1 ends, while cue 2 is still active.
        assertEquals(listOf("Overlapping line"), cueTexts(track.cuesAt(4_000_000L)))
        assertEquals(6_000_000L, track.nextBoundaryAfter(4_000_000L))

        // In the gap between cues 2 and 3.
        assertEquals(emptyList<String>(), cueTexts(track.cuesAt(6_000_000L)))
        assertEquals(emptyList<String>(), cueTexts(track.cuesAt(8_000_000L)))
        assertEquals(10_000_000L, track.nextBoundaryAfter(8_000_000L))

        // Inside cue 3.
        assertEquals(listOf("After the gap"), cueTexts(track.cuesAt(10_000_000L)))
        assertEquals(13_000_000L, track.nextBoundaryAfter(10_000_000L))

        // At and after the last cue's end.
        assertEquals(emptyList<String>(), cueTexts(track.cuesAt(13_000_000L)))
        assertEquals(emptyList<String>(), cueTexts(track.cuesAt(15_000_000L)))
        assertNull(track.nextBoundaryAfter(13_000_000L))
        assertNull(track.nextBoundaryAfter(15_000_000L))

        // Seeking backwards returns the earlier cues and boundary cleanly.
        assertEquals(listOf("First line"), cueTexts(track.cuesAt(2_000_000L)))
        assertEquals(3_000_000L, track.nextBoundaryAfter(2_000_000L))
        assertEquals(listOf("First line", "Overlapping line"), cueTexts(track.cuesAt(3_500_000L)))
    }

    @Test
    fun cueWithUnsetDurationLastsUntilTheNextCue() {
        val cueA = Cue.Builder().setText("Open-ended").build()
        val cueB = Cue.Builder().setText("Next").build()
        val track = SidecarCueTrack(
            listOf(
                CuesWithTiming(listOf(cueA), 1_000_000L, C.TIME_UNSET),
                CuesWithTiming(listOf(cueB), 5_000_000L, 2_000_000L),
            ),
        )

        assertEquals(listOf("Open-ended"), cueTexts(track.cuesAt(3_000_000L)))
        assertEquals(5_000_000L, track.nextBoundaryAfter(3_000_000L))
        assertEquals(listOf("Next"), cueTexts(track.cuesAt(5_000_000L)))
        assertEquals(7_000_000L, track.nextBoundaryAfter(5_000_000L))
        assertEquals(emptyList<String>(), cueTexts(track.cuesAt(7_000_000L)))
    }

    @Test
    fun parsesWebVtt() {
        val vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello VTT\n".toByteArray()
        val track = SidecarCueTrack.parse(vtt, "text/vtt")
        assertNotNull(track)
        assertEquals(listOf("Hello VTT"), cueTexts(track!!.cuesAt(1_500_000L)))
        assertEquals(3_000_000L, track.nextBoundaryAfter(1_500_000L))
    }

    @Test
    fun unsupportedMimeTypeAndEmptyFileReturnNull() {
        assertNull(SidecarCueTrack.parse(fixtureBytes("sidecar.srt"), "text/plain"))
        assertNull(SidecarCueTrack.parse(ByteArray(0), "application/x-subrip"))
        assertNull(SidecarCueTrack.parse("   \n\n".toByteArray(), "application/x-subrip"))
    }
}
