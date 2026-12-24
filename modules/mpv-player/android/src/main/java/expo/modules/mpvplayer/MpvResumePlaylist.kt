package expo.modules.mpvplayer

import java.io.File
import java.net.URI

/** The playlist the app writes to resume a transcode (RESUME_PLAYLIST_CACHE_DIR). Its segments are the server's. */
private fun isResumePlaylist(url: String) = url.startsWith("file:") && "/resume-playlist/" in url

internal fun isNetworkStream(url: String?): Boolean =
    url != null && (url.startsWith("http", ignoreCase = true) || isResumePlaylist(url))

/** mpv's load command. mpv would give a local playlist the short read-ahead of a local file. */
internal fun mpvLoadCommand(url: String, cache: String?): Array<String> {
    if (!isResumePlaylist(url)) return arrayOf("loadfile", url, "replace")
    val start = "demuxer-lavf-o=prefer_x_start=1"
    return arrayOf("loadfile", url, "replace", "-1", if (cache == "no") start else "$start,cache=yes")
}

/** Android may have cleared the local playlist from the cache since it was written: the server's plays then. */
internal fun playlistToLoad(url: String, serverUrl: String?): String {
    if (serverUrl == null || !isResumePlaylist(url)) return url
    val master = File(URI(url))
    return if (master.exists() && master.resolveSibling("main.m3u8").exists()) url else serverUrl
}

/**
 * Closes the playlist of the file that has just loaded. The latest load may be a newer one, whose
 * playlist mpv has yet to open: closed by then, FFmpeg would start it at its first segment.
 */
internal fun closeLoadedPlaylist(loads: MpvLoadGenerations, latestUrl: () -> String?) {
    var loaded: String? = null
    // The address under the lock, the file outside it: load() waits on the main thread meanwhile.
    loads.ifCurrent { loaded = latestUrl() }
    closeResumePlaylist(loaded)
}

/**
 * Marks the loaded playlist complete: left open, FFmpeg waits for more segments at the end of
 * the film. The older ones go only now, since the film on screen until then could be loaded again.
 */
internal fun closeResumePlaylist(url: String?) {
    if (url == null || !isResumePlaylist(url)) return
    // Runs on mpv's event thread, where an exception would take the app down.
    runCatching {
        val media = File(URI(url)).resolveSibling("main.m3u8")
        if (!media.exists()) return
        media.appendText("\n#EXT-X-ENDLIST\n")
        val folder = media.parentFile!!
        val written = folder.lastModified()
        folder.parentFile?.listFiles { it.lastModified() < written }?.forEach { it.deleteRecursively() }
    }
}
