package expo.modules.mpvplayer.nativeplayer

import android.os.Looper
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup.LayoutParams
import androidx.activity.ComponentActivity
import expo.modules.mpvplayer.nativeplayer.engine.PlayerEngine
import java.lang.reflect.Proxy
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A keyboard on the phone player once the focus left the player's own view: Down or Tab moves it
 * to a control, and a control that leaves the screen hands it to the screen behind the player.
 * Space and the arrows then did nothing until the player was closed (bench of 08/12, #2588).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class PhoneOverlayContainerTest {
    private val engineCalls = mutableListOf<String>()

    private val engine = Proxy.newProxyInstance(
        PlayerEngine::class.java.classLoader,
        arrayOf(PlayerEngine::class.java),
    ) { _, method, args ->
        engineCalls += if (method.name == "seekToTracked") "seek ${args[0]}" else method.name
        when (method.returnType) {
            java.lang.Boolean.TYPE -> false
            java.lang.Integer.TYPE -> 0
            java.lang.Double.TYPE -> 0.0
            else -> null
        }
    } as PlayerEngine

    private val viewModel = PlayerViewModel().also {
        it.engine = engine
        it.apply(PlayerPresentConfigRecord().apply {
            stream = StreamConfigRecord().apply { url = "https://server/stream" }
            metadata = MetadataRecord().apply { itemId = "film" }
            ui = UIOptionsRecord().apply { seekForwardSec = 30.0 }
        })
        it.isReadyToSeek = true
        it.onPositionChanged(100.0, duration = 600.0, cacheSeconds = 0.0)
    }

    private val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()

    /** The app's screen under the player, with a view that takes the focus. */
    private val behind = focusable()

    /** The controls, focusable as the Compose host is; they keep Right, as a slider does. */
    private val controls = focusable().apply {
        setOnKeyListener { _, keyCode, _ -> keyCode == KeyEvent.KEYCODE_DPAD_RIGHT }
    }

    private val container = PhoneOverlayContainer(activity, PhoneKeyHandler(viewModel) {})

    private fun focusable() = View(activity).apply {
        isFocusable = true
        isFocusableInTouchMode = true
    }

    @Before
    fun showThePlayer() {
        activity.setContentView(behind)
        container.addView(controls, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        activity.addContentView(container, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        shadowOf(Looper.getMainLooper()).idle()
        container.requestFocus()
    }

    /** A key pressed and released, through the window as a keyboard sends it. */
    private fun press(keyCode: Int) {
        activity.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, keyCode))
        activity.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, keyCode))
    }

    private fun playerCalls() = engineCalls.filter { it == "play" || it.startsWith("seek") }

    @Test
    fun aKeyTheFocusedControlLeavesReachesThePlayer() {
        controls.requestFocus()

        press(KeyEvent.KEYCODE_SPACE)

        assertEquals(listOf("play"), playerCalls())
    }

    @Test
    fun aKeyTheFocusedControlTakesStaysWithIt() {
        controls.requestFocus()

        press(KeyEvent.KEYCODE_DPAD_RIGHT)

        assertEquals(emptyList<String>(), playerCalls())
    }

    @Test
    fun aFocusedControlLeavingTheScreenHandsTheKeysBackToThePlayer() {
        controls.requestFocus()
        container.removeView(controls)

        press(KeyEvent.KEYCODE_SPACE)
        press(KeyEvent.KEYCODE_DPAD_RIGHT)

        assertEquals(listOf("play", "seek 130.0"), playerCalls())
    }
}
