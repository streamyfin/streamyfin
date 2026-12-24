package expo.modules.mpvplayer.audio

import android.os.Looper
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AudioEngineProbeTest {
    private class SilentPlayer : AudioPlayerPort {
        override fun load(track: AudioTrack, startSeconds: Double, paused: Boolean) {}
        override fun setNext(track: AudioTrack?) {}
        override fun setPaused(paused: Boolean) {}
        override fun seek(seconds: Double) {}
        override fun setSpeed(rate: Double) {}
        override fun setVolume(volume: Double) {}
        override fun stop() {}
    }

    private fun pass(seconds: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(seconds))

    // Counted from the ask, a reload slower than playSeconds was stopped before a sound, and still said done.
    @Test
    fun theStopCountsFromTheReturnOfPlaybackNotFromTheAsk() {
        val lines = mutableListOf<String>()
        val track = AudioTrack(id = "probe-2", url = "https://server.test/2", title = "2")
        val engine = AudioEngine(RuntimeEnvironment.getApplication(), {}, Looper.getMainLooper(), SilentPlayer())
        val probe = AudioEngineProbe(engine, track, track, 6.0, 1.0, false) { lines += it }

        probe.onEvent(AudioEvent.Ended(track.id, 90.0))
        pass(20)
        assertTrue("step play-after-end" in lines)
        assertFalse("step stop" in lines)

        probe.onEvent(AudioEvent.State(track.id, AudioState.PLAYING, true, 0.0, 90.0, AudioCause.APP))
        pass(5)
        assertFalse("step stop" in lines)
        pass(3)
        assertTrue("step stop" in lines)
        assertTrue("done" in lines)
    }
}
