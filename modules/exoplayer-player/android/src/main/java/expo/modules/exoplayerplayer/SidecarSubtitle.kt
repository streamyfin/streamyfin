package expo.modules.exoplayerplayer

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.MediaItem

/**
 * Prefix stamped into Format.id of side-loaded subtitle tracks so
 * getSubtitleTracks() can tell them from in-container tracks and report the
 * source URL the JS resolver matches against (mirrors mpv's external /
 * external-filename track-list fields). A bare URL isn't a safe discriminator:
 * some extractors set their own Format.id on embedded tracks. Format.id is the
 * only field that survives from SubtitleConfiguration into the track list.
 */
internal const val SIDELOAD_ID_PREFIX = "sideload:"

/**
 * The subtitle file at [url], or null when its extension names no format Media3 reads.
 *
 * Media3 plays a default-flagged track on its own when nothing selects or disables text, and JS
 * does neither for a subtitle the server burned into the video. So only a file asked for by
 * itself ([select]) carries the flag: the ones a stream loads with wait for their selection.
 */
internal fun sidecarSubtitle(url: String, select: Boolean = false): MediaItem.SubtitleConfiguration? {
    val mimeType = mimeTypeForSubtitleUrl(url) ?: return null
    return MediaItem.SubtitleConfiguration.Builder(Uri.parse(url))
        .setMimeType(mimeType)
        .setId(SIDELOAD_ID_PREFIX + url)
        .setSelectionFlags(if (select) C.SELECTION_FLAG_DEFAULT else 0)
        .build()
}

/**
 * These files with [added] last. When it is added to be shown, the others lose the flag: between
 * two default-flagged tracks Media3 plays the first, so an earlier addition would stay on screen.
 */
internal fun List<MediaItem.SubtitleConfiguration>.withAdded(
    added: MediaItem.SubtitleConfiguration,
): List<MediaItem.SubtitleConfiguration> =
    (if (added.selectionFlags == 0) this else map { it.buildUpon().setSelectionFlags(0).build() }) + added

private fun mimeTypeForSubtitleUrl(url: String): String? {
    val lower = url.substringBeforeLast('?').lowercase()
    return when {
        lower.endsWith(".vtt") || lower.endsWith(".webvtt") -> "text/vtt"
        lower.endsWith(".srt") -> "application/x-subrip"
        lower.endsWith(".ssa") || lower.endsWith(".ass") -> "text/x-ssa"
        lower.endsWith(".ttml") || lower.endsWith(".xml") -> "application/ttml+xml"
        else -> null
    }
}
