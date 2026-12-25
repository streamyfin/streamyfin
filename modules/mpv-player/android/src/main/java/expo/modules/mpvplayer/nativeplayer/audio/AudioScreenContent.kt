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
    data object SeekBack : AudioTransportSlot
    data object Play : AudioTransportSlot
    data object SeekForward : AudioTransportSlot
    data class Next(val enabled: Boolean) : AudioTransportSlot
    data class Repeat(val mode: AudioRepeat) : AudioTransportSlot
}

/** What stands on the right of the titles. */
sealed interface AudioTrailing {
    data class Favorite(val on: Boolean) : AudioTrailing

    /** On for a moment, once a bookmark was added. */
    data class Bookmark(val on: Boolean) : AudioTrailing
}

/** One button on the right of the bottom row, or of the top bar where that row goes there. */
sealed interface AudioBottomItem {
    data class Speed(val label: String, val on: Boolean) : AudioBottomItem

    /** Lit while a timer runs. Its time left is apart, in RemoteScreenState.audioTimerLabel: it changes each second. */
    data class SleepTimer(val on: Boolean) : AudioBottomItem
    data object Queue : AudioBottomItem
    data object BookPanel : AudioBottomItem
}

/** What stands for the artwork when there is none. */
enum class AudioEmptyArtwork { MUSIC, BOOK }

/** The line above a book's bar: the chapter playing, and which one it is. */
data class AudioChapterLine(val title: String, val count: String?)

/** The bar's right side on the audio screen: the time left, counted at the speed played if [atSpeed], and [note] before it. */
data class AudioBarTimes(val note: String?, val atSpeed: Boolean) {
    fun remaining(positionSec: Double, durationSec: Double, speed: Double): Double {
        val left = (durationSec - positionSec).coerceAtLeast(0.0)
        return if (atSpeed && speed.isFinite() && speed > 0) left / speed else left
    }
}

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

/** The button a menu line is under. [js] is JS's name for it (AudioPlayerMenuGroup). */
enum class AudioMenuGroup(val js: String) {
    MORE("more"),
    SLEEP_TIMER("sleepTimer"),
    SPEED("speed"),
    ;

    companion object {
        fun of(js: String): AudioMenuGroup? = entries.firstOrNull { it.js == js }
    }
}

/** A line of one of the screen's menus, as JS wrote it (AudioPlayerMenuLine). */
data class AudioMenuLine(
    val id: String,
    val group: AudioMenuGroup,
    val label: String,
    /** The menu's heading, not a choice. */
    val isTitle: Boolean,
    /** JS's name for it; one the menus do not know draws nothing. */
    val icon: String?,
    val checked: Boolean,
    val enabled: Boolean,
    val destructive: Boolean,
    val separatorBefore: Boolean,
)

/** One button's menu: its heading and its choices, in JS's order. */
data class AudioButtonMenu(val title: String?, val lines: List<AudioMenuLine>)

/** What only a book shows, as JS wrote it (AudioPlayerBook). */
data class AudioBookInput(
    val chapterTitle: String?,
    val chapterCount: String?,
    val note: String?,
    val speedLabel: String,
    val speedOn: Boolean,
    val bookmarked: Boolean,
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
    /** The TV's session is coming back. */
    val reconnecting: Boolean = false,
    /** Every button's lines, mixed. */
    val menu: List<AudioMenuLine> = emptyList(),
    /** Null for music. */
    val book: AudioBookInput? = null,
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
    val emptyArtwork: AudioEmptyArtwork,
    val barNote: String?,
    val barAtSpeed: Boolean,
    /** Above the bar; null for music and for a book of one chapter. */
    val chapterLine: AudioChapterLine?,
    /** Back and forward go to JS as `skip`: the view model's own seek stops at the edges of the bar, the chapter's. */
    val skipsByAction: Boolean,
    val more: AudioButtonMenu,
    val sleepTimer: AudioButtonMenu,
    val speed: AudioButtonMenu,
    val screenModel: RemoteScreenModel,
) {
    companion object {
        /** [showsLoading]: a load has lasted long enough to be drawn (LoadingDelay). A seek is refused from its start. */
        fun of(input: AudioScreenInput, showsLoading: Boolean = false): AudioScreenContent {
            val offers = input.capabilities
            val book = input.book
            val isBook = input.kind == "book"
            return AudioScreenContent(
                transport = buildList {
                    if (offers.shuffle) add(AudioTransportSlot.Shuffle(input.shuffled, offers.shuffleEnabled))
                    // Previous always answers: on the first track the session starts it again.
                    if (offers.showsPreviousNext) add(AudioTransportSlot.Previous(enabled = true))
                    if (isBook) add(AudioTransportSlot.SeekBack)
                    add(AudioTransportSlot.Play)
                    if (isBook) add(AudioTransportSlot.SeekForward)
                    if (offers.showsPreviousNext) add(AudioTransportSlot.Next(offers.canGoNext))
                    if (offers.repeatMode) add(AudioTransportSlot.Repeat(input.repeatMode))
                },
                trailing = when {
                    offers.favorite -> AudioTrailing.Favorite(input.favorite)
                    offers.bookmark -> AudioTrailing.Bookmark(on = book?.bookmarked == true)
                    else -> null
                },
                bottom = buildList {
                    if (offers.speed != null && book != null) add(AudioBottomItem.Speed(book.speedLabel, book.speedOn))
                    if (offers.sleepTimer) add(AudioBottomItem.SleepTimer(on = input.sleepTimerLabel != null))
                    if (offers.queue) add(AudioBottomItem.Queue)
                    if (offers.bookPanel) add(AudioBottomItem.BookPanel)
                },
                outputName = input.outputName,
                emptyArtwork = if (isBook) AudioEmptyArtwork.BOOK else AudioEmptyArtwork.MUSIC,
                barNote = book?.note,
                barAtSpeed = isBook,
                chapterLine = book?.chapterTitle?.let { AudioChapterLine(it, book.chapterCount) },
                skipsByAction = isBook,
                more = menu(AudioMenuGroup.MORE, input.menu),
                sleepTimer = menu(AudioMenuGroup.SLEEP_TIMER, input.menu),
                speed = menu(AudioMenuGroup.SPEED, input.menu),
                // Nothing of the TV to follow but its reconnection, which JS says: what a video has and the audio
                // session does not is off, and nothing closes the screen but JS and the user.
                screenModel = RemoteScreenModel(
                    targetLabel = if (input.reconnecting) TargetLabel.Reconnecting else TargetLabel.Name(input.outputName),
                    controlsDimmed = input.reconnecting,
                    transportEnabled = !input.reconnecting,
                    // What loads has nowhere to seek to yet, even with its length known.
                    seekEnabled = !input.reconnecting && !input.loading && input.durationSec > 0,
                    barDimmed = input.reconnecting || showsLoading || input.durationSec <= 0,
                    trackMenusEnabled = false,
                    showsEpisodes = false,
                    showsTrackMenus = false,
                    showsMoreMenu = true,
                    showsPreviousNext = offers.showsPreviousNext,
                    playShowsSpinner = !input.reconnecting && showsLoading,
                    nextUpVisible = false,
                    failure = null,
                    canPlayHere = false,
                    showsSkip = false,
                    closes = null,
                ),
            )
        }

        /** What the bookmark's button is called: [added] while it is filled, [add] otherwise. */
        fun bookmarkName(on: Boolean, add: String, added: String): String = if (on) added else add

        private fun menu(group: AudioMenuGroup, lines: List<AudioMenuLine>): AudioButtonMenu {
            val (titles, choices) = lines.filter { it.group == group }.partition { it.isTitle }
            return AudioButtonMenu(titles.firstOrNull()?.label, choices)
        }
    }
}
