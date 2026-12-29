package expo.modules.mpvplayer.nativeplayer.ui

import android.view.View
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsPropertyReceiver
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.semantics.testTagsAsResourceId
import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import kotlin.math.abs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.withContext

/**
 * The position the element tagged [tag] (see [cursorTag]) gives TalkBack. It follows the playback, for whoever comes to
 * it to hear the right time, until TalkBack's cursor is on it: a change there is read out, and that voice pauses a book,
 * which never moved on. Under the cursor it changes after a skip, a pause asked for, a pause that lasts far from what
 * was said, and once a minute.
 */
@Composable
internal fun rememberSpokenPosition(viewModel: PlayerViewModel, tag: String): State<Double> {
    val view = LocalView.current
    val said = remember(viewModel) { mutableDoubleStateOf(viewModel.barPosition) }
    LaunchedEffect(viewModel, view, tag) {
        var last = viewModel.barPosition
        // Once a second, not once a frame: the cursor is asked for each time.
        snapshotFlow { listOf(viewModel.barPosition.toInt(), viewModel.isScrubbing, viewModel.spokenPlaying, viewModel.pauseAsked) }.collectLatest {
            val now = viewModel.barPosition
            val step = if (viewModel.spokenPlaying) PlayerConstants.SPOKEN_POSITION_STEP_SEC else PlayerConstants.SPOKEN_POSITION_JUMP_SEC
            val moved = viewModel.isScrubbing || viewModel.pauseAsked || abs(now - last) > PlayerConstants.SPOKEN_POSITION_JUMP_SEC
            last = now
            // Asked again until it leaves: a paused position calls nothing here.
            if (!moved && abs(now - said.doubleValue) < step) withContext(Dispatchers.Main) {
                while (view.hasCursorOn(tag)) delay(PlayerConstants.SPOKEN_CURSOR_CHECK_MS)
            }
            said.doubleValue = now
        }
    }
    return said
}

/** Names an element for [hasCursorOn]: Compose tells nobody where TalkBack's cursor is but through its nodes. */
internal fun SemanticsPropertyReceiver.cursorTag(tag: String) {
    testTag = tag
    testTagsAsResourceId = true
}

private fun View.hasCursorOn(tag: String): Boolean =
    context.getSystemService(AccessibilityManager::class.java)?.isTouchExplorationEnabled == true &&
        accessibilityNodeProvider?.findFocus(AccessibilityNodeInfo.FOCUS_ACCESSIBILITY)?.viewIdResourceName == tag
