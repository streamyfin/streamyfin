package expo.modules.mpvplayer.audio

import android.content.Context
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.mpvplayer.DeviceKind

/**
 * The audio engine as JS sees it (`StreamyfinAudio`, modules/mpv-player/src/audio). The engine is made at the
 * first call and released with the module; on a TV the module answers unavailable and makes nothing.
 */
class AudioModule : Module() {
    // Expo drops the module's app context right after OnDestroy: an event still queued has to know it is late.
    @Volatile
    private var destroyed = false

    private var engine: AudioEngine? = null

    private val context: Context
        get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

    private val available by lazy { !DeviceKind.isTelevision(context) }

    @Synchronized
    private fun engine(): AudioEngine? {
        if (destroyed || !available) return null
        return engine ?: AudioEngine(context) { event -> if (!destroyed) send(event) }.also { engine = it }
    }

    private fun perform(work: (AudioCore) -> Unit) {
        engine()?.perform(work)
    }

    override fun definition() = ModuleDefinition {
        Name("StreamyfinAudio")

        Events(
            "onAudioState", "onAudioProgress", "onAudioSeeked", "onAudioAdvanced", "onAudioEnded",
            "onAudioRemoteRequest", "onAudioSleepTimer", "onAudioError",
        )

        OnDestroy {
            destroyed = true
            synchronized(this@AudioModule) {
                engine?.release()
                engine = null
            }
        }

        Function("isAvailable") { available }

        AsyncFunction("load") { track: Map<String, Any?>, options: Map<String, Any?> ->
            val parsed = track(track)
            val start = (options["startSeconds"] as? Number)?.toDouble() ?: 0.0
            val play = options["play"] as? Boolean ?: true
            val rate = (options["rate"] as? Number)?.toDouble() ?: 1.0
            perform { it.load(parsed, start, play, rate) }
        }

        AsyncFunction("setNext") { track: Map<String, Any?>? ->
            val parsed = track?.let(::track)
            perform { it.setNext(parsed) }
        }

        AsyncFunction("play") { perform { it.play() } }

        AsyncFunction("pause") { perform { it.pause() } }

        AsyncFunction("seekTo") { seconds: Double -> perform { it.seekTo(seconds) } }

        AsyncFunction("setRate") { rate: Double -> perform { it.setRate(rate) } }

        AsyncFunction("setVolume") { volume: Double -> perform { it.setVolume(volume) } }

        AsyncFunction("setStopAt") { seconds: Double? -> perform { it.setStopAt(seconds) } }

        AsyncFunction("setSleepTimer") { durationMs: Double?, fadeMs: Double ->
            perform { it.setSleepTimer(durationMs?.toLong(), fadeMs.toLong()) }
        }

        AsyncFunction("setRemoteControls") { controls: Map<String, Any?> ->
            engine()?.setRemoteControls(
                kind = controls["kind"] as? String ?: "music",
                skipBackSeconds = (controls["skipBackSeconds"] as? Number)?.toDouble() ?: 10.0,
                skipForwardSeconds = (controls["skipForwardSeconds"] as? Number)?.toDouble() ?: 30.0,
                askPlayAfterPausedMs = (controls["askPlayAfterPausedMs"] as? Number)?.toLong(),
            )
        }

        AsyncFunction("setNowPlaying") { info: Map<String, Any?> ->
            engine()?.setNowPlaying(
                title = info["title"] as? String ?: "",
                artist = info["artist"] as? String,
                album = info["album"] as? String,
                artworkUrl = info["artworkUrl"] as? String,
                artworkHeaders = strings(info["artworkHeaders"]),
            )
        }

        AsyncFunction("stop") { perform { it.stop() } }

        // Never makes the engine: nothing loaded yet reads as null.
        Function("getSnapshot") { engine?.snapshot() }
    }

    private fun strings(value: Any?): Map<String, String>? =
        (value as? Map<*, *>)?.entries?.mapNotNull { (k, v) -> if (k is String && v is String) k to v else null }?.toMap()

    private fun track(raw: Map<String, Any?>) = AudioTrack(
        id = raw["id"] as? String ?: "",
        url = raw["url"] as? String ?: "",
        headers = strings(raw["headers"]) ?: emptyMap(),
        title = raw["title"] as? String ?: "",
        artist = raw["artist"] as? String,
        album = raw["album"] as? String,
        artworkUrl = raw["artworkUrl"] as? String,
        artworkHeaders = strings(raw["artworkHeaders"]),
        durationSeconds = (raw["durationSeconds"] as? Number)?.toDouble(),
        volume = (raw["volume"] as? Number)?.toDouble() ?: 1.0,
        fastSeek = raw["fastSeek"] as? Boolean ?: false,
    )

    private fun send(event: AudioEvent) {
        when (event) {
            is AudioEvent.State -> sendEvent(
                "onAudioState",
                mapOf(
                    "trackId" to event.trackId, "state" to event.state.name.lowercase(),
                    "playWhenReady" to event.playWhenReady, "positionSeconds" to event.positionSeconds,
                    "durationSeconds" to event.durationSeconds, "cause" to event.cause.name.lowercase(),
                ),
            )
            is AudioEvent.Progress -> sendEvent(
                "onAudioProgress",
                mapOf("trackId" to event.trackId, "positionSeconds" to event.positionSeconds, "durationSeconds" to event.durationSeconds),
            )
            is AudioEvent.Seeked -> sendEvent(
                "onAudioSeeked",
                mapOf("trackId" to event.trackId, "positionSeconds" to event.positionSeconds, "cause" to event.cause.name.lowercase()),
            )
            is AudioEvent.Advanced -> sendEvent(
                "onAudioAdvanced",
                mapOf(
                    "fromTrackId" to event.fromTrackId, "fromPositionSeconds" to event.fromPositionSeconds,
                    "toTrackId" to event.toTrackId,
                ),
            )
            is AudioEvent.Ended -> sendEvent(
                "onAudioEnded", mapOf("trackId" to event.trackId, "positionSeconds" to event.positionSeconds),
            )
            is AudioEvent.RemoteRequest -> sendEvent(
                "onAudioRemoteRequest", mapOf("request" to event.request, "positionSeconds" to event.positionSeconds),
            )
            is AudioEvent.SleepTimer -> sendEvent(
                "onAudioSleepTimer", mapOf("reason" to event.reason, "positionSeconds" to event.positionSeconds),
            )
            is AudioEvent.Error -> sendEvent(
                "onAudioError",
                mapOf("trackId" to event.trackId, "message" to event.message, "positionSeconds" to event.positionSeconds),
            )
        }
    }
}
