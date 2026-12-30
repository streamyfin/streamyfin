package expo.modules.mpvplayer.nativeplayer.ui

import android.view.View
import android.view.ViewGroup
import android.view.inspector.WindowInspector
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import expo.modules.mpvplayer.nativeplayer.PlayerPresentConfigRecord
import expo.modules.mpvplayer.nativeplayer.PlayerTestLooper
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.StreamConfigRecord
import expo.modules.mpvplayer.nativeplayer.SyncPlayStateRecord
import expo.modules.mpvplayer.nativeplayer.engine.RecordingLocalEngine
import expo.modules.mpvplayer.nativeplayer.ui.remote.SheetActivity
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Where the phone's bar offers the speed: a button of its own, or More when the bar is compact.
 * Native graphics: see AudioPlayerScreenTest.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PlayerTopBarSpeedTest {
    // A menu's window has a title of its own, read from resources: on a plain activity it fails to open, in silence.
    private val activity = Robolectric.buildActivity(SheetActivity::class.java).setup().get()
    private val engine = RecordingLocalEngine()
    private val viewModel = PlayerViewModel().also { it.engine = engine }
    private var compact by mutableStateOf(true)
    private val presets = PlayerConstants.SPEED_PRESETS.map(::speedLabel)

    @Before
    fun holdFrames() = PlayerTestLooper.holdFrames()

    @After
    fun close() {
        viewModel.willTeardown()
        // An open menu asks for a frame after each one: left up, it would hold Compose for the tests after it.
        activity.setContentView(View(activity))
        settle()
        PlayerTestLooper.releaseFrames()
    }

    // A menu fades in and out over several frames.
    private fun settle() = repeat(10) { PlayerTestLooper.run() }

    private fun show(live: Boolean = false) {
        viewModel.applyCapabilities(pictureInPictureSupported = false)
        viewModel.apply(PlayerPresentConfigRecord().apply {
            stream = StreamConfigRecord().apply {
                url = "https://server/stream"
                isLive = live
            }
        })
        activity.setContentView(ComposeView(activity).apply { setContent { PlayerTopBar(viewModel, compact = compact) } })
        settle()
    }

    private fun views(root: View): List<View> =
        if (root is ViewGroup) listOf(root) + (0 until root.childCount).flatMap { views(root.getChildAt(it)) } else listOf(root)

    /** The bar's nodes and those of an open menu, which has a window of its own. */
    private fun nodes(): List<SemanticsNode> {
        fun walk(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::walk)
        return WindowInspector.getGlobalWindowViews().flatMap(::views).filterIsInstance<ViewRootForTest>()
            .flatMap { walk(it.semanticsOwner.rootSemanticsNode) }
    }

    private fun SemanticsNode.texts() = config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text }

    private fun SemanticsNode.press() {
        config[SemanticsActions.OnClick].action!!()
        settle()
    }

    private fun buttons(description: String) =
        nodes().filter { description in it.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() }

    private fun openMore() = buttons("More").single().press()

    private fun speedsShown() = nodes().flatMap { it.texts() }.filter { it in presets }

    @Test
    fun aCompactBarOffersTheSpeedsInMore() {
        show()
        assertTrue(buttons("Speed").isEmpty())

        openMore()
        assertEquals(presets, speedsShown())
        nodes().single { "1.5×" in it.texts() }.press()

        assertEquals(listOf("setSpeed 1.5"), engine.speeds)
        assertEquals(1.5, viewModel.speed, 0.0)
        assertEquals(emptyList<String>(), speedsShown())
    }

    @Test
    fun aWideBarKeepsTheSpeedsOutOfMore() {
        compact = false
        show()
        assertEquals(1, buttons("Speed").size)

        openMore()
        assertMoreIsOpenWithoutSpeeds()
    }

    @Test
    fun aLiveStreamOffersNoSpeed() {
        show(live = true)
        openMore()
        assertMoreIsOpenWithoutSpeeds()
    }

    @Test
    fun aSyncPlayGroupOffersNoSpeed() {
        show()
        viewModel.updateSyncPlay(SyncPlayStateRecord().apply { groupId = "group" })
        settle()
        openMore()
        assertMoreIsOpenWithoutSpeeds()
    }

    @Test
    fun anEngineThatCannotChangeSpeedOffersNone() {
        engine.speedAllowed = false
        show()
        assertFalse(viewModel.capabilities.speed)
        openMore()
        assertMoreIsOpenWithoutSpeeds()
    }

    // Rotate shows the menu did open: a closed one has no speed either.
    private fun assertMoreIsOpenWithoutSpeeds() {
        assertTrue(nodes().any { "Rotate" in it.texts() })
        assertEquals(emptyList<String>(), speedsShown())
    }
}
