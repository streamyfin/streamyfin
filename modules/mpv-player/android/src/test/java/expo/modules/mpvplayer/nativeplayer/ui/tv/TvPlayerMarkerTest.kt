package expo.modules.mpvplayer.nativeplayer.ui.tv

import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.ComponentActivity
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import expo.modules.mpvplayer.nativeplayer.PlayerTestLooper
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The end-to-end bench reads on screen that the native controls are up, and over which engine. The name is a
 * resource id for it alone: nothing a viewer sees, hears from TalkBack or reaches with the remote.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w960dp-h540dp-television-xhdpi")
class TvPlayerMarkerTest {
    private val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()

    @Before
    fun holdTheFrames() = PlayerTestLooper.holdFrames()

    @After
    fun releaseTheFrames() {
        activity.setContentView(View(activity))
        PlayerTestLooper.run()
        PlayerTestLooper.releaseFrames()
    }

    private fun show(onMpv: Boolean): ViewRootForTest {
        val viewModel = PlayerViewModel().apply { isMpvEngine = onMpv }
        activity.setContentView(ComposeView(activity).apply { setContent { TvPlayerScreen(viewModel, onZoneChanged = {}) } })
        PlayerTestLooper.run()
        fun views(view: View): List<View> =
            listOf(view) + if (view is ViewGroup) (0 until view.childCount).flatMap { views(view.getChildAt(it)) } else emptyList()
        return views(activity.window.decorView).filterIsInstance<ViewRootForTest>().first()
    }

    private fun every(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::every)

    private fun tagged(root: ViewRootForTest): List<SemanticsNode> =
        every(root.semanticsOwner.rootSemanticsNode).filter { it.config.getOrNull(SemanticsProperties.TestTag) != null }

    /** The tagged nodes as an accessibility service reads them, which is how a test tool finds one by its id. */
    private fun markers(root: ViewRootForTest): List<AccessibilityNodeInfo> =
        tagged(root).map { checkNotNull(root.view.accessibilityNodeProvider.createAccessibilityNodeInfo(it.id)) }

    @Test
    fun theScreenNamesTheEngineItRunsOver() {
        assertEquals(listOf("native-player-mpv"), markers(show(onMpv = true)).map { it.viewIdResourceName })
        assertEquals(listOf("native-player-exoplayer"), markers(show(onMpv = false)).map { it.viewIdResourceName })
    }

    @Test
    fun theNameIsNeitherSpokenNorFocused() {
        val root = show(onMpv = true)
        val marker = markers(root).single()
        assertNull(marker.contentDescription)
        assertNull(marker.text)
        assertFalse(marker.isFocusable)
        assertFalse(marker.isClickable)
        assertFalse(marker.isScreenReaderFocusable)
        // Merging would have TalkBack read the whole screen as one element.
        assertFalse(tagged(root).single().config.isMergingSemanticsOfDescendants)
    }
}
