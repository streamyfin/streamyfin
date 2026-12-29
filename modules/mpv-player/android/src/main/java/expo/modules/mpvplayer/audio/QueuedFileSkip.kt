package expo.modules.mpvplayer.audio

/**
 * At the end of a file mpv goes on to the one queued behind it at once, so when that end is a cut and the engine
 * opens the file again, the start of the queued one is already on its way, then its end. Its events carry no
 * entry id here and would pass for the reopened file's: they are skipped, up to that end. The iOS twin knows the
 * entries by id (AudioEntries.swift).
 */
internal class QueuedFileSkip {
    var active = false
        private set

    fun fileCut(nextQueued: Boolean) {
        active = nextQueued
    }

    /** An end was read: true when it is the skipped file's. */
    fun endsHere(): Boolean = active.also { active = false }

    fun reset() {
        active = false
    }
}
