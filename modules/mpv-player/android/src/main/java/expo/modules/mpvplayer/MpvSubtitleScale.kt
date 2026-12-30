package expo.modules.mpvplayer

/** mpv's names for the subtitles it draws from images. */
private val IMAGE_SUBTITLE_CODECS =
    setOf("hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle", "dvb_teletext", "xsub")

/**
 * The size asked for, which is made for text. mpv applies it to an image too, which already has
 * its own, made for the picture: an image is drawn at 1, and the next text track gets the size
 * back. Synchronized: the app sets it on the main thread, and mpv's event thread picks the
 * first track.
 */
internal class MpvSubtitleScale {
    private var scale = 1.0
    private var isImage = false

    @Synchronized
    fun set(mpv: MPVLib?, scale: Double) {
        this.scale = scale
        apply(mpv)
    }

    @Synchronized
    fun trackChanged(mpv: MPVLib?, codec: String?) {
        isImage = codec in IMAGE_SUBTITLE_CODECS
        apply(mpv)
    }

    private fun apply(mpv: MPVLib?) {
        mpv?.setPropertyDouble("sub-scale", if (isImage) 1.0 else scale)
    }
}
