package expo.modules.mpvplayer.nativeplayer.ui.remote

import android.view.KeyEvent
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Circle
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import expo.modules.mpvplayer.cast.playback.PlayOnEngine
import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import expo.modules.mpvplayer.nativeplayer.remote.RemoteControls

private val KeyShape = RoundedCornerShape(10.dp)
private val KeyFill = Color.White.copy(alpha = PlayerConstants.LIST_FILL_ALPHA)
private val Secondary = Color.White.copy(alpha = PlayerConstants.LIST_SECONDARY_ALPHA)
private val Target = PlayerConstants.REMOTE_BUTTON_SMALL_DP.dp

/**
 * What a Play On device takes beside what it plays, each part only when the device has it: the navigation pad, a text
 * typed where its cursor is, a message shown on it. A sheet like the audio screen's list, opened from the remote screen
 * or from the output sheet; [text] is that opener's words. Twin: RemoteControlsPanel.swift.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RemoteControlsPanel(
    engine: PlayOnEngine,
    controls: RemoteControls,
    /** False while the connection comes back, as the transport is. */
    enabled: Boolean,
    text: (key: String, fallback: String) -> String,
    onVolumeKey: (KeyEvent) -> Boolean,
    onDismiss: () -> Unit,
    onPress: () -> Unit = {},
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = Color(PlayerConstants.LIST_SHEET_COLOR),
        contentColor = Color.White,
    ) {
        // The sheet is a window of its own: the volume keys reach the device from here too.
        val focus = remember { FocusRequester() }
        LaunchedEffect(Unit) { focus.requestFocus() }
        Column(
            Modifier
                .fillMaxWidth()
                .onPreviewKeyEvent { onVolumeKey(it.nativeKeyEvent) }
                .focusRequester(focus)
                .focusable()
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = PlayerConstants.LIST_SIDE_MARGIN_DP.dp)
                .padding(bottom = PlayerConstants.LIST_HEADER_BOTTOM_DP.dp)
                .inert(!enabled),
            verticalArrangement = Arrangement.spacedBy(PlayerConstants.LIST_HEADER_GAP_DP.dp * 2),
        ) {
            Text(
                text("remotePad", "Navigate and type"),
                fontSize = PlayerConstants.LIST_HEADING_SP.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier.semantics { heading() },
            )
            val send = text("remoteSend", "Send")
            if (controls.navigate) Pad(engine, enabled, text, onPress)
            if (controls.text) {
                SendField(text("remoteText", "Type on this device"), send, enabled, engine::sendText)
            }
            if (controls.message) {
                SendField(text("remoteMessage", "Show a message on this device"), send, enabled, engine::sendMessage)
            }
        }
    }
}

/** The arrows around select, and under them back, home and the context menu. */
@Composable
private fun Pad(engine: PlayOnEngine, enabled: Boolean, text: (String, String) -> String, onPress: () -> Unit) {
    @Composable
    fun Key(icon: ImageVector, name: String, fallback: String, command: String) {
        IconButton(
            onClick = {
                onPress()
                engine.command(command)
            },
            enabled = enabled,
            modifier = Modifier.size(width = Target * 1.5f, height = Target * 1.25f).clip(KeyShape).background(KeyFill),
        ) {
            Icon(icon, contentDescription = text(name, fallback), tint = Color.White)
        }
    }
    val gap = 12.dp
    // A direction is a place on that screen: left stays on the left in every language.
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        Column(
            Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(gap),
        ) {
            Key(Icons.Default.KeyboardArrowUp, "remoteUp", "Up", "MoveUp")
            Row(horizontalArrangement = Arrangement.spacedBy(gap)) {
                Key(Icons.AutoMirrored.Filled.KeyboardArrowLeft, "remoteLeft", "Left", "MoveLeft")
                Key(Icons.Default.Circle, "remoteSelect", "Select", "Select")
                Key(Icons.AutoMirrored.Filled.KeyboardArrowRight, "remoteRight", "Right", "MoveRight")
            }
            Key(Icons.Default.KeyboardArrowDown, "remoteDown", "Down", "MoveDown")
            Row(Modifier.padding(top = gap), horizontalArrangement = Arrangement.spacedBy(gap)) {
                Key(Icons.AutoMirrored.Filled.ArrowBack, "remoteBack", "Back", "Back")
                Key(Icons.Default.Home, "remoteHome", "Home", "GoHome")
                Key(Icons.Default.Menu, "remoteMenu", "Menu", "ToggleContextMenu")
            }
        }
    }
}

/** A field and its send button: sent by the button or the keyboard's Send, then empty again. */
@Composable
private fun SendField(label: String, send: String, enabled: Boolean, action: (String) -> Unit) {
    var text by rememberSaveable { mutableStateOf("") }
    fun submit() {
        if (text.isEmpty() || !enabled) return
        action(text)
        text = ""
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        // Named by its label, which TalkBack reads with what is typed: a content description would replace that.
        TextField(
            value = text,
            onValueChange = { text = it },
            label = { Text(label) },
            enabled = enabled,
            singleLine = true,
            shape = KeyShape,
            colors = TextFieldDefaults.colors(
                focusedContainerColor = KeyFill,
                unfocusedContainerColor = KeyFill,
                disabledContainerColor = KeyFill,
                focusedTextColor = Color.White,
                unfocusedTextColor = Color.White,
                cursorColor = Color.White,
                focusedIndicatorColor = Color.Transparent,
                unfocusedIndicatorColor = Color.Transparent,
                disabledIndicatorColor = Color.Transparent,
                focusedLabelColor = Secondary,
                unfocusedLabelColor = Secondary,
            ),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
            keyboardActions = KeyboardActions(onSend = { submit() }),
            modifier = Modifier.weight(1f),
        )
        Box(Modifier.width(8.dp))
        TextButton(
            onClick = { submit() },
            enabled = enabled && text.isNotEmpty(),
            // Two fields, two buttons that read the same: each says which it sends.
            modifier = Modifier.heightIn(min = Target).semantics { contentDescription = "$send, $label" },
        ) {
            Text(send, fontWeight = FontWeight.SemiBold)
        }
    }
}
