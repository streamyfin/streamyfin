package expo.modules.mpvplayer.nativeplayer.audio

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.annotation.MainThread
import androidx.compose.runtime.Composable
import expo.modules.mpvplayer.cast.engine.mainLooperSchedule
import expo.modules.mpvplayer.cast.output.OutputPickerPresenter
import expo.modules.mpvplayer.nativeplayer.AudioPlayerConfigRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerListActionRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerListPromptRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerListRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerListRowRecord
import expo.modules.mpvplayer.nativeplayer.AudioPlayerMenuLineRecord
import expo.modules.mpvplayer.nativeplayer.MetadataRecord
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.RemoteTechnicalLineRecord
import expo.modules.mpvplayer.nativeplayer.RemoteTintRecord
import expo.modules.mpvplayer.nativeplayer.remote.RemoteScreenState
import expo.modules.mpvplayer.nativeplayer.ui.remote.RemotePlayerScreen
import java.util.Locale

// The device proof of the audio screen, in debug builds only: a broadcast opens it on a made up queue, with no audio
// session and no TV. The probe stands for the session: it logs each action, then answers it. It goes around the
// module, so a presentPlayer from JS while it is up is not refused. iOS: AudioPlayerProbe.swift.
object AudioPlayerProbe {
    const val ACTION = "expo.modules.mpvplayer.AUDIO_PLAYER_PROBE"
    private const val TAG = "AudioPlayerProbe"
    private const val CLOCK_MS = 1_000L

    /** What the log says of an action, in this order. */
    private val LOGGED = listOf("type", "positionSec", "direction", "rate", "list", "id", "from", "to", "around", "text")
    private var current: AudioPlayerSession? = null

    /**
     * What the broadcast may change: the artwork's URL (a `file://` one too), the tint JS would send for it
     * (`#top,#bottom,#accent`), a TV's name, which plays the queue and can neither shuffle nor sleep, that TV's session
     * coming back, the title, how late the answers come, the queue's length and the track it starts on, a queue that
     * cannot be edited, or answers no move, what the queue button opens (`playlists`, a list to choose from), and what
     * that list fails at, making a playlist or adding to one. Or a book instead of the queue, which a TV plays with its
     * speed and its timer: how many chapters it has, at its end, how many bookmarks, three at
     * most, and its panes' titles (`<chapters>,<bookmarks>,<up next>`).
     */
    data class Look(
        val artwork: String? = null,
        val tint: String? = null,
        val output: String? = null,
        val reconnecting: Boolean = false,
        val title: String? = null,
        val delayMs: Long = 0,
        val queue: Int = 11,
        val track: Int = 0,
        val readOnly: Boolean = false,
        val refuseMoves: Boolean = false,
        val list: String? = null,
        val refuseCreate: Boolean = false,
        val refuseAdd: Boolean = false,
        val book: Boolean = false,
        val chapters: Int = 12,
        val finished: Boolean = false,
        val bookmarks: Int = 3,
        val tabs: String? = null,
    )

    /** One screen at a time: a broadcast while one is up does nothing. */
    @MainThread
    fun run(
        activity: Activity?,
        schedule: (Long, () -> Unit) -> (() -> Unit) = mainLooperSchedule(),
        log: (String) -> Unit = { Log.i(TAG, it) },
        look: Look = Look(),
        screenContent: @Composable (PlayerViewModel, RemoteScreenState) -> Unit = { model, screen -> RemotePlayerScreen(model, screen) },
    ): AudioPlayerSession? {
        if (current != null) {
            log("already presented")
            return null
        }
        if (activity == null) {
            log("failed: no activity to present from")
            return null
        }
        val music = ProbeMusic(look)
        var cancelClock: (() -> Unit)? = null
        lateinit var session: AudioPlayerSession

        // Later, even with no delay, as JS answers; some answers come in two times.
        fun answer(delayMs: Long, change: () -> ProbeSequel?) {
            schedule(delayMs) {
                if (current !== session) return@schedule
                val sequel = change()
                session.update(music.config())
                log("published ${music.position}, ${if (music.playing) "playing" else "paused"}")
                sequel?.let { answer(it.delayMs) { it.change(); null } }
            }
        }

        fun tick() {
            cancelClock = schedule(CLOCK_MS) {
                val place = music.place
                val timed = music.tickTimer()
                val moved = music.tick()
                if (timed || music.place != place) {
                    session.update(music.config())
                } else if (moved) {
                    session.updatePosition(music.position, music.durationSec)
                }
                tick()
            }
        }

        session = AudioPlayerSession(
            emit = { name, body ->
                if (name == "onDismiss") log("dismissed: ${body["reason"]}")
                if (name == "onTechnicalInfoRequested" || name == "onTechnicalInfoClosed") {
                    log(name)
                    answer(look.delayMs) { music.technicalInfo = name == "onTechnicalInfoRequested"; null }
                }
                if (name == "onAudioPlayerAction") {
                    log("action ${LOGGED.mapNotNull { body[it] }.joinToString(" ")}")
                    val type = body["type"]
                    if (type == "listMove" && look.refuseMoves) return@AudioPlayerSession
                    // The wait shows at once: it is what comes after it that is late.
                    answer(if (type == "listSubmit") 0 else look.delayMs) { music.apply(body) }
                }
            },
            onTornDown = {
                cancelClock?.invoke()
                current = null
            },
            screenContent = screenContent,
        )
        current = session
        session.present(activity, music.config())
        log("presented on ${look.output ?: "this device"}")
        tick()
        return session
    }
}

/** What an answer becomes [delayMs] after it. */
private class ProbeSequel(val delayMs: Long, val change: () -> Unit)

/** The app's audio session, made up: a queue on a clock of one second, or a book. */
private class ProbeMusic(private val look: AudioPlayerProbe.Look) {
    /** The tracks by their number, in the order they play. */
    private val queue = (1..look.queue).toMutableList()

    /** The place in [queue] of the track playing. */
    private var track = look.track.coerceIn(0, maxOf(queue.lastIndex, 0))
    private var inTrack = 0.0

    /** What plays instead of the queue; null for music. */
    private val book = if (look.book) ProbeBook(look.chapters, look.finished, look.bookmarks, look.tabs?.split(",")) else null

    /** What the bar is of: the track's place in the queue, or the chapter's in the book. */
    val place get() = book?.chapter ?: track

    /** In the bar. */
    val position get() = book?.inChapter ?: inTrack
    val durationSec get() = if (book == null) TRACK_SEC else ProbeBook.CHAPTER_SEC
    var playing = false
        private set
    private var shuffled = false
    private var repeat = AudioRepeat.OFF
    private var favorite = false

    /** What is left of the sleep timer, in seconds; null when it is off. */
    private var timer: Int? = null

    /** The panel is open: its lines go out with the config. */
    var technicalInfo = false

    /** The list the panel shows, null while it is closed, with what is only its own. */
    private var openList: String? = null
    private var around: Int? = null
    private var prompt: AudioPlayerListPromptRecord? = null
    private var checkedRow: String? = null
    private var listError: String? = null

    /** One second later; false when nothing moved. */
    fun tick(): Boolean {
        if (!playing) return false
        if (book != null) {
            playing = book.tick()
            return true
        }
        inTrack += 1
        if (inTrack >= TRACK_SEC) go(track + 1)
        return true
    }

    /** One second less of the sleep timer, paused or not: the bench reads it without starting a track. False when off. */
    fun tickTimer(): Boolean {
        val left = timer ?: return false
        timer = (left - 1).takeIf { it > 0 }
        return true
    }

    fun apply(action: Map<String, Any?>): ProbeSequel? {
        if (book?.apply(action) == true) return null
        when (action["type"]) {
            "play" -> playing = true
            "pause" -> playing = false
            "seek" -> inTrack = action["positionSec"] as Double
            "next" -> go(track + 1)
            "previous" -> go(track - 1)
            "shuffle" -> shuffled = !shuffled
            "repeat" -> repeat = AudioRepeat.entries[(repeat.ordinal + 1) % AudioRepeat.entries.size]
            "favorite" -> favorite = !favorite
            "bookmark" -> {
                book?.bookmarked = true
                return ProbeSequel(ProbeBook.BOOKMARK_MS) { book?.bookmarked = false }
            }
            "menu" -> when (action["id"]) {
                "sleep.$RUNNING_MINUTES" -> timer = RUNNING_MINUTES * 60
                "sleep.off" -> timer = null
            }
            "listOpen" -> {
                val asked = action["list"] as String
                show(if (book != null || asked == PLAYLISTS) asked else look.list ?: QUEUE)
                around = action["around"] as Int?
            }
            "listClose" -> show(null)
            "listPlay" -> {
                val id = action["id"] as String
                if (openList == PLAYLISTS) return choosePlaylist(id)
                go(queue.indexOfFirst { rowId(it) == id })
            }
            "listMove" -> reorder { add(action["to"] as Int, removeAt(action["from"] as Int)) }
            "listRemove" -> reorder { removeAll { rowId(it) == action["id"] } }
            "listSubmit" -> return createPlaylist()
        }
        return null
    }

    private fun go(to: Int) {
        track = to.coerceIn(0, maxOf(queue.lastIndex, 0))
        inTrack = 0.0
    }

    private fun show(list: String?) {
        openList = list
        around = null
        prompt = null
        checkedRow = null
        listError = null
    }

    /** The queue changes around the track playing, which plays on. */
    private fun reorder(change: MutableList<Int>.() -> Unit) {
        val playing = queue[track]
        queue.change()
        track = queue.indexOf(playing)
    }

    private fun choosePlaylist(id: String): ProbeSequel? {
        if (id == NEW_PLAYLIST) {
            prompt = AudioPlayerListPromptRecord().also {
                it.title = "Create playlist"
                it.value = title(number())
                it.placeholder = "Playlist name"
                it.confirm = "Create"
                it.cancel = "Back"
            }
            return null
        }
        if (look.refuseAdd) {
            listError = "Failed to add to playlist"
            return null
        }
        checkedRow = id
        return ProbeSequel(CHECK_MS) { show(null) }
    }

    private fun createPlaylist(): ProbeSequel {
        prompt?.apply { busy = "Loading..."; error = null }
        return ProbeSequel(look.delayMs) {
            if (look.refuseCreate) prompt?.apply { busy = null; error = "Failed to create playlist" } else show(null)
        }
    }

    /** The number of the track playing. */
    private fun number() = queue.getOrElse(track) { 1 }

    private fun title(number: Int) = look.title ?: "Bench track $number"

    private fun rowId(number: Int) = "probe-$number"

    private fun row(id: String, title: String, subtitle: String) = AudioPlayerListRowRecord().also {
        it.id = id
        it.title = title
        it.subtitle = subtitle
        it.imageUri = look.artwork
        it.check = if (id == checkedRow) "Added to $title" else null
    }

    /** The queue from the track playing on, a window of it: the app's own is queueList (utils/audioPlayer). */
    private fun queueList() = AudioPlayerListRecord().also {
        val listed = queue.size - track
        it.id = QUEUE
        it.title = "Queue"
        it.caption = if (listed > 0) "$listed tracks" else null
        it.note = if (look.readOnly) "The order can't be changed while this TV is playing." else null
        it.emptyText = "The queue is empty"
        it.editable = !look.readOnly
        it.currentId = queue.getOrNull(track)?.let(::rowId)
        it.currentLabel = "Now playing"
        it.nextLabel = "Up next"
        it.first = track
        it.total = queue.size
        it.offset = minOf((around ?: track) - LIST_WINDOW / 2, queue.size - LIST_WINDOW).coerceAtLeast(track)
        it.rows = queue.drop(it.offset).take(LIST_WINDOW).map { number -> row(rowId(number), title(number), ARTIST) }
    }

    private fun playlists() = AudioPlayerListRecord().also {
        it.id = PLAYLISTS
        it.title = "Add to playlist"
        it.emptyText = "No playlists"
        it.rows = PLAYLIST_NAMES.mapIndexed { index, name -> row("playlist-${index + 1}", name, "12 tracks") }
        it.total = it.rows.size
        it.action = AudioPlayerListActionRecord().also { action ->
            action.id = NEW_PLAYLIST
            action.title = "Create new playlist"
        }
        it.prompt = prompt
        it.error = listError
    }

    private fun line(group: AudioMenuGroup, id: String, label: String, icon: String? = null, checked: Boolean = false) =
        AudioPlayerMenuLineRecord().also {
            it.id = id
            it.group = group.js
            it.label = label
            it.icon = icon
            it.checked = checked
        }

    /** The sleep timer's lines, and four of More: one with an icon, one checked, one greyed, one red under a separator. */
    private fun menu() = buildList {
        add(line(AudioMenuGroup.SLEEP_TIMER, "sleep.title", "Sleep").also { it.role = "title" })
        add(line(AudioMenuGroup.SLEEP_TIMER, "sleep.off", "Off", checked = timer == null))
        SLEEP_MINUTES.forEach {
            add(line(AudioMenuGroup.SLEEP_TIMER, "sleep.$it", "$it minutes", checked = timer != null && it == RUNNING_MINUTES))
        }
        add(line(AudioMenuGroup.SLEEP_TIMER, "sleep.end", "End of track"))
        add(line(AudioMenuGroup.MORE, "playNext", "Play next", icon = "playNext"))
        add(line(AudioMenuGroup.MORE, "downloaded", "Downloaded", icon = "downloaded", checked = true))
        add(line(AudioMenuGroup.MORE, "addToPlaylist", "Add to playlist", icon = "addToPlaylist").also { it.enabled = false })
        add(line(AudioMenuGroup.MORE, "delete", "Delete download", icon = "delete").also {
            it.destructive = true
            it.separatorBefore = true
        })
    }

    private fun technicalLines() = listOf("Audio codec" to "AAC", "Bitrate" to "62.81 Kbps", "Play method" to "Direct Play")
        .map { (label, value) -> RemoteTechnicalLineRecord().also { it.label = label; it.value = value } }

    fun config() = AudioPlayerConfigRecord().also {
        val onTv = look.output != null
        it.metadata = MetadataRecord().also { metadata ->
            metadata.itemId = rowId(number())
            metadata.title = title(number())
            metadata.subtitle = ARTIST
            metadata.artworkUri = look.artwork
            metadata.artworkAspectRatio = 1.0
        }
        it.playing = playing
        it.positionSec = inTrack
        it.durationSec = TRACK_SEC
        it.shuffled = shuffled
        it.repeat = repeat.js
        it.favorite = favorite
        it.sleepTimerLabel = timer?.let { left -> "%d:%02d".format(Locale.ROOT, left / 60, left % 60) }
        it.sleepTimerSpoken = timer?.let { left -> "${(left + 59) / 60} minutes" }
        it.outputName = look.output
        it.reconnecting = look.reconnecting
        it.menu = menu() + book?.speedLines().orEmpty()
        it.list = openList?.let { id ->
            book?.list(id, look.title, look.artwork) ?: if (id == PLAYLISTS) playlists() else queueList()
        }
        it.technicalLines = if (technicalInfo) technicalLines() else null
        it.tint = look.tint?.split(",")?.takeIf { parts -> parts.size == 3 }?.let { (top, bottom, accent) ->
            RemoteTintRecord().also { tint -> tint.top = top; tint.bottom = bottom; tint.accent = accent }
        }
        it.capabilities.apply {
            shuffle = true
            shuffleEnabled = !onTv
            repeat = true
            favorite = true
            queue = true
            queueEdit = !onTv
            sleepTimer = !onTv
            showsPreviousNext = true
            canGoNext = track < this@ProbeMusic.queue.lastIndex
        }
        book?.fill(it, look.title)
    }

    companion object {
        private const val TRACK_SEC = 240.0
        private const val ARTIST = "Bench artist"
        private const val QUEUE = "queue"
        private const val PLAYLISTS = "playlists"
        private const val NEW_PLAYLIST = "playlist.new"
        private val PLAYLIST_NAMES = listOf("Road songs", "Quiet evenings", "Sunday morning")

        /** AUDIO_PLAYER_LIST_WINDOW (constants/AudioPlayer.ts). */
        private const val LIST_WINDOW = 400

        /** How long the check of an add stays before the list closes. */
        private const val CHECK_MS = 1_000L
        private val SLEEP_MINUTES = listOf(5, 10, 15, 30, 45, 60, 90)

        /** The one length it runs; the others only write their line in the log. */
        private const val RUNNING_MINUTES = 30
    }
}

/**
 * `adb shell am broadcast -n <package>/expo.modules.mpvplayer.nativeplayer.audio.AudioPlayerProbeReceiver -a expo.modules.mpvplayer.AUDIO_PLAYER_PROBE`,
 * with `--es artwork <url>`, `--es tint '#top,#bottom,#accent'`, `--es output <TV name>`, `--ez reconnecting true`,
 * `--es title <title>`, `--ei delay <ms>`, `--ei queue <tracks>`, `--ei track <index>`, `--ez readOnly true`,
 * `--ez refuseMoves true`, `--es list playlists`, `--ez refuseCreate true` and `--ez refuseAdd true` if wanted; or a
 * book with `--ez book true`, `--ei chapters <n>`, `--ez finished true`, `--ei bookmarks <n>` and
 * `--es tabs <titles>`.
 */
class AudioPlayerProbeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != AudioPlayerProbe.ACTION) return
        val look = AudioPlayerProbe.Look(
            artwork = intent.getStringExtra("artwork"),
            tint = intent.getStringExtra("tint"),
            output = intent.getStringExtra("output"),
            reconnecting = intent.getBooleanExtra("reconnecting", false),
            title = intent.getStringExtra("title"),
            delayMs = intent.getIntExtra("delay", 0).toLong(),
            queue = intent.getIntExtra("queue", 11),
            track = intent.getIntExtra("track", 0),
            readOnly = intent.getBooleanExtra("readOnly", false),
            refuseMoves = intent.getBooleanExtra("refuseMoves", false),
            list = intent.getStringExtra("list"),
            refuseCreate = intent.getBooleanExtra("refuseCreate", false),
            refuseAdd = intent.getBooleanExtra("refuseAdd", false),
            book = intent.getBooleanExtra("book", false),
            chapters = intent.getIntExtra("chapters", 12),
            finished = intent.getBooleanExtra("finished", false),
            bookmarks = intent.getIntExtra("bookmarks", 3),
            tabs = intent.getStringExtra("tabs"),
        )
        AudioPlayerProbe.run(OutputPickerPresenter.currentActivity(), look = look)
    }
}
