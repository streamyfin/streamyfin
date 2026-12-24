package expo.modules.mpvplayer.nativeplayer.ui

import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import expo.modules.mpvplayer.nativeplayer.EpisodeListItemRecord
import expo.modules.mpvplayer.nativeplayer.MetadataRecord
import expo.modules.mpvplayer.nativeplayer.PlayerTestLooper
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The local transport between the brightness and volume sliders, laid out by the real screen. Upright, the row was
 * wider than its room and the next episode button took what was left: 13 dp wide on a 393 dp phone, against the
 * volume slider, and nothing at all on a 360 dp one.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class CenterControlsLayoutTest {
    private val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
    private val density get() = activity.resources.displayMetrics.density
    private val nodes by lazy { everyNode() }

    @Before
    fun holdTheFrames() = PlayerTestLooper.holdFrames()

    @After
    fun releaseTheFrames() {
        activity.setContentView(View(activity))
        PlayerTestLooper.run()
        PlayerTestLooper.releaseFrames()
    }

    /** The player on [episodes] episodes, the one at [current] on screen; a film when there are none. */
    private fun show(episodes: Int, current: Int = 0) {
        val viewModel = PlayerViewModel().apply {
            isBuffering = false
            metadata = MetadataRecord().apply { isEpisode = episodes > 0 }
            episodeList = List(episodes) { EpisodeListItemRecord().apply { itemId = "$it"; isCurrent = it == current } }
        }
        activity.setContentView(ComposeView(activity).apply { setContent { PlayerScreen(viewModel) } })
        PlayerTestLooper.run()
    }

    private fun everyNode(): List<SemanticsNode> {
        fun views(view: View): List<View> =
            listOf(view) + if (view is ViewGroup) (0 until view.childCount).flatMap { views(view.getChildAt(it)) } else emptyList()
        fun walk(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::walk)
        return walk(views(activity.window.decorView).filterIsInstance<ViewRootForTest>().first().semanticsOwner.rootSemanticsNode)
    }

    private fun node(label: String): SemanticsNode =
        nodes.single { it.config.getOrNull(SemanticsProperties.ContentDescription)?.firstOrNull() == label }

    private fun dp(px: Float) = px / density

    private fun assertEveryButtonIsWholeAndApart(vararg labels: String) {
        val buttons = labels.map(::node)
        buttons.zip(labels).forEach { (button, label) ->
            val bounds = button.boundsInRoot
            assertEquals("$label is round", dp(bounds.height), dp(bounds.width), 0.5f)
            val touch = button.touchBoundsInRoot
            assertTrue("$label takes a finger: ${dp(touch.width)} x ${dp(touch.height)}", dp(touch.width) >= 47.5f && dp(touch.height) >= 47.5f)
        }
        buttons.zipWithNext().forEachIndexed { index, (left, right) ->
            val gap = dp(right.touchBoundsInRoot.left - left.touchBoundsInRoot.right)
            assertTrue("${labels[index]} and ${labels[index + 1]} share $gap dp", gap >= -0.5f)
        }
        // The sliders' names sit on their icons, in the middle of pills 36 dp wide.
        val brightness = dp(node("Brightness").boundsInRoot.center.x) + 18
        val volume = dp(node("Volume").boundsInRoot.center.x) - 18
        assertTrue("the row touches the brightness slider", dp(buttons.first().boundsInRoot.left) - brightness >= 4)
        assertTrue("the row touches the volume slider", volume - dp(buttons.last().boundsInRoot.right) >= 4)
    }

    @Test
    @Config(qualifiers = "w360dp-h740dp-port-xxhdpi")
    fun aSmallPhoneUprightHoldsFiveButtons() {
        show(episodes = 3, current = 1)
        assertEveryButtonIsWholeAndApart("Previous Episode", "Seek Backward", "Play", "Seek Forward", "Next Episode")
    }

    @Test
    @Config(qualifiers = "w360dp-h740dp-port-xxhdpi")
    fun aSmallPhoneUprightHoldsTheFirstEpisodesButtons() {
        show(episodes = 3)
        assertEveryButtonIsWholeAndApart("Seek Backward", "Play", "Seek Forward", "Next Episode")
    }

    @Test
    @Config(qualifiers = "w411dp-h891dp-port-420dpi")
    fun aLargePhoneUprightHoldsFiveButtons() {
        show(episodes = 3, current = 1)
        assertEveryButtonIsWholeAndApart("Previous Episode", "Seek Backward", "Play", "Seek Forward", "Next Episode")
    }

    private fun assertUsualRow(sizes: List<Int>, vararg labels: String) {
        val bounds = labels.map { node(it).boundsInRoot }
        assertEquals(sizes, bounds.map { Math.round(dp(it.width)) })
        assertEquals(List(sizes.size - 1) { 28 }, bounds.zipWithNext { left, right -> Math.round(dp(right.left - left.right)) })
    }

    @Test
    @Config(qualifiers = "w740dp-h360dp-land-xxhdpi")
    fun aPhoneOnItsSideKeepsItsSizes() {
        show(episodes = 3, current = 1)
        assertUsualRow(listOf(44, 52, 68, 52, 44), "Previous Episode", "Seek Backward", "Play", "Seek Forward", "Next Episode")
    }

    @Test
    @Config(qualifiers = "w360dp-h740dp-port-xxhdpi")
    fun aFilmUprightKeepsItsSizes() {
        show(episodes = 0)
        assertUsualRow(listOf(52, 68, 52), "Seek Backward", "Play", "Seek Forward")
    }
}
