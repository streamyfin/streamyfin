package expo.modules.mpvplayer.nativeplayer

import android.accessibilityservice.AccessibilityServiceInfo
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsNode
import org.junit.Assert.assertTrue
import org.robolectric.Shadows.shadowOf

/** TalkBack's cursor, moved as TalkBack moves it: by asking the view for it, for one of its nodes. */
internal object TalkBackCursor {
    fun moveTo(root: ViewRootForTest, node: SemanticsNode) {
        val manager = shadowOf(root.view.context.getSystemService(AccessibilityManager::class.java))
        manager.setEnabledAccessibilityServiceList(listOf(AccessibilityServiceInfo()))
        manager.setEnabled(true)
        manager.setTouchExplorationEnabled(true)
        PlayerTestLooper.run()
        assertTrue(root.view.accessibilityNodeProvider.performAction(node.id, AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null))
    }
}
