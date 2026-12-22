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
import expo.modules.mpvplayer.nativeplayer.MetadataRecord
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.RemoteTintRecord
import expo.modules.mpvplayer.nativeplayer.remote.RemoteScreenState
import expo.modules.mpvplayer.nativeplayer.ui.remote.RemotePlayerScreen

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
     * (`#top,#bottom,#accent`), a TV's name, which plays the queue and can neither shuffle nor sleep, the title, and
     * how late the answers come.
     */
    data class Look(
        val artwork: String? = null,
        val tint: String? = null,
        val output: String? = null,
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
        fun answer(action: Map<String, Any?>) {
            schedule(look.delayMs) {
                if (current !== session) return@schedule
                music.apply(action)
                session.update(music.config())
                log("published ${music.position}, ${if (music.playing) "playing" else "paused"}")
            }
        }

        fun tick() {
            cancelClock = schedule(CLOCK_MS) {
                val track = music.track
                if (music.tick()) {
                    if (music.track == track) session.updatePosition(music.position, ProbeMusic.DURATION_SEC) else session.update(music.config())
                }
                tick()
            }
        }

        session = AudioPlayerSession(
            emit = { name, body ->
                if (name == "onDismiss") log("dismissed: ${body["reason"]}")
                if (name == "onAudioPlayerAction") {
                    log("action ${listOfNotNull(body["type"], body["positionSec"], body["rate"], body["id"], body["list"]).joinToString(" ")}")
                    answer(body)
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
    private var timer: String? = null

    /** One second later; false when nothing moved. */
    fun tick(): Boolean {
        if (!playing) return false
        position += 1
        if (position >= DURATION_SEC) go(track + 1)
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
            "menu" -> if (action["id"] == "sleepTimer") timer = if (timer == null) TIMER_LABEL else null
        }
    }

    private fun go(to: Int) {
        track = to.coerceIn(0, TRACKS - 1)
        position = 0.0
    }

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
        it.sleepTimerLabel = timer
        it.outputName = look.output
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
        private const val TIMER_LABEL = "12:40"
    }
}

/**
 * `adb shell am broadcast -n <package>/expo.modules.mpvplayer.nativeplayer.audio.AudioPlayerProbeReceiver -a expo.modules.mpvplayer.AUDIO_PLAYER_PROBE`,
 * with `--es artwork <url>`, `--es tint '#top,#bottom,#accent'`, `--es output <TV name>`, `--es title <title>` and
 * `--ei delay <ms>` if wanted.
 */
class AudioPlayerProbeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != AudioPlayerProbe.ACTION) return
        val look = AudioPlayerProbe.Look(
            artwork = intent.getStringExtra("artwork"),
            tint = intent.getStringExtra("tint"),
            output = intent.getStringExtra("output"),
            title = intent.getStringExtra("title"),
            delayMs = intent.getIntExtra("delay", 0).toLong(),
        )
        AudioPlayerProbe.run(OutputPickerPresenter.currentActivity(), look = look)
    }
}
