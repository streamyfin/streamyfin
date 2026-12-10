package expo.modules.mpvplayer

import expo.modules.mpvplayer.nativeplayer.engine.VideoLoadConfig

/**
 * The clip a subtitle preview was playing when its screen went away under
 * another one: a JS player pushed over the Settings page detaches it, and the
 * detach frees mpv. Handed back once, when that screen returns. The player
 * screen keeps nothing, so its film never restarts on its own.
 */
internal class DetachedPreviewClip {
    private var clip: VideoLoadConfig? = null

    fun keep(preview: Boolean, clip: VideoLoadConfig?) {
        this.clip = if (preview) clip else null
    }

    /**
     * Null when nothing was kept. A source JS sent while the screen was away
     * ([queued]) wins over the kept clip.
     */
    fun takeBack(queued: VideoLoadConfig?): VideoLoadConfig? {
        val kept = clip ?: return null
        clip = null
        return queued ?: kept
    }
}
