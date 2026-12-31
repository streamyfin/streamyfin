package expo.modules.mpvplayer

/** A 1080p picture in the 16 pixel blocks of a decoder's buffer. */
private const val FULL_HD_BUFFER_PIXELS = 1920 * 1088

/**
 * For a picture larger than 1080p. On the Google TV Streamer the full path dropped no frame of a 4K
 * film at 24 fps and a third of them at 60 fps, against a tenth on the simplified one.
 */
private const val FULL_PATH_MAX_LARGE_FPS = 30.0

/**
 * Keeps mpv's "gpu" output from showing the padding of the decoder's buffer, on Android TV.
 *
 * With `hwdec=mediacodec` ([directDecoding]) a decoder can hand mpv a buffer larger than the
 * picture: 1920x1088 for a 1920x818 film. Since mpv 0.42 (commit 702abfd58) the simplified render
 * path, "dumb mode", squeezes that whole buffer into the frame, its empty part in green. mpv takes
 * this path by itself when no option needs more, which is what `profile=fast` leaves. The full path
 * crops the buffer right, for one more pass on the GPU. "gpu-next" does its own cropping.
 *
 * mpv does not tell the size of the buffer, only that of the picture, so this cannot look for the
 * padding: it takes the full path except where that pass costs too many frames.
 *
 * To remove once libmpv ships a fix for https://github.com/mpv-player/mpv/issues/19008.
 */
internal class MpvGpuPadding(
    voDriver: String,
    directDecoding: Boolean,
    private val warn: (String) -> Unit,
) {
    private val shown = voDriver == "gpu" && directDecoding

    /** Before a file opens, so that its first frame is already cropped. */
    fun loading(setOption: (name: String, value: String) -> Int) = setDumbMode("no", setOption)

    /** Once the file is open. mpv applies the option to a running output (`UPDATE_VIDEO`). */
    fun opened(width: Int?, height: Int?, fps: Double?, setOption: (name: String, value: String) -> Int) {
        val large = (width ?: 0) * (height ?: 0) > FULL_HD_BUFFER_PIXELS
        val fast = (fps ?: 0.0) > FULL_PATH_MAX_LARGE_FPS
        setDumbMode(if (large && fast) "auto" else "no", setOption)
    }

    private fun setDumbMode(value: String, setOption: (name: String, value: String) -> Int) {
        if (!shown) return
        val result = setOption("gpu-dumb-mode", value)
        if (result < 0) warn("mpv refused gpu-dumb-mode=$value (error $result), part of the picture may be green")
    }
}
