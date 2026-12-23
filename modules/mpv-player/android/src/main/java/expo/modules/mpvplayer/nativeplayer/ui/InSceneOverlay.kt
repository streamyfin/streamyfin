package expo.modules.mpvplayer.nativeplayer.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Person
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.XRayPersonRecord

/**
 * The In scene panel where the touch player draws it: top right, clear of the bars, across from the technical info.
 * Shown while the controls are, or while paused, as the X-Ray plugin's web overlay is. Information only: it takes no
 * touches, so taps on it reach the player and toggle the controls. Tablets get the larger panel.
 */
@Composable
fun InSceneLayer(viewModel: PlayerViewModel) {
    if (!viewModel.showInScene || viewModel.xray == null) return
    if (!viewModel.controlsVisible && viewModel.isPlaying) return
    Box(
        modifier = Modifier
            .fillMaxSize()
            .windowInsetsPadding(WindowInsets.safeDrawing)
            .padding(top = 64.dp, end = 16.dp),
        contentAlignment = Alignment.TopEnd
    ) {
        InSceneOverlay(viewModel = viewModel, large = LocalConfiguration.current.smallestScreenWidthDp >= 600)
    }
}

/**
 * Who is on screen, from the X-Ray plugin's timeline: each person's headshot, name and character, leading roles
 * first. Shared by the touch player and the TV status layer, which scales it up for viewing distance.
 */
@Composable
fun InSceneOverlay(viewModel: PlayerViewModel, modifier: Modifier = Modifier, large: Boolean = false) {
    val people = viewModel.peopleInScene(viewModel.displayPosition)
    Column(
        modifier = modifier
            .clip(RoundedCornerShape(if (large) 14.dp else 10.dp))
            .background(Color.Black.copy(alpha = 0.7f))
            .padding(if (large) 16.dp else 10.dp)
            .widthIn(max = if (large) 380.dp else 260.dp),
        verticalArrangement = Arrangement.spacedBy(if (large) 12.dp else 8.dp)
    ) {
        Text(
            text = viewModel.strings.get("inScene", "In scene"),
            color = Color.White.copy(alpha = 0.6f),
            fontWeight = FontWeight.SemiBold,
            fontSize = if (large) 15.sp else 12.sp
        )
        if (people.isEmpty()) {
            Text(
                text = viewModel.strings.get("noOneInScene", "No one recognized in this scene"),
                color = Color.White.copy(alpha = 0.8f),
                fontSize = if (large) 15.sp else 12.sp
            )
        } else {
            people.forEach { InScenePersonRow(it, large, viewModel.imageHeaders) }
        }
    }
}

@Composable
private fun InScenePersonRow(person: XRayPersonRecord, large: Boolean, headers: Map<String, String>?) {
    val imageSize = if (large) 52.dp else 32.dp
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(
            modifier = Modifier
                .size(imageSize)
                .clip(CircleShape)
                .background(Color.White.copy(alpha = 0.15f)),
            contentAlignment = Alignment.Center
        ) {
            Icon(
                Icons.Default.Person,
                contentDescription = null,
                tint = Color.White.copy(alpha = 0.6f),
                modifier = Modifier.size(imageSize * 0.55f)
            )
            if (!person.imageUrl.isNullOrBlank()) {
                RemoteImage(url = person.imageUrl, modifier = Modifier.size(imageSize), headers = headers)
            }
        }
        Column(modifier = Modifier.padding(start = if (large) 12.dp else 8.dp)) {
            Text(
                text = person.name,
                color = Color.White,
                fontWeight = FontWeight.SemiBold,
                fontSize = if (large) 17.sp else 13.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            person.role?.takeIf { it.isNotBlank() }?.let {
                Text(
                    text = it,
                    color = Color.White.copy(alpha = 0.6f),
                    fontSize = if (large) 14.sp else 11.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}
