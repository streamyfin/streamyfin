package expo.modules.mpvplayer

/** mpv's names for the subtitles it draws from images. */
private val IMAGE_SUBTITLE_CODECS =
    setOf("hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle", "dvb_teletext", "xsub")

/**
 * The size asked for, which is made for text. mpv applies it to an image too, which already has
 * its own, made for the picture: an image is drawn at 1, and the next text track gets the size
 * back. Synchronized: the size comes from the control queue, and mpv's event thread picks the
 * first track. One per [mpv], so a call stuck in a hung one never holds back the next.
 */
internal class MpvSubtitleScale(private val mpv: MPVLib) {
    private var scale = 1.0
    private var isImage = false

    @Synchronized
    fun set(scale: Double) {
        this.scale = scale
        apply()
    }

    @Synchronized
    fun trackChanged(codec: String?) {
        isImage = codec in IMAGE_SUBTITLE_CODECS
        apply()
    }

    private fun apply() = mpv.setPropertyDouble("sub-scale", if (isImage) 1.0 else scale)
}
