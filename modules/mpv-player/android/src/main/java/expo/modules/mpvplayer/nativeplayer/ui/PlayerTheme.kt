package expo.modules.mpvplayer.nativeplayer.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

val PlayerDarkScrim = Color(0x99000000)
val PlayerPillBackground = Color(0x8C000000)
// Streamyfin primary purple — keep in sync with constants/Colors.ts `primary`.
// For shapes: buttons, progress, filled icons that are on. See docs/conventions/colors.md.
val PlayerAccentColor = Color(0xFF9334E9)
// Its light version, for text and thin icons, `primaryLightRGB` there.
val PlayerAccentTextColor = Color(0xFFC084FC)
val PlayerTrackBackground = Color(0x40FFFFFF)

/** What is active or chosen takes this color where a screen provides one (the remote screen does): the chosen
 *  track's check in a menu, the current episode in the list. Null keeps the local chrome's look. */
val LocalPlayerActiveColor = staticCompositionLocalOf<Color?> { null }
val PlayerBufferTrack = Color(0x66FFFFFF)
val PlayerProgressTrack = Color(0xFFFFFFFF)
// The LIVE badge red, keep in sync with constants/Colors.ts `live`.
val PlayerLiveBadgeColor = Color(0xFFEF4444)

private val DarkColorScheme = darkColorScheme(
    primary = Color.White,
    secondary = PlayerAccentColor,
    background = Color.Black,
    surface = Color(0xFF181818),
    onPrimary = Color.Black,
    onSecondary = Color.White,
    onBackground = Color.White,
    onSurface = Color.White,
)

@Composable
fun PlayerTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = DarkColorScheme,
        content = content
    )
}
