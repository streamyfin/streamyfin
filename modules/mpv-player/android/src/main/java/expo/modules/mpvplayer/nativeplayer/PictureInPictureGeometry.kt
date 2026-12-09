package expo.modules.mpvplayer.nativeplayer

import android.graphics.Rect
import android.util.Rational

/**
 * Android refuses a PiP window wider than this, or taller than its inverse: setting it throws.
 * The JS player's PiPController holds its window to it too.
 */
internal const val MAX_PIP_ASPECT = 2.39f

data class PictureInPictureGeometry(
    val aspectRatio: Rational,
    /** Where the picture sits in the player's view, so the window grows out of it, not the bars. */
    val sourceRectHint: Rect?
)

/**
 * The PiP window for a video of this size shown in a view of this size: 16:9 until the size is
 * known, hint included, and no hint until the view is laid out.
 */
fun pictureInPictureGeometry(
    videoWidth: Int,
    videoHeight: Int,
    viewWidth: Int,
    viewHeight: Int,
    zoomedToFill: Boolean = false
): PictureInPictureGeometry {
    // Android keeps a hint it is not handed again: with no size, the last video's would stay.
    if (videoWidth <= 0 || videoHeight <= 0) {
        return pictureInPictureGeometry(16, 9, viewWidth, viewHeight, zoomedToFill)
    }
    val aspectRatio = Rational(
        videoWidth.coerceAtMost((videoHeight * MAX_PIP_ASPECT).toInt()),
        videoHeight.coerceAtMost((videoWidth * MAX_PIP_ASPECT).toInt())
    )
    if (viewWidth <= 0 || viewHeight <= 0) return PictureInPictureGeometry(aspectRatio, null)

    val viewport = Rect(0, 0, viewWidth, viewHeight)
    val visibleVideo = if (zoomedToFill) viewport else viewport.fitInside(Rational(videoWidth, videoHeight))
    // Android can discard a hint whose shape differs from the destination window.
    val hint = visibleVideo.fitInside(aspectRatio).takeUnless { it.isEmpty }
    return PictureInPictureGeometry(aspectRatio, hint)
}

private fun Rect.fitInside(aspectRatio: Rational): Rect {
    val width = minOf(width().toLong(), height().toLong() * aspectRatio.numerator / aspectRatio.denominator).toInt()
    val height = minOf(height().toLong(), width().toLong() * aspectRatio.denominator / aspectRatio.numerator).toInt()
    val left = left + (width() - width) / 2
    val top = top + (height() - height) / 2
    return Rect(left, top, left + width, top + height)
}
