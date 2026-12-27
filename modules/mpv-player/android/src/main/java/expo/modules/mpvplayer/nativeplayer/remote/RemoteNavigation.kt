package expo.modules.mpvplayer.nativeplayer.remote

import expo.modules.mpvplayer.nativeplayer.PlayerConstants

/** What previous does on a remote screen. */
enum class PreviousAction { RESTART, PREVIOUS_ITEM }

/**
 * The receiver never goes back to the start of what it plays: past the chrome's threshold, or on the first episode,
 * previous restarts the episode on the engine; before it, JS sends the episode before. A device that takes no seek
 * cannot restart: the press is JS's.
 */
fun previousAction(positionSec: Double, hasPrevious: Boolean, canSeek: Boolean = true): PreviousAction =
    if (!canSeek) PreviousAction.PREVIOUS_ITEM
    else if (!hasPrevious || positionSec > PlayerConstants.CHAPTER_RESTART_THRESHOLD_SEC) PreviousAction.RESTART
    else PreviousAction.PREVIOUS_ITEM

/** Whether the episode list holds an episode before and after the one the TV plays. */
data class EpisodeNeighbours(val hasPrevious: Boolean, val hasNext: Boolean) {
    companion object {
        // From the episode list, not the receiver's queue: the queue ends where the bounded list does.
        fun of(episodeIds: List<String>, currentId: String?): EpisodeNeighbours {
            val index = if (currentId == null) -1 else episodeIds.indexOf(currentId)
            if (index < 0) return EpisodeNeighbours(hasPrevious = false, hasNext = false)
            return EpisodeNeighbours(hasPrevious = index > 0, hasNext = index < episodeIds.size - 1)
        }

        /**
         * From the engine's queue, without an episode list. [skips]: a Play On device that skips knows its own list,
         * which the phone does not for what was started elsewhere: both stand.
         */
        fun ofQueue(count: Int, playingIndex: Int, skips: Boolean): EpisodeNeighbours =
            if (count == 0 && skips) EpisodeNeighbours(hasPrevious = true, hasNext = true)
            else EpisodeNeighbours(hasPrevious = playingIndex > 0, hasNext = playingIndex in 0 until count - 1)
    }
}
