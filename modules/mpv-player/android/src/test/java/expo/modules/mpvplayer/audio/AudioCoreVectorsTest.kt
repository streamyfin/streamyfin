package expo.modules.mpvplayer.audio

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Replays the shared audio engine vectors (e2e/fixtures/audio-engine) against the audio core. The Swift
 * check replays the same files; see their README before changing a case. Robolectric only provides a
 * real org.json.
 */
@RunWith(RobolectricTestRunner::class)
class AudioCoreVectorsTest {
    private val dir = File(System.getProperty("audioEngineVectors") ?: error("audioEngineVectors is not set"))

    private fun JSONArray.objects() = (0 until length()).map { getJSONObject(it) }

    private fun JSONObject.optDoubleOrNull(key: String) = if (has(key) && !isNull(key)) getDouble(key) else null

    private fun JSONObject.optLongOrNull(key: String) = if (has(key) && !isNull(key)) getLong(key) else null

    private fun JSONObject.optStringOrNull(key: String) = if (has(key) && !isNull(key)) getString(key) else null

    /** Whole numbers print without a decimal point, as in the vectors' port strings. */
    private fun num(value: Double) = if (value == Math.rint(value) && Math.abs(value) < 1e15) value.toLong().toString() else value.toString()

    private class RecordingPort(private val num: (Double) -> String) : AudioPlayerPort {
        val calls = mutableListOf<String>()

        override fun load(track: AudioTrack, startSeconds: Double, paused: Boolean) {
            calls += "load ${track.id} ${num(startSeconds)} ${if (paused) "paused" else "playing"}"
        }

        override fun setNext(track: AudioTrack?) {
            calls += "next ${track?.id ?: "-"}"
        }

        override fun setPaused(paused: Boolean) {
            calls += "paused $paused"
        }

        override fun seek(seconds: Double) {
            calls += "seek ${num(seconds)}"
        }

        override fun setSpeed(rate: Double) {
            calls += "speed ${num(rate)}"
        }

        override fun setVolume(volume: Double) {
            calls += "volume ${num(volume)}"
        }

        override fun stop() {
            calls += "stop"
        }
    }

    private fun cause(step: JSONObject) = when (step.optString("cause", "app")) {
        "remote" -> AudioCause.REMOTE
        "interruption" -> AudioCause.INTERRUPTION
        else -> AudioCause.APP
    }

    private fun remoteCommand(name: String) = when (name) {
        "play" -> RemoteCommand.PLAY
        "pause" -> RemoteCommand.PAUSE
        "toggle" -> RemoteCommand.TOGGLE
        "next" -> RemoteCommand.NEXT
        "previous" -> RemoteCommand.PREVIOUS
        "seek" -> RemoteCommand.SEEK
        "skipForward" -> RemoteCommand.SKIP_FORWARD
        "skipBack" -> RemoteCommand.SKIP_BACK
        else -> error("unknown remote command $name")
    }

    private fun run(core: AudioCore, tracks: Map<String, AudioTrack>, step: JSONObject) {
        fun track(key: String) = step.optStringOrNull(key)?.let { tracks[it] ?: error("unknown track $it") }
        if (step.has("call")) {
            when (val call = step.getString("call")) {
                "load" -> core.load(
                    track("track")!!,
                    step.optDouble("start", 0.0),
                    step.optBoolean("play", true),
                    step.optDouble("rate", 1.0),
                )
                "setNext" -> core.setNext(track("track"))
                "play" -> core.play(cause(step))
                "pause" -> core.pause(cause(step))
                "stop" -> core.stop(cause(step))
                "seekTo" -> core.seekTo(step.getDouble("seconds"), cause(step))
                "seekBy" -> core.seekBy(step.getDouble("seconds"), cause(step))
                "setRate" -> core.setRate(step.getDouble("rate"))
                "setVolume" -> core.setVolume(step.getDouble("volume"))
                "setStopAt" -> core.setStopAt(step.optDoubleOrNull("seconds"))
                "setSleepTimer" -> core.setSleepTimer(step.optLongOrNull("durationMs"), step.optLong("fadeMs", 0))
                "setAskPlayAfterPausedMs" -> core.setAskPlayAfterPausedMs(step.optLongOrNull("ms"))
                "remote" -> core.remote(
                    remoteCommand(step.getString("command")),
                    step.optDoubleOrNull("value"),
                    step.optLong("pausedForMs", 0),
                )
                "interruption" -> core.interruption(step.getBoolean("began"), step.optBoolean("shouldResume", false))
                else -> error("unknown call $call")
            }
        } else {
            when (val signal = step.getString("signal")) {
                "fileStarted" -> core.onFileStarted(step.getString("track"))
                "fileLoaded" -> core.onFileLoaded(step.getString("track"), step.getDouble("duration"))
                "position" -> core.onPosition(step.getDouble("seconds"))
                "buffering" -> core.onBuffering(step.getBoolean("on"))
                "seekDone" -> core.onSeekDone(step.optBoolean("arrived", true), step.optDoubleOrNull("at"))
                "endFile" -> core.onEndFile(step.getBoolean("eof"), step.optStringOrNull("message"))
                "idle" -> core.onIdle()
                "tick" -> core.onTick(step.getLong("ms"))
                else -> error("unknown signal $signal")
            }
        }
    }

    private fun name(state: AudioState) = state.name.lowercase()

    private fun name(cause: AudioCause) = cause.name.lowercase()

    /** An event as the vectors spell it. */
    private fun fields(event: AudioEvent): Map<String, Any?> = when (event) {
        is AudioEvent.State -> mapOf(
            "type" to "state", "trackId" to event.trackId, "state" to name(event.state),
            "playWhenReady" to event.playWhenReady, "position" to event.positionSeconds,
            "duration" to event.durationSeconds, "cause" to name(event.cause),
        )
        is AudioEvent.Progress -> mapOf(
            "type" to "progress", "trackId" to event.trackId, "position" to event.positionSeconds,
            "duration" to event.durationSeconds,
        )
        is AudioEvent.Seeked -> mapOf(
            "type" to "seeked", "trackId" to event.trackId, "position" to event.positionSeconds, "cause" to name(event.cause),
        )
        is AudioEvent.Advanced -> mapOf(
            "type" to "advanced", "from" to event.fromTrackId, "fromPosition" to event.fromPositionSeconds, "to" to event.toTrackId,
        )
        is AudioEvent.Ended -> mapOf("type" to "ended", "trackId" to event.trackId, "position" to event.positionSeconds)
        is AudioEvent.RemoteRequest -> mapOf("type" to "remoteRequest", "request" to event.request, "position" to event.positionSeconds)
        is AudioEvent.SleepTimer -> mapOf("type" to "sleepTimer", "reason" to event.reason, "position" to event.positionSeconds)
        is AudioEvent.Error -> mapOf(
            "type" to "error", "trackId" to event.trackId, "message" to event.message, "position" to event.positionSeconds,
        )
    }

    private fun same(expected: Any?, actual: Any?): Boolean = when {
        expected == null || expected == JSONObject.NULL -> actual == null
        expected is Number && actual is Number -> Math.abs(expected.toDouble() - actual.toDouble()) < 1e-9
        else -> expected == actual
    }

    /** Only the fields an expected value names are compared. */
    private fun matches(expected: JSONObject, actual: Map<String, Any?>) =
        expected.keys().asSequence().all { key -> same(expected.opt(key), actual[key]) }

    private fun check(case: JSONObject, tracks: Map<String, AudioTrack>) {
        val events = mutableListOf<AudioEvent>()
        val port = RecordingPort(::num)
        val core = AudioCore(port) { events += it }
        case.getJSONObject("input").getJSONArray("steps").objects().forEach { run(core, tracks, it) }

        val expected = case.getJSONObject("expected")
        if (expected.has("events")) {
            val only = expected.optJSONArray("only")?.let { list -> (0 until list.length()).map { list.getString(it) }.toSet() }
            val actual = events.map(::fields).filter { only == null || it["type"] in only }
            val wanted = expected.getJSONArray("events").objects()
            val ok = wanted.size == actual.size && wanted.zip(actual).all { (w, a) -> matches(w, a) }
            if (!ok) fail("events\n  expected: $wanted\n  actual:   $actual")
        }
        if (expected.has("port")) {
            val wanted = expected.getJSONArray("port").let { list -> (0 until list.length()).map { list.getString(it) } }
            assertEquals("port", wanted, port.calls)
        }
        expected.optJSONObject("final")?.let { final ->
            val read = mapOf(
                "state" to name(core.state), "trackId" to core.trackId, "nextTrackId" to core.nextTrackId,
                "position" to core.positionSeconds, "playWhenReady" to core.playWhenReady,
                "sleepTimerRemainingMs" to core.sleepTimerRemainingMs,
            )
            if (!matches(final, read)) fail("final\n  expected: $final\n  actual:   $read")
        }
    }

    private fun replay(file: String): Int {
        val root = JSONObject(File(dir, file).readText())
        val tracks = root.getJSONArray("tracks").objects().associate { raw ->
            val id = raw.getString("id")
            val from = if (raw.optBoolean("local")) "file:///" else "https://server/"
            id to AudioTrack(
                id = id, url = "$from$id.flac", title = id,
                durationSeconds = raw.optDoubleOrNull("durationSeconds"), volume = raw.optDouble("volume", 1.0),
            )
        }
        val cases = root.getJSONArray("cases").objects()
        val failed = cases.mapNotNull { case ->
            runCatching { check(case, tracks) }.exceptionOrNull()?.let { "${case.getString("name")}: ${it.message}" }
        }
        if (failed.isNotEmpty()) fail("$file:\n" + failed.joinToString("\n"))
        return cases.size
    }

    @Test
    fun coreVectors() {
        println("core.json: ${replay("core.json")} cases replayed")
    }

    @Test
    fun sleepTimerVectors() {
        println("sleep-timer.json: ${replay("sleep-timer.json")} cases replayed")
    }
}
