package expo.modules.mpvplayer

import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/** The mpv properties a [VideoTrackSuspension] reads and writes. */
internal interface TrackProperties {
    fun get(name: String): String?
    fun set(name: String, value: String)
}

/**
 * Audio only while hidden: switches mpv's video track off (vid=no) and back.
 *
 * Every switch waits for the player core, which can be busy for seconds, so
 * they all run on [worker], one at a time and in the order they were asked
 * for. [endForNextFile] drops the switches still queued for the file being
 * replaced and puts the track selection back to automatic, on the caller's
 * thread: that one is about to load the next file and waits for the core
 * anyway. A switch's write and that reset never overlap (see [lock]).
 */
internal class VideoTrackSuspension(
    private val worker: Executor,
    private val log: (String) -> Unit = {},
    private val warn: (String) -> Unit = {},
) {
    // Which file a queued switch was asked for: endForNextFile moves it on,
    // and a switch queued for an earlier file is dropped.
    private val epoch = AtomicInteger(0)
    // Held by a switch from its last look at the epoch until its write of vid
    // has returned, and by endForNextFile while it moves the epoch on and
    // writes the reset. A switch under way when the file changes lands before
    // the reset, and one that has not written yet finds the new epoch and is
    // dropped, so nothing written for the old file comes between the reset
    // and the next file's loadfile, which picks that file's tracks.
    private val lock = Any()
    // The track switched off, to restore.
    private val suspended = AtomicReference<String?>(null)
    // A switch wrote vid since the last file change, so the change resets it.
    // Guarded by lock.
    private var trackWritten = false
    // Bumped before and after every write of vid, so odd while one is under
    // way: lets isOutputBroken tell a look that a switch landed in.
    private val writes = AtomicInteger(0)

    /** The track is off on purpose, and comes back with the surface. */
    val isSuspended: Boolean get() = suspended.get() != null

    /**
     * The resume recovery's health check: [broken]
     * reads vid and the VO. A track off on purpose is not broken, and neither
     * is a look that a switch wrote vid during. A suspension marks itself and
     * then writes vid=no, so one landing between the suspension check and the
     * reads showed vid=no on a track not yet suspended, and healthy playing
     * media was reloaded. Such a look is taken again; one that never settles
     * counts as healthy, since the switch is what the reads saw.
     */
    fun isOutputBroken(broken: () -> Boolean): Boolean {
        repeat(HEALTH_CHECK_LOOKS) {
            val writesBefore = writes.get()
            if (isSuspended) return false
            val seen = broken()
            if (isSuspended) return false
            if (writesBefore % 2 == 0 && writes.get() == writesBefore) return seen
            log("a switch wrote the video track during the health check, looking again")
        }
        return false
    }

    private inline fun writeTrack(write: () -> Unit) {
        writes.incrementAndGet()
        try {
            write()
        } finally {
            writes.incrementAndGet()
        }
    }

    /**
     * [tracksSelected] is asked on [worker], right before the switch. Until a
     * file is open mpv answers aid and vid with the option, "auto", which says
     * nothing of the tracks it has, and vid=no then fails a file without audio.
     */
    fun suspend(props: TrackProperties, tracksSelected: () -> Boolean = { true }) {
        val askedFor = epoch.get()
        worker.execute {
            if (askedFor != epoch.get()) return@execute
            if (!tracksSelected()) return@execute
            try {
                // Without an audio track there is nothing left to play: mpv
                // would reach the end of the file.
                val aid = props.get("aid")
                if (aid.isNullOrEmpty() || aid == "no") return@execute
                val vid = props.get("vid")
                if (vid.isNullOrEmpty() || vid == "no") return@execute
                synchronized(lock) {
                    // The reads above wait for the core: the file may have
                    // changed meanwhile.
                    if (askedFor != epoch.get()) return@execute
                    suspended.set(vid)
                    trackWritten = true
                    writeTrack { props.set("vid", "no") }
                }
                log("audio only — video track $vid off")
            } catch (e: Exception) {
                warn("could not switch to audio only: ${e.message}")
            }
        }
    }

    fun restore(props: TrackProperties) {
        val askedFor = epoch.get()
        worker.execute {
            synchronized(lock) {
                if (askedFor != epoch.get()) return@execute
                val vid = suspended.get() ?: return@execute
                trackWritten = true
                try {
                    writeTrack { props.set("vid", vid) }
                    log("video track $vid back")
                } catch (e: Exception) {
                    warn("could not restore the video track: ${e.message}")
                }
                // Cleared only once the track is back: until then the resume
                // recovery must keep reading the missing video as intended.
                suspended.set(null)
            }
        }
    }

    /**
     * Before a file replaces the current one, or [props] null when the player
     * stops. Whatever a switch wrote outlives the loadfile (vid=no would start
     * the next file without video, a restored ID would pick that track in it),
     * so the selection goes back to automatic.
     *
     * The reset is written here, on the caller's thread, before its loadfile:
     * mpv picks the next file's tracks as soon as loadfile returns, a few
     * milliseconds later for a local file, so a reset queued on the worker
     * could come too late, and a vid=no still set then rejects a file with
     * no audio track. A switch writing vid at this moment is waited for, so
     * its write lands first and the reset overrides it: one property write,
     * the same wait on the core as the loadfile that follows.
     */
    fun endForNextFile(props: TrackProperties?) {
        if (props == null) {
            // The player stops: no reset, and no wait for a switch whose
            // handle is going away. The worker runs in order, so the
            // suspension is cleared after any switch still under way.
            epoch.incrementAndGet()
            worker.execute {
                synchronized(lock) {
                    suspended.set(null)
                    trackWritten = false
                }
            }
            return
        }
        val resetFailed = synchronized(lock) {
            epoch.incrementAndGet()
            val failed = trackWritten && !writeReset(props)
            suspended.set(null)
            trackWritten = false
            failed
        }
        // Once more from the worker; nothing for the next file is queued yet.
        if (resetFailed) worker.execute { writeReset(props) }
    }

    private fun writeReset(props: TrackProperties): Boolean = try {
        writeTrack { props.set("vid", "auto") }
        true
    } catch (e: Exception) {
        warn("could not reset the video track: ${e.message}")
        false
    }

    private companion object {
        const val HEALTH_CHECK_LOOKS = 3
    }
}
