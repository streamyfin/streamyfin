package expo.modules.mpvplayer.nativeplayer.onscreen

import kotlin.math.ln
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test

class FaceGeometryTest {
    /** A 4 x 2 grid of 8 pixel squares, with a face where [faces] says: square, both scores, width. */
    private fun grid(vararg faces: Triple<Int, Float, Float>): YunetGrid {
        val squares = 8
        val scores = FloatArray(squares)
        val boxes = FloatArray(squares * 4)
        val points = FloatArray(squares * 10)
        for ((square, score, width) in faces) {
            scores[square] = score
            boxes[square * 4] = 0.5f
            boxes[square * 4 + 1] = 0.5f
            boxes[square * 4 + 2] = ln(width / 8)
            boxes[square * 4 + 3] = ln(width / 8)
            points[square * 10] = 0.25f
            points[square * 10 + 1] = 0.75f
        }
        return YunetGrid(stride = 8, columns = 4, scores = scores to scores.copyOf(), boxes = boxes, points = points)
    }

    @Test
    fun aFaceIsPlacedInThePictureTheModelSawSmaller() {
        // Square 6 is the third of the second row; the picture was halved.
        val face = YunetDecoder.faces(listOf(grid(Triple(6, 0.9f, 16f))), scale = 0.5f).single()

        assertEquals(24f, face.left, 0.01f)
        assertEquals(8f, face.top, 0.01f)
        assertEquals(32f, face.width, 0.01f)
        assertEquals(32f, face.height, 0.01f)
        assertEquals(0.9f, face.score, 0.001f)
        assertArrayEquals(floatArrayOf(36f, 28f), face.points.copyOf(2), 0.01f)
    }

    @Test
    fun whatIsHardlyAFaceIsLeftOut() {
        assertEquals(0, YunetDecoder.faces(listOf(grid(Triple(1, 0.59f, 16f))), scale = 1f).size)
    }

    @Test
    fun aFaceFoundTwiceIsOneAndTheSurestStays() {
        // Two neighbouring squares on one face, and another face three squares off.
        val found = YunetDecoder.faces(
            listOf(grid(Triple(0, 0.7f, 24f), Triple(1, 0.9f, 24f)), grid(Triple(3, 0.8f, 8f))), scale = 1f,
        )

        assertEquals(listOf(0.9f, 0.8f), found.map { it.score })
    }

    @Test
    fun theBarsAroundTheVideoAreLeftOut() {
        // A 16:9 video on an upright phone, on its side, and zoomed to fill it.
        assertEquals(PictureArea(0, 896, 1080, 607), PictureArea.of(1080, 2400, 1920, 1080, zoomed = false))
        assertEquals(PictureArea(240, 0, 1920, 1080), PictureArea.of(2400, 1080, 1920, 1080, zoomed = false))
        assertEquals(PictureArea(0, 0, 2400, 1080), PictureArea.of(2400, 1080, 1920, 1080, zoomed = true))
        // Until the size is known.
        assertEquals(PictureArea(0, 0, 1080, 2400), PictureArea.of(1080, 2400, 0, 0, zoomed = false))
    }

    @Test
    fun theCopyKeepsTheVideosShape() {
        assertEquals(960 to 540, PictureArea(0, 0, 3840, 2160).sizeWithin(960, 544))
        assertEquals(960 to 401, PictureArea(0, 138, 1920, 803).sizeWithin(960, 544))
        assertEquals(725 to 544, PictureArea(240, 0, 1440, 1080).sizeWithin(960, 544))
    }
}
