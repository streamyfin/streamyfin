package expo.modules.mpvplayer.audio

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.util.Log
import java.util.Locale

// The device proof of the audio engine, in debug builds only (e2e/README.md, "Audio engine probe"): a
// broadcast hands it two tracks, it runs a fixed script on an engine of its own and logs what the engine
// did under the tag AudioEngineProbe. Nothing it logs carries a URL or a header: the token rides on them.

/**
 * The script: track 1 from 20 s before its end, track 2 armed as next; after the advance, pause at 5 s,
 * play at 8 s, seek to 30 s at 12 s, seek to 5 s before the end at 16 s; after the end, play (from the
 * start), then stop once it played `playSeconds`. The whole run plays at `rate`, set by the first load.
 */
internal class AudioEngineProbe(
    private val engine: AudioEngine,
    private val track1: AudioTrack,
    private val track2: AudioTrack,
    private val playSeconds: Double,
    private val rate: Double,
    // On, mpv's info log comes up to see an audio output reopen; libmpv then prints it to logcat, the stream
    // URL with it (never a header). Off, mpv's log stays as the app has it, and a reopen cannot be seen.
    private val mpvLog: Boolean,
    private val log: (String) -> Unit,
) {
    // Every field below is touched on the main thread only: the engine's hooks hop there first.
    private val main = Handler(Looper.getMainLooper())
    private var duration1 = 0.0
    private var duration2 = 0.0
    private var started = false
    private var restarted = false
    private var awaitingReplay = false

    // The gap: the last position of track 1 and when it came, then the first of track 2 after the advance.
    private var lastPositionAt = 0L
    private var advancedFrom: Pair<Double, Long>? = null
    private var advancedAt = 0L
    private var aoOpened = false

    private var cpuAt = 0L
    private var wallAt = 0L
    private val cpuTick = object : Runnable {
        override fun run() {
            val cpu = Process.getElapsedCpuTime()
            val wall = SystemClock.elapsedRealtime()
            if (wallAt > 0) log("cpu ${format(100.0 * (cpu - cpuAt) / (wall - wallAt))}")
            cpuAt = cpu
            wallAt = wall
            main.postDelayed(this, CPU_EVERY_MS)
        }
    }

    fun start() {
        engine.debugPositions = { position ->
            // Read when mpv gives the position: a wait for the main thread would count as a gap.
            val at = SystemClock.elapsedRealtime()
            main.post { onPosition(position, at) }
        }
        if (mpvLog) engine.debugLog = { module, text ->
            // mpv says so when it opens an audio output: between two tracks, a reopen is a gap.
            if (text.startsWith("AO: [")) {
                main.post {
                    aoOpened = true
                    log("mpv[$module] $text")
                }
            }
        }
        engine.setRemoteControls("music", 10.0, 30.0, null)
        main.post(cpuTick)
        // Paused at 0 until the duration is known, then 20 s before the end.
        engine.perform { it.load(track1, 0.0, false, rate) }
    }

    fun onEvent(event: AudioEvent) {
        when (event) {
            is AudioEvent.State -> {
                log("state ${event.state.name.lowercase()} ${format(event.positionSeconds)}")
                if (!started && event.trackId == track1.id && event.durationSeconds > 0 && event.state == AudioState.PAUSED) {
                    started = true
                    duration1 = event.durationSeconds
                    step("start-20s") { core ->
                        core.seekTo(maxOf(0.0, duration1 - LEAD_SECONDS))
                        core.setNext(track2)
                        core.play()
                    }
                }
                if (event.trackId == track2.id && event.durationSeconds > 0) duration2 = event.durationSeconds
                // From here, not from the ask: a reload slower than playSeconds would be stopped before a sound.
                if (awaitingReplay && event.state == AudioState.PLAYING) {
                    awaitingReplay = false
                    at((playSeconds * 1000).toLong()) { stopAndFinish() }
                }
            }
            is AudioEvent.Progress -> log("state playing ${format(event.positionSeconds)}")
            is AudioEvent.Seeked -> log("seeked ${format(event.positionSeconds)} cause=${event.cause.name.lowercase()}")
            is AudioEvent.Advanced -> {
                advancedFrom = event.fromPositionSeconds to lastPositionAt
                advancedAt = SystemClock.elapsedRealtime()
                aoOpened = false
                at(5_000) { step("pause") { it.pause() } }
                at(8_000) { step("play") { it.play() } }
                at(12_000) { step("seek-30") { it.seekTo(30.0) } }
                at(16_000) { step("seek-end-5s") { it.seekTo(maxOf(0.0, duration2 - 5)) } }
            }
            is AudioEvent.Ended -> {
                log("ended ${format(event.positionSeconds)}")
                if (!restarted) {
                    restarted = true
                    at(2_000) {
                        awaitingReplay = true
                        step("play-after-end") { it.play() }
                    }
                }
            }
            is AudioEvent.RemoteRequest -> log("remote ${event.request}")
            is AudioEvent.SleepTimer -> log("sleepTimer ${event.reason}")
            is AudioEvent.Error -> {
                log("error ${event.message}")
                if (awaitingReplay) {
                    awaitingReplay = false
                    stopAndFinish()
                }
            }
        }
    }

    private fun onPosition(position: Double, now: Long) {
        val from = advancedFrom
        if (from != null && engineTrackIsTrack2() && position > 0) {
            advancedFrom = null
            // Wall time between the last position of track 1 and the first of track 2, less the audio both
            // positions say was played in between: what is left is silence (or overlap, below 0).
            val (fromPosition, fromAt) = from
            val played = (duration1 - fromPosition + position) * 1000 / rate
            val gap = (now - fromAt) - played
            val aoReinit = if (!mpvLog) "unknown" else if (aoOpened) "yes" else "no"
            log("advanced gapMs=${gap.toLong()} aoReinit=$aoReinit")
        }
        lastPositionAt = now
    }

    private fun engineTrackIsTrack2() = engine.snapshot()?.get("trackId") == track2.id ||
        SystemClock.elapsedRealtime() - advancedAt < ADVANCE_WINDOW_MS

    private fun step(name: String, work: (AudioCore) -> Unit) {
        log("step $name")
        engine.perform(work)
    }

    private fun at(delayMs: Long, work: () -> Unit) {
        main.postDelayed(work, delayMs)
    }

    private fun stopAndFinish() {
        step("stop") { it.stop() }
        at(1_000) { finish() }
    }

    private fun finish() {
        main.removeCallbacks(cpuTick)
        log("done")
        engine.release()
        current = null
    }

    companion object {
        const val TAG = "AudioEngineProbe"
        const val ACTION = "expo.modules.mpvplayer.AUDIO_ENGINE_PROBE"
        private const val LEAD_SECONDS = 20.0
        private const val CPU_EVERY_MS = 10_000L
        private const val ADVANCE_WINDOW_MS = 5_000L
        private const val DEFAULT_PLAY_SECONDS = 6.0

        private var current: AudioEngineProbe? = null

        private fun format(value: Double) = String.format(Locale.ROOT, "%.1f", value)

        /** One run at a time: a broadcast while one runs does nothing. */
        fun arm(context: Context, intent: Intent) {
            if (current != null) {
                Log.i(TAG, "already running")
                return
            }
            val url1 = intent.getStringExtra("url1")
            val url2 = intent.getStringExtra("url2")
            if (url1.isNullOrEmpty() || url2.isNullOrEmpty()) {
                Log.i(TAG, "needs the url1 and url2 extras")
                return
            }
            val headers = intent.getStringExtra("header")?.split(": ", limit = 2)?.takeIf { it.size == 2 }
                ?.let { (name, value) -> mapOf(name to value) } ?: emptyMap()
            val track1 = AudioTrack(id = "probe-1", url = url1, headers = headers, title = intent.getStringExtra("title1") ?: "Probe track 1")
            val track2 = AudioTrack(id = "probe-2", url = url2, headers = headers, title = intent.getStringExtra("title2") ?: "Probe track 2")
            val playSeconds = intent.getStringExtra("playSeconds")?.toDoubleOrNull() ?: DEFAULT_PLAY_SECONDS
            val rate = intent.getStringExtra("rate")?.toDoubleOrNull()?.takeIf { it > 0 } ?: 1.0
            val mpvLog = intent.getStringExtra("mpvLog") == "on"
            val log: (String) -> Unit = { Log.i(TAG, it) }
            var probe: AudioEngineProbe? = null
            val main = Handler(Looper.getMainLooper())
            val engine = AudioEngine(context.applicationContext) { event -> main.post { probe?.onEvent(event) } }
            probe = AudioEngineProbe(engine, track1, track2, playSeconds, rate, mpvLog, log).also { current = it }
            log("armed, playSeconds=${format(playSeconds)} rate=${format(rate)} mpvLog=${if (mpvLog) "on" else "off"}")
            probe.start()
        }
    }
}

/** `adb shell am broadcast -n <package>/expo.modules.mpvplayer.audio.AudioEngineProbeReceiver -a expo.modules.mpvplayer.AUDIO_ENGINE_PROBE --es url1 … --es url2 … [--es header "Name: value"] [--es playSeconds 600] [--es rate 1.5] [--es mpvLog on]` */
class AudioEngineProbeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == AudioEngineProbe.ACTION) AudioEngineProbe.arm(context, intent)
    }
}
