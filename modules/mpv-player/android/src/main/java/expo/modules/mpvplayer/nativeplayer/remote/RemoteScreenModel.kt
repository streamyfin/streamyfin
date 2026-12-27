package expo.modules.mpvplayer.nativeplayer.remote

import expo.modules.mpvplayer.cast.playback.PlayOnCapabilities
import expo.modules.mpvplayer.cast.playback.RemotePlaybackSnapshot
import expo.modules.mpvplayer.nativeplayer.engine.RemotePhase

/** What the TV button says: the TV's name, or that the session is coming back. */
sealed interface TargetLabel {
    data class Name(val name: String?) : TargetLabel
    data object Reconnecting : TargetLabel
}

/** Why the model closes the screen, with the dismiss reason JS gets. */
enum class RemoteClose(val reason: String) {
    /** The film is over, or the list ended with nothing after it. */
    PLAYBACK_ENDED("playbackEnded"),

    /** The connection to the TV is over. */
    REMOTE_ENDED("remoteEnded"),

    /** The TV was stopped, from its remote or a sender. */
    REMOTE_STOPPED("remoteStopped"),
}

/**
 * What the remote screen shows for the state of the TV, the design's table of states: a loading TV spins in the
 * play button, a reconnecting one dims the controls and cuts the transport, between two items the bar and the
 * track menus rest, a TV stopped on an error keeps the screen for its failure, and a stop from the TV's remote, the
 * end of the film or of the connection closes it. Pure. Twin: RemoteScreenModel.swift.
 */
data class RemoteScreenModel(
    val targetLabel: TargetLabel,
    val controlsDimmed: Boolean,
    val transportEnabled: Boolean,
    val seekEnabled: Boolean,
    /** The bar and its times are drawn greyed: whenever they do not answer, but for an audio load too short to show. */
    val barDimmed: Boolean,
    val trackMenusEnabled: Boolean,
    /** What the reduced player leaves out: it plays media our server does not know, so nothing comes from it. */
    val showsEpisodes: Boolean,
    val showsTrackMenus: Boolean,
    val showsMoreMenu: Boolean,
    val showsPreviousNext: Boolean,
    val playShowsSpinner: Boolean,
    val nextUpVisible: Boolean,
    /** A failure, shown whatever the rest says. */
    val failure: String?,
    /** The failure offers to play on the phone instead. */
    val canPlayHere: Boolean,
    /** The segment skip band may show: not over Play here, the one way out the failure offers. */
    val showsSkip: Boolean,
    val closes: RemoteClose?,
    /** The seek buttons of the transport. */
    val showsSeek: Boolean = true,
    val showsAudio: Boolean = true,
    val showsSubtitles: Boolean = true,
    /** What the remote control panel holds; nothing for a Cast receiver. */
    val controls: RemoteControls = RemoteControls(),
) {
    companion object {
        /**
         * Whether a failure shown while the TV was at [from] goes as it moves to [to]: the TV loads again or plays
         * again. A TV already loading when the failure came (a timed out load) keeps it until it plays.
         */
        fun failureClears(from: RemotePhase, to: RemotePhase): Boolean =
            from != to && (to == RemotePhase.LOADING || to == RemotePhase.PLAYING)

        /**
         * Whether the screen has seen the TV hold an item since it opened or took a new config, once the TV is at
         * [phase]. Until then an end is the item before's (the SDK keeps a finished status), not this screen's.
         */
        fun sawPlayback(before: Boolean, phase: RemotePhase): Boolean =
            before || phase == RemotePhase.PLAYING || phase == RemotePhase.PAUSED

        /**
         * [sawPlayback] for a new config of [itemId] while the TV is at [snapshot]: the item it holds already when JS
         * followed it onto the next of its list, since no phase change comes before that item's end. That item loading
         * counts too, so a stop while it loads closes as one during playback; another item waits for the TV to name it.
         * A [reduced] config carries no item id and is built from what the TV holds now: its playback counts.
         */
        fun sawPlaybackOnUpdate(itemId: String?, snapshot: RemotePlaybackSnapshot, reduced: Boolean = false): Boolean =
            if (reduced) sawPlayback(false, snapshot.phase)
            else itemId != null && itemId == snapshot.itemId &&
                (snapshot.phase == RemotePhase.LOADING || sawPlayback(false, snapshot.phase))

        /**
         * [sawPlayback] as the session follows the TV, for the screen of [itemId]: only that item loading or playing counts
         * ([sawPlaybackOnUpdate]). The item the TV played before it, which its load replaces, neither ends nor stops it.
         */
        fun sawPlayback(before: Boolean, itemId: String?, snapshot: RemotePlaybackSnapshot, reduced: Boolean = false): Boolean =
            before || sawPlaybackOnUpdate(itemId, snapshot, reduced)

        /**
         * [hasNext]: the phone knows an episode after this one. [reduced]: the TV plays media our server does not
         * know, so there are no track menus. [canPlayHere] only counts with a [failure]. [sawPlayback]: see
         * [sawPlayback]; an end the screen never saw play neither closes it nor offers the next episode.
         */
        fun of(
            snapshot: RemotePlaybackSnapshot,
            targetName: String?,
            hasNext: Boolean,
            reduced: Boolean,
            failure: String?,
            canPlayHere: Boolean = false,
            sawPlayback: Boolean = true,
        ): RemoteScreenModel {
            val reconnecting = snapshot.reconnecting
            // Something is loaded on the TV, so a seek or a track change has something to act on.
            val itemLoaded = snapshot.phase in setOf(RemotePhase.LOADING, RemotePhase.PLAYING, RemotePhase.PAUSED)
            // A Play On device says what it takes; a Cast receiver takes it all.
            val can = snapshot.capabilities
            val canSeek = can?.seek != false
            val seekEnabled = !reconnecting && itemLoaded && canSeek
            // What a load of ours that failed left on the TV ends or stops nothing of it: the failure JS says stays.
            val ended = snapshot.phase == RemotePhase.ENDED && sawPlayback && !snapshot.afterFailedLoad
            // The reduced player knows nothing after what plays, nor how to play it on the phone.
            val next = hasNext && !reduced
            val playHere = failure != null && canPlayHere && !reduced
            return RemoteScreenModel(
                targetLabel = if (reconnecting) TargetLabel.Reconnecting else TargetLabel.Name(targetName),
                controlsDimmed = reconnecting,
                transportEnabled = !reconnecting,
                seekEnabled = seekEnabled,
                // A device that takes no seek still shows where it is.
                barDimmed = reconnecting || !itemLoaded,
                trackMenusEnabled = !reconnecting && itemLoaded && !reduced,
                showsEpisodes = !reduced,
                showsTrackMenus = !reduced,
                // Its chapters seek, and a Play On device has no quality of ours.
                showsMoreMenu = !reduced && canSeek,
                showsPreviousNext = !reduced && can?.skip != false,
                playShowsSpinner = !reconnecting && (snapshot.phase == RemotePhase.LOADING || snapshot.phase == RemotePhase.BETWEEN),
                nextUpVisible = snapshot.connected && ended && next,
                failure = failure,
                canPlayHere = playHere,
                showsSkip = !playHere && canSeek,
                closes = when {
                    !snapshot.connected -> RemoteClose.REMOTE_ENDED
                    ended && !next -> RemoteClose.PLAYBACK_ENDED
                    // A Stop, not an error: an error waits for its failure from JS, and a failure shown stays.
                    snapshot.stopRequested && !snapshot.afterFailedLoad && !reconnecting && sawPlayback && failure == null ->
                        RemoteClose.REMOTE_STOPPED
                    else -> null
                },
                showsSeek = canSeek,
                showsAudio = can?.audioTracks != false,
                showsSubtitles = can?.subtitleTracks != false,
                controls = can?.let(RemoteControls::of) ?: RemoteControls(),
            )
        }
    }
}

/** What a device can be told beside what it plays: the navigation pad, a text typed on it, a message shown on it. */
data class RemoteControls(val navigate: Boolean = false, val text: Boolean = false, val message: Boolean = false) {
    val any: Boolean get() = navigate || text || message

    companion object {
        fun of(can: PlayOnCapabilities) = RemoteControls(can.navigate, can.text, can.message)
    }
}

/**
 * Counts the failures the screen took away. An engine error goes to JS with the count of its moment, and JS's failure
 * for it comes back with it: once the TV loaded or played again since, that failure is late and stays away. A failure
 * with no mark is a send's own, always shown. Main thread only. Twin: RemoteFailureMarks in RemoteScreenModel.swift.
 */
class RemoteFailureMarks {
    var current = 0
        private set

    fun cleared() {
        current += 1
    }

    fun accepts(mark: Int?): Boolean = mark == null || mark == current
}
