package expo.modules.mpvplayer.nativeplayer.onscreen

import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

// The arithmetic around the two models, apart from Android's classes so it can be tested without a device.

/** A face in a picture's pixels: its box, and the eyes, nose and mouth's corners as x and y in turn, left to right. */
internal class FoundFace(
    val left: Float,
    val top: Float,
    val width: Float,
    val height: Float,
    val score: Float,
    val points: FloatArray,
) {
    /** How much of the two boxes together they share. */
    fun overlap(other: FoundFace): Float {
        val across = min(left + width, other.left + other.width) - max(left, other.left)
        val down = min(top + height, other.top + other.height) - max(top, other.top)
        if (across <= 0 || down <= 0) return 0f
        val shared = across * down
        return shared / (width * height + other.width * other.height - shared)
    }
}

/** What YuNet says of the squares of one size a picture is cut in, row by row. */
internal class YunetGrid(
    val stride: Int,
    val columns: Int,
    /** Two scores a square, whose product is how sure it is. */
    val scores: Pair<FloatArray, FloatArray>,
    /** Four numbers a square: the box's middle and size. */
    val boxes: FloatArray,
    /** Ten numbers a square: the five points. */
    val points: FloatArray,
)

internal object YunetDecoder {
    const val MIN_SCORE = 0.6f
    private const val MAX_OVERLAP = 0.3f
    private const val POINT_NUMBERS = 10

    /** The faces in a picture that was scaled by [scale] for the model, each once, the surest first. */
    fun faces(grids: List<YunetGrid>, scale: Float): List<FoundFace> {
        val found = grids.flatMap { faces(it, scale) }.sortedByDescending { it.score }
        val kept = mutableListOf<FoundFace>()
        for (face in found) if (kept.none { it.overlap(face) > MAX_OVERLAP }) kept += face
        return kept
    }

    private fun faces(grid: YunetGrid, scale: Float): List<FoundFace> {
        val faces = mutableListOf<FoundFace>()
        val toPicture = grid.stride / scale
        for (square in grid.scores.first.indices) {
            val score = sqrt(grid.scores.first[square].coerceIn(0f, 1f) * grid.scores.second[square].coerceIn(0f, 1f))
            if (score < MIN_SCORE) continue
            val column = square % grid.columns
            val row = square / grid.columns
            val box = square * 4
            val width = exp(grid.boxes[box + 2]) * toPicture
            val height = exp(grid.boxes[box + 3]) * toPicture
            faces += FoundFace(
                left = (column + grid.boxes[box]) * toPicture - width / 2,
                top = (row + grid.boxes[box + 1]) * toPicture - height / 2,
                width = width,
                height = height,
                score = score,
                points = FloatArray(POINT_NUMBERS) {
                    (grid.points[square * POINT_NUMBERS + it] + if (it % 2 == 0) column else row) * toPicture
                },
            )
        }
        return faces
    }
}

/** The turn, scale and shift x' = a x - b y + dx, y' = b x + a y + dy. */
internal class Alignment(val a: Float, val b: Float, val dx: Float, val dy: Float) {
    companion object {
        /** The one that brings [points] closest to [template] (least squares), x and y in turn; null for a single point. */
        fun of(points: FloatArray, template: FloatArray): Alignment? {
            val count = points.size / 2
            fun middle(of: FloatArray, axis: Int) = (0 until count).sumOf { of[it * 2 + axis].toDouble() } / count
            val fromX = middle(points, 0)
            val fromY = middle(points, 1)
            val toX = middle(template, 0)
            val toY = middle(template, 1)
            var a = 0.0
            var b = 0.0
            var spread = 0.0
            for (i in 0 until count) {
                val x = points[i * 2] - fromX
                val y = points[i * 2 + 1] - fromY
                val targetX = template[i * 2] - toX
                val targetY = template[i * 2 + 1] - toY
                a += x * targetX + y * targetY
                b += x * targetY - y * targetX
                spread += x * x + y * y
            }
            if (spread <= 0) return null
            a /= spread
            b /= spread
            return Alignment(
                a.toFloat(), b.toFloat(),
                (toX - a * fromX + b * fromY).toFloat(), (toY - b * fromX - a * fromY).toFloat(),
            )
        }
    }
}

/** A picture's place in a surface, in the surface's pixels. */
internal data class PictureArea(val left: Int, val top: Int, val width: Int, val height: Int) {
    /** The size it fits in [maxWidth] x [maxHeight] at. */
    fun sizeWithin(maxWidth: Int, maxHeight: Int): Pair<Int, Int> {
        val scale = min(maxWidth.toFloat() / width, maxHeight.toFloat() / height)
        return (width * scale).toInt().coerceIn(1, maxWidth) to (height * scale).toInt().coerceIn(1, maxHeight)
    }

    companion object {
        /**
         * Where mpv draws a video in its surface: in the middle, between bars, or over all of it when zoomed. The
         * bars are left out, or a face would seem smaller than it is. All of it too until the video's size is known.
         */
        fun of(surfaceWidth: Int, surfaceHeight: Int, videoWidth: Int, videoHeight: Int, zoomed: Boolean): PictureArea {
            if (zoomed || videoWidth <= 0 || videoHeight <= 0) return PictureArea(0, 0, surfaceWidth, surfaceHeight)
            val width = min(surfaceWidth.toLong(), surfaceHeight.toLong() * videoWidth / videoHeight).toInt().coerceAtLeast(1)
            val height = min(surfaceHeight.toLong(), surfaceWidth.toLong() * videoHeight / videoWidth).toInt().coerceAtLeast(1)
            return PictureArea((surfaceWidth - width) / 2, (surfaceHeight - height) / 2, width, height)
        }
    }
}
