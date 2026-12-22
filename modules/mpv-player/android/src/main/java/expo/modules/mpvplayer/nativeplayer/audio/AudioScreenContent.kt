package expo.modules.mpvplayer.nativeplayer.audio

import expo.modules.mpvplayer.nativeplayer.remote.RemoteScreenModel
import expo.modules.mpvplayer.nativeplayer.remote.TargetLabel

/** How the queue repeats. [js] is JS's name for it (RepeatMode). */
enum class AudioRepeat(val js: String) {
    OFF("off"),
    ALL("all"),
    ONE("one"),
    ;

    companion object {
        fun of(js: String): AudioRepeat = entries.firstOrNull { it.js == js } ?: OFF
    }
}

/** One button of the audio screen's transport, left to right. */
sealed interface AudioTransportSlot {
    data class Shuffle(val on: Boolean, val enabled: Boolean) : AudioTransportSlot
    data class Previous(val enabled: Boolean) : AudioTransportSlot
    data object Play : AudioTransportSlot
    data class Next(val enabled: Boolean) : AudioTransportSlot
    data class Repeat(val mode: AudioRepeat) : AudioTransportSlot
}

/** What stands on the right of the titles. */
sealed interface AudioTrailing {
    data class Favorite(val on: Boolean) : AudioTrailing
}

/** One button on the right of the bottom row, or of the top bar where that row goes there. */
sealed interface AudioBottomItem {
    /** Lit while a timer runs. Its time left is apart, in RemoteScreenState.audioTimerLabel: it changes each second. */
    data class SleepTimer(val on: Boolean) : AudioBottomItem
    data object Queue : AudioBottomItem
}

/** The bar's right side on the audio screen: the time left, and [note] before it. */
data class AudioBarTimes(val note: String?)

/** The speeds an output plays at. */
data class AudioRateRange(val min: Double, val max: Double)

/** Which buttons the screen draws, and which answer: JS's AudioPlayerCapabilities. */
data class AudioCapabilities(
    val shuffle: Boolean,
    val shuffleEnabled: Boolean,
    val repeatMode: Boolean,
    val favorite: Boolean,
    val queue: Boolean,
    val queueEdit: Boolean,
    val sleepTimer: Boolean,
    val speed: AudioRateRange?,
    val bookmark: Boolean,
    val bookPanel: Boolean,
    val showsPreviousNext: Boolean,
    val canGoNext: Boolean,
)

/** What JS sent of the audio session, in plain values (AudioPlayerConfigRecord.toScreenInput). */
data class AudioScreenInput(
    /** "music" | "book". */
    val kind: String,
    val loading: Boolean,
    val durationSec: Double,
    val capabilities: AudioCapabilities,
    val shuffled: Boolean,
    val repeatMode: AudioRepeat,
    val favorite: Boolean,
    val sleepTimerLabel: String?,
    /** The TV's name; null on this device. */
    val outputName: String?,
)

/**
 * What each place of the remote screen holds when it shows the audio session instead of a video on the TV. A button
 * the output lacks is left out; one that cannot answer now stays, disabled. Pure. Twin: AudioScreenContent.swift.
 */
data class AudioScreenContent(
    val transport: List<AudioTransportSlot>,
    val trailing: AudioTrailing?,
    val bottom: List<AudioBottomItem>,
    val outputName: String?,
    val barNote: String?,
    val screenModel: RemoteScreenModel,
) {
    companion object {
        fun of(input: AudioScreenInput): AudioScreenContent {
            val offers = input.capabilities
            return AudioScreenContent(
                transport = buildList {
                    if (offers.shuffle) add(AudioTransportSlot.Shuffle(input.shuffled, offers.shuffleEnabled))
                    // Previous always answers: on the first track the session starts it again.
                    if (offers.showsPreviousNext) add(AudioTransportSlot.Previous(enabled = true))
                    add(AudioTransportSlot.Play)
                    if (offers.showsPreviousNext) add(AudioTransportSlot.Next(offers.canGoNext))
                    if (offers.repeatMode) add(AudioTransportSlot.Repeat(input.repeatMode))
                },
                trailing = if (offers.favorite) AudioTrailing.Favorite(input.favorite) else null,
                bottom = buildList {
                    if (offers.sleepTimer) add(AudioBottomItem.SleepTimer(on = input.sleepTimerLabel != null))
                    if (offers.queue) add(AudioBottomItem.Queue)
                },
                outputName = input.outputName,
                barNote = null,
                // No TV to follow: what a video has and the audio session does not is off, and nothing closes the
                // screen but JS and the user.
                screenModel = RemoteScreenModel(
                    targetLabel = TargetLabel.Name(input.outputName),
                    controlsDimmed = false,
                    transportEnabled = true,
                    seekEnabled = input.durationSec > 0,
                    trackMenusEnabled = false,
                    showsEpisodes = false,
                    showsTrackMenus = false,
                    showsMoreMenu = true,
                    showsPreviousNext = offers.showsPreviousNext,
                    playShowsSpinner = input.loading,
                    nextUpVisible = false,
                    failure = null,
                    canPlayHere = false,
                    showsSkip = false,
                    closes = null,
                ),
            )
        }
    }
}
