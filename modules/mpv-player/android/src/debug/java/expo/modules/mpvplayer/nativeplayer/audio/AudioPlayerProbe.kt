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
import expo.modules.mpvplayer.nativeplayer.AudioPlayerMenuLineRecord
import expo.modules.mpvplayer.nativeplayer.MetadataRecord
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.RemoteTechnicalLineRecord
import expo.modules.mpvplayer.nativeplayer.RemoteTintRecord
import expo.modules.mpvplayer.nativeplayer.remote.RemoteScreenState
import expo.modules.mpvplayer.nativeplayer.ui.remote.RemotePlayerScreen
import java.util.Locale

// The device proof of the audio screen, in debug builds only: a broadcast opens it on three made up tracks, with no
// audio session and no TV. The probe stands for the session: it logs each action, then answers it. It goes around the
// module, so a presentPlayer from JS while it is up is not refused. iOS: AudioPlayerProbe.swift.
object AudioPlayerProbe {
    const val ACTION = "expo.modules.mpvplayer.AUDIO_PLAYER_PROBE"
    private const val TAG = "AudioPlayerProbe"
    private const val CLOCK_MS = 1_000L
    private var current: AudioPlayerSession? = null

    /**
     * What the broadcast may change: the artwork's URL (a `file://` one too), the tint JS would send for it
     * (`#top,#bottom,#accent`), a TV's name, which plays the queue and can neither shuffle nor sleep, that TV's session
     * coming back, the title, and how late the answers come.
     */
    data class Look(
        val artwork: String? = null,
        val tint: String? = null,
        val output: String? = null,
        val reconnecting: Boolean = false,
        val title: String? = null,
        val delayMs: Long = 0,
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

        // Later, even with no delay, as JS answers.
        fun answer(change: () -> Unit) {
            schedule(look.delayMs) {
                if (current !== session) return@schedule
                change()
                session.update(music.config())
                log("published ${music.position}, ${if (music.playing) "playing" else "paused"}")
            }
        }

        fun tick() {
            cancelClock = schedule(CLOCK_MS) {
                val track = music.track
                val timed = music.tickTimer()
                val moved = music.tick()
                if (timed || music.track != track) {
                    session.update(music.config())
                } else if (moved) {
                    session.updatePosition(music.position, ProbeMusic.DURATION_SEC)
                }
                tick()
            }
        }

        session = AudioPlayerSession(
            emit = { name, body ->
                if (name == "onDismiss") log("dismissed: ${body["reason"]}")
                if (name == "onTechnicalInfoRequested" || name == "onTechnicalInfoClosed") {
                    log(name)
                    answer { music.technicalInfo = name == "onTechnicalInfoRequested" }
                }
                if (name == "onAudioPlayerAction") {
                    log("action ${listOfNotNull(body["type"], body["positionSec"], body["rate"], body["id"], body["list"]).joinToString(" ")}")
                    answer { music.apply(body) }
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

/** The app's audio session, made up: three tracks on a clock of one second. */
private class ProbeMusic(private val look: AudioPlayerProbe.Look) {
    var track = 0
        private set
    var position = 0.0
        private set
    var playing = false
        private set
    private var shuffled = false
    private var repeat = AudioRepeat.OFF
    private var favorite = false

    /** What is left of the sleep timer, in seconds; null when it is off. */
    private var timer: Int? = null

    /** The panel is open: its lines go out with the config. */
    var technicalInfo = false

    /** One second later; false when nothing moved. */
    fun tick(): Boolean {
        if (!playing) return false
        position += 1
        if (position >= DURATION_SEC) go(track + 1)
        return true
    }

    /** One second less of the sleep timer, paused or not: the bench reads it without starting a track. False when off. */
    fun tickTimer(): Boolean {
        val left = timer ?: return false
        timer = (left - 1).takeIf { it > 0 }
        return true
    }

    fun apply(action: Map<String, Any?>) {
        when (action["type"]) {
            "play" -> playing = true
            "pause" -> playing = false
            "seek" -> position = action["positionSec"] as Double
            "next" -> go(track + 1)
            "previous" -> go(track - 1)
            "shuffle" -> shuffled = !shuffled
            "repeat" -> repeat = AudioRepeat.entries[(repeat.ordinal + 1) % AudioRepeat.entries.size]
            "favorite" -> favorite = !favorite
            "menu" -> when (action["id"]) {
                "sleep.$RUNNING_MINUTES" -> timer = RUNNING_MINUTES * 60
                "sleep.off" -> timer = null
            }
        }
    }

    private fun go(to: Int) {
        track = to.coerceIn(0, TRACKS - 1)
        position = 0.0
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
            metadata.itemId = "probe-${track + 1}"
            metadata.title = look.title ?: "Bench track ${track + 1}"
            metadata.subtitle = "Bench artist"
            metadata.artworkUri = look.artwork
            metadata.artworkAspectRatio = 1.0
        }
        it.playing = playing
        it.positionSec = position
        it.durationSec = DURATION_SEC
        it.shuffled = shuffled
        it.repeat = repeat.js
        it.favorite = favorite
        it.sleepTimerLabel = timer?.let { left -> "%d:%02d".format(Locale.ROOT, left / 60, left % 60) }
        it.outputName = look.output
        it.reconnecting = look.reconnecting
        it.menu = menu()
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
            canGoNext = track < TRACKS - 1
        }
    }

    companion object {
        const val DURATION_SEC = 240.0
        private const val TRACKS = 3
        private val SLEEP_MINUTES = listOf(5, 10, 15, 30, 45, 60, 90)

        /** The one length it runs; the others only write their line in the log. */
        private const val RUNNING_MINUTES = 30
    }
}

/**
 * `adb shell am broadcast -n <package>/expo.modules.mpvplayer.nativeplayer.audio.AudioPlayerProbeReceiver -a expo.modules.mpvplayer.AUDIO_PLAYER_PROBE`,
 * with `--es artwork <url>`, `--es tint '#top,#bottom,#accent'`, `--es output <TV name>`, `--ez reconnecting true`,
 * `--es title <title>` and `--ei delay <ms>` if wanted.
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
        )
        AudioPlayerProbe.run(OutputPickerPresenter.currentActivity(), look = look)
    }
}
