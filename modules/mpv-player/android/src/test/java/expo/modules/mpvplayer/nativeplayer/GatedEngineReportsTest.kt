package expo.modules.mpvplayer.nativeplayer

import expo.modules.mpvplayer.nativeplayer.engine.TransportEngine
import org.junit.Assert.assertEquals
import org.junit.Test

class GatedEngineReportsTest {
    private class Recorder : TransportEngine.Delegate {
        val calls = mutableListOf<String>()
        override fun onPositionChanged(position: Double, duration: Double, cacheSeconds: Double) {
            calls += "position $position/$duration"
        }
        override fun onPauseChanged(isPaused: Boolean) { calls += "pause $isPaused" }
        override fun onLoadingChanged(isLoading: Boolean) { calls += "loading $isLoading" }
        override fun onReadyToSeek() { calls += "ready" }
        override fun onTracksReady() { calls += "tracks" }
        override fun onError(message: String) { calls += "error $message" }
        override fun onVideoDimensionsChanged(width: Int, height: Int) { calls += "size $width" }
        override fun onPlaybackEnded() { calls += "ended" }
    }

    private val recorder = Recorder()
    private var current = true
    private val gated = GatedEngineReports(recorder) { current }

    // The outgoing stream's own timeline is not the replacement's: forwarded, its end dismisses the player over the
    // replacement and its remaining time arms a countdown on it.
    @Test
    fun theOutgoingStreamsTimelineAndEndAreHeldBack() {
        current = false

        gated.onPositionChanged(30.0, 100.0, 0.0)
        gated.onSeekCompleted(requestId = 1L, position = 30.0, duration = 100.0, cacheSeconds = 0.0)
        gated.onPlaybackEnded()

        assertEquals(emptyList<String>(), recorder.calls)
    }

    @Test
    fun theReplacementStreamsReportsAreForwarded() {
        gated.onPositionChanged(30.0, 100.0, 0.0)
        gated.onPlaybackEnded()

        assertEquals(listOf("position 30.0/100.0", "ended"), recorder.calls)
    }

    // The rest describe the player, not a stream: a load state or an error still reaches the chrome.
    @Test
    fun theOtherReportsAreAlwaysForwarded() {
        current = false

        gated.onPauseChanged(true)
        gated.onLoadingChanged(true)
        gated.onError("decoder gone")

        assertEquals(listOf("pause true", "loading true", "error decoder gone"), recorder.calls)
    }
}
