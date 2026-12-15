package expo.modules.mpvplayer.nativeplayer

import android.os.Looper
import java.time.Duration
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowChoreographer

/**
 * The main looper for a test that presents a player. Left free, each frame moves the clock on by
 * itself, so idle() drew the loading player's frames for over two minutes a test. Held, a frame
 * comes only when the clock moves.
 */
internal object PlayerTestLooper {
    // A few frames: a view waiting for its layout holds every message posted after it until one.
    private val FRAMES: Duration = Duration.ofMillis(50)

    fun holdFrames() {
        ShadowChoreographer.setPaused(true)
    }

    fun releaseFrames() {
        ShadowChoreographer.setPaused(false)
    }

    fun run() {
        shadowOf(Looper.getMainLooper()).idleFor(FRAMES)
    }
}
