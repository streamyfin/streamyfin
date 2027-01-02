package expo.modules.mpvplayer.nativeplayer.onscreen

import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.PixelCopy
import android.view.SurfaceView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume

/**
 * Copies what a video surface shows, small enough for [FaceFinder] to take as it is. The system scales it on the
 * graphics chip, neither engine is asked, and nothing drawn over the video is in it: not the controls, and
 * ExoPlayer's subtitles neither. Main thread.
 */
internal class PictureCopier(private val handler: Handler = Handler(Looper.getMainLooper())) {
    private var hasLoggedFailure = false

    /** The [area] of the surface, in its own pixels; without one the whole surface, in the shape of its view. */
    suspend fun copy(view: SurfaceView, area: PictureArea?): Bitmap? {
        val surface = view.holder.surface
        if (surface?.isValid != true || view.width <= 0 || view.height <= 0) return null
        // A decoder's surface has the video's stored size, and the view the shape it is shown in.
        val shown = area ?: PictureArea(0, 0, view.width, view.height)
        val (width, height) = shown.sizeWithin(FaceFinder.WIDTH, FaceFinder.HEIGHT)
        val picture = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val result = try {
            // Until Android 14 the request itself waits for the copy, which would hold up the controls.
            withContext(Dispatchers.IO) {
                suspendCancellableCoroutine { done ->
                    val from = area?.let { Rect(it.left, it.top, it.left + it.width, it.top + it.height) }
                    PixelCopy.request(surface, from, picture, { if (done.isActive) done.resume(it) }, handler)
                }
            }
        } catch (error: IllegalArgumentException) {
            // The surface went between the check and the copy.
            PixelCopy.ERROR_SOURCE_INVALID
        }
        if (result == PixelCopy.SUCCESS) return picture
        // No picture yet is no failure: the film is opening.
        if (result != PixelCopy.ERROR_SOURCE_NO_DATA && !hasLoggedFailure) {
            hasLoggedFailure = true
            Log.w("OnScreenPeople", "The picture could not be copied: $result")
        }
        return null
    }
}
