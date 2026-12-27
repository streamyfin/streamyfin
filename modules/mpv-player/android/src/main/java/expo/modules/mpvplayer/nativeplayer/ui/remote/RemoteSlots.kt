package expo.modules.mpvplayer.nativeplayer.ui.remote

import android.graphics.Rect
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.FormatListBulleted
import androidx.compose.material.icons.automirrored.filled.MenuBook
import androidx.compose.material.icons.automirrored.filled.QueueMusic
import androidx.compose.material.icons.filled.Bedtime
import androidx.compose.material.icons.filled.Bookmark
import androidx.compose.material.icons.filled.BookmarkBorder
import androidx.compose.material.icons.filled.Cast
import androidx.compose.material.icons.filled.ClosedCaption
import androidx.compose.material.icons.filled.Devices
import androidx.compose.material.icons.filled.FastForward
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.FavoriteBorder
import androidx.compose.material.icons.filled.Gamepad
import androidx.compose.material.icons.filled.GraphicEq
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.MusicNote
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.AlignmentLine
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.FirstBaseline
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.audio.AudioBarTimes
import expo.modules.mpvplayer.nativeplayer.audio.AudioBottomItem
import expo.modules.mpvplayer.nativeplayer.audio.AudioChapterLine
import expo.modules.mpvplayer.nativeplayer.audio.AudioEmptyArtwork
import expo.modules.mpvplayer.nativeplayer.audio.AudioScreenContent
import expo.modules.mpvplayer.nativeplayer.audio.AudioTrailing
import expo.modules.mpvplayer.nativeplayer.remote.RemoteActive
import expo.modules.mpvplayer.nativeplayer.remote.RemoteFailureLayout
import expo.modules.mpvplayer.nativeplayer.remote.RemoteLayout
import expo.modules.mpvplayer.nativeplayer.remote.RemoteMetrics
import expo.modules.mpvplayer.nativeplayer.remote.RemoteMore
import expo.modules.mpvplayer.nativeplayer.remote.RemoteTopBarEnd
import expo.modules.mpvplayer.nativeplayer.remote.RemoteScreenModel
import expo.modules.mpvplayer.nativeplayer.remote.RemoteScreenState
import expo.modules.mpvplayer.nativeplayer.remote.RemoteSpeech
import expo.modules.mpvplayer.nativeplayer.remote.RemoteTransport
import expo.modules.mpvplayer.nativeplayer.ui.AudioLinesMenu
import expo.modules.mpvplayer.nativeplayer.ui.AudioMenu
import expo.modules.mpvplayer.nativeplayer.ui.CenterControls
import expo.modules.mpvplayer.nativeplayer.ui.MoreMenu
import expo.modules.mpvplayer.nativeplayer.ui.PlayerBottomBar
import expo.modules.mpvplayer.nativeplayer.ui.PlayerBottomBarHorizontalPadding
import expo.modules.mpvplayer.nativeplayer.ui.LocalPlayerActiveColor
import expo.modules.mpvplayer.nativeplayer.ui.RemoteImage
import expo.modules.mpvplayer.nativeplayer.ui.remoteImageHeaders
import expo.modules.mpvplayer.nativeplayer.ui.SubtitleMenu
import expo.modules.mpvplayer.nativeplayer.ui.TransportStyle
import kotlin.math.roundToInt

// The remote screen's six slots (design §3.1), which RemotePlayerScreen places by RemoteArrangement. Twin:
// RemoteSlots.swift.

/** What is on or connected: icon and text, with a dot under the icon (design §3.3). The screen provides the
 *  tint's accent as LocalPlayerActiveColor; this is its fallback. */
val RemoteActiveColor = Color(PlayerConstants.REMOTE_ACTIVE_COLOR)

@Composable
private fun activeColor(): Color = LocalPlayerActiveColor.current ?: RemoteActiveColor

private val RemoteButton = PlayerConstants.REMOTE_BUTTON_SMALL_DP.dp

/** Header: the chevron that closes the screen without stopping the TV, and the "more" menu. */
@Composable
internal fun RemoteHeader(viewModel: PlayerViewModel, screen: RemoteScreenState, model: RemoteScreenModel, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        RemoteChevron(viewModel)
        Spacer(Modifier.weight(1f))
        if (model.showsMoreMenu) RemoteMoreButton(viewModel, screen)
    }
}

/**
 * The artwork, whole, in the box RemoteMetrics gives (a square, or couched the image's own shape), asked for with the
 * user's proxy headers; the image at [image], its own size in the box, with its own corners. [blurred] under the veil
 * of a failure; before Android 12, which has no blur, the image stays sharp under it. [empty]: what the audio screen
 * draws when there is no artwork; null over a TV's video, which leaves the place empty.
 */
@Composable
internal fun RemoteArtwork(viewModel: PlayerViewModel, size: DpSize, image: DpSize, blurred: Boolean, empty: AudioEmptyArtwork?, imageHeaders: Map<String, String>?, modifier: Modifier = Modifier) {
    val url = viewModel.metadata?.artworkUri
    val blur = if (blurred) Modifier.blur(PlayerConstants.REMOTE_FAILURE_BLUR_RADIUS_DP.dp) else Modifier
    Box(modifier.size(size), contentAlignment = Alignment.Center) {
        RemoteImage(
            url = url,
            headers = remoteImageHeaders(viewModel.metadata?.artworkHeaders, imageHeaders),
            contentScale = ContentScale.Fit,
            modifier = Modifier.size(image).clip(RoundedCornerShape(8.dp)).then(blur),
        )
        // On the image's own faint fill.
        if (empty != null && url.isNullOrBlank()) {
            Icon(
                if (empty == AudioEmptyArtwork.BOOK) Icons.AutoMirrored.Filled.MenuBook else Icons.Default.MusicNote,
                contentDescription = null,
                tint = Color.White.copy(alpha = PlayerConstants.AUDIO_EMPTY_ARTWORK_ALPHA),
                modifier = Modifier.size(minOf(image.width, image.height) * PlayerConstants.AUDIO_EMPTY_ARTWORK_SHARE),
            )
        }
    }
}

private val TitleSize = 22.sp

/**
 * Title and subtitle, left-aligned, two lines each at most. [onExtraHeight] hears what they take past their first
 * lines, in dp: the upright poster gives it up (RemoteMetrics.artworkBox).
 */
@Composable
internal fun RemoteTitles(
    viewModel: PlayerViewModel,
    screen: RemoteScreenState,
    modifier: Modifier = Modifier,
    onExtraHeight: (Double) -> Unit = {},
) {
    val metadata = viewModel.metadata
    val density = LocalDensity.current
    // Set as each text is laid out, read here so a change recomposes and is reported after it.
    var titleExtra by remember(metadata?.title) { mutableStateOf(0f) }
    var subtitleExtra by remember(metadata?.subtitle) { mutableStateOf(0f) }
    val extraDp = with(density) { (titleExtra + subtitleExtra).toDp().value.toDouble() }
    SideEffect { onExtraHeight(extraDp) }
    Row(
        modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(PlayerConstants.AUDIO_TRAILING_GAP_DP.dp),
    ) {
        Column(Modifier.weight(1f)) {
            Text(
                text = metadata?.title.orEmpty(),
                color = Color.White,
                fontSize = TitleSize,
                fontWeight = FontWeight.Bold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                onTextLayout = { titleExtra = it.pastFirstLine() },
            )
            metadata?.subtitle?.let { subtitle ->
                Text(
                    text = subtitle,
                    color = Color.White.copy(alpha = 0.7f),
                    fontSize = 15.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    onTextLayout = { subtitleExtra = it.pastFirstLine() },
                )
            }
        }
        when (val trailing = screen.audio?.trailing) {
            null -> Unit
            is AudioTrailing.Favorite -> TrailingButton(
                if (trailing.on) Icons.Default.Favorite else Icons.Default.FavoriteBorder,
                if (trailing.on) {
                    viewModel.strings.get("unfavorite", "Remove from favorites")
                } else {
                    viewModel.strings.get("favorite", "Add to favorites")
                },
                trailing.on,
            ) { screen.sendAudio(mapOf("type" to "favorite")) }
            is AudioTrailing.Bookmark -> TrailingButton(
                if (trailing.on) Icons.Default.Bookmark else Icons.Default.BookmarkBorder,
                AudioScreenContent.bookmarkName(
                    trailing.on,
                    add = viewModel.strings.get("bookmark", "Add a bookmark here"),
                    added = viewModel.strings.get("bookmarkAdded", "Bookmark added"),
                ),
                trailing.on,
            ) { screen.sendAudio(mapOf("type" to "bookmark")) }
        }
    }
}

/** The heart, or a book's bookmark, on the right of the audio screen's titles: in the active color while [on]. */
@Composable
private fun TrailingButton(icon: ImageVector, description: String, on: Boolean, onClick: () -> Unit) {
    IconButton(onClick = onClick, modifier = Modifier.size(RemoteButton)) {
        Icon(
            icon,
            contentDescription = description,
            tint = if (on) activeColor() else Color.White,
            modifier = Modifier.size(24.dp),
        )
    }
}

/** The height a text takes past its first line, in px. */
private fun TextLayoutResult.pastFirstLine(): Float = if (lineCount > 1) size.height - getLineBottom(0) else 0f

/**
 * Places the titles higher by what their first line has above its capitals (the first baseline less the cap height), so
 * the capitals start where the slot does, and no further than [room] (RemoteMetrics.titlesLiftRoom). Around the slot's
 * measure, not under it: the room is reckoned from that measure, and the two would answer each other without end.
 */
internal fun Modifier.capsAtTop(room: Dp): Modifier = layout { measurable, constraints ->
    val placeable = measurable.measure(constraints)
    val baseline = placeable[FirstBaseline]
    val lift = if (baseline == AlignmentLine.Unspecified) {
        0
    } else {
        (baseline - TitleSize.toPx() * PlayerConstants.REMOTE_TITLE_CAP_HEIGHT_EM).toInt().coerceIn(0, room.roundToPx())
    }
    layout(placeable.width, placeable.height - lift) { placeable.place(0, -lift) }
}

/**
 * The bar, the local chrome's: chapter name, the bar with its marks, elapsed on the left, "Ends at" and the duration
 * on the right (or the audio screen's times), the thumbnail bubble while dragging. A book's chapter is JS's, never the
 * view model's: the bar is one chapter long. The segment skip is a band on the artwork, [RemoteSkipBanner].
 */
@Composable
internal fun RemoteBar(
    viewModel: PlayerViewModel,
    screen: RemoteScreenState,
    enabled: Boolean,
    inkToEdges: Boolean,
    modifier: Modifier = Modifier,
) {
    val audio = screen.audio
    val reading = LocalLayoutDirection.current
    Column(modifier.fillMaxWidth()) {
        PlayerBottomBar(
            viewModel = viewModel,
            enabled = enabled,
            horizontalPadding = if (inkToEdges) 0.dp else PlayerBottomBarHorizontalPadding,
            bubbleHeight = PlayerConstants.REMOTE_TRICKPLAY_BUBBLE_HEIGHT_DP.dp,
            audioTimes = audio?.let { AudioBarTimes(it.barNote, it.barAtSpeed) },
            chapterLine = audio?.chapterLine?.let { chapter ->
                {
                    // The bar runs left to right in every language, its title does not.
                    CompositionLocalProvider(LocalLayoutDirection provides reading) {
                        ChapterLine(viewModel, chapter, enabled) {
                            screen.sendAudio(mapOf("type" to "listOpen", "list" to "chapters"))
                        }
                    }
                }
            },
        )
    }
}

/**
 * A book's chapter on the left, as the bar draws a video's, and which one it is on the right, never cut. The whole line
 * opens the chapters. Twin: RemoteChapterLine in RemoteSlots.swift.
 */
@Composable
private fun ChapterLine(viewModel: PlayerViewModel, chapter: AudioChapterLine, enabled: Boolean, onClick: () -> Unit) {
    val name = listOfNotNull(viewModel.strings.get("openChapters", "Chapters"), chapter.title, chapter.count).joinToString()
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = name },
        horizontalArrangement = Arrangement.spacedBy(PlayerConstants.AUDIO_CHAPTER_GAP_DP.dp),
    ) {
        Text(
            text = chapter.title,
            color = Color.White.copy(alpha = 0.75f),
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            // The line's own name says both texts: left theirs, TalkBack read them again after it.
            modifier = Modifier.weight(1f).clearAndSetSemantics {},
        )
        chapter.count?.let {
            Text(text = it, color = Color.White.copy(alpha = 0.6f), fontSize = 12.sp, maxLines = 1, modifier = Modifier.clearAndSetSemantics {})
        }
    }
}

/**
 * Skip the segment the TV is in, as a band across the bottom of the artwork: the artwork's whole width, so a long
 * label in any language stays on one line (cut with an ellipsis past it; TalkBack reads it whole). Hidden in auto
 * mode, where the TV skips by itself, and while [allowed] is false. It fades in and out without moving the screen, the
 * artwork being there in every layout. The last segment shown is kept for the fade out.
 */
@Composable
internal fun RemoteSkipBanner(viewModel: PlayerViewModel, enabled: Boolean, allowed: Boolean, modifier: Modifier = Modifier) {
    val active = viewModel.activeSegment?.takeIf { allowed && skipBannerShows(viewModel) }
    var shown by remember { mutableStateOf(active) }
    if (active != null && active != shown) shown = active
    AnimatedVisibility(visible = active != null, enter = fadeIn(), exit = fadeOut(), modifier = modifier.fillMaxWidth()) {
        val segment = shown ?: return@AnimatedVisibility
        ArtworkBand(viewModel.skipLabel(segment.type), enabled, Icons.Default.FastForward) { viewModel.skipActiveSegment() }
    }
}

/** Whether the TV is in a segment [RemoteSkipBanner] offers to skip. */
internal fun skipBannerShows(viewModel: PlayerViewModel): Boolean = viewModel.activeSegment.let { it != null && it.skipMode != "auto" }

/**
 * A failure said over the image: the veil, the message in its middle and Play here under it when it offers it, in every
 * layout. Play here never rests with the bar: a failed send often leaves the TV stopped, the bar resting. The capsule
 * is laid out first and the message takes what height is left, cut with an ellipsis. [bottomRoomDp] stays free under
 * them, for the skip band. Twin: RemoteFailureVeil in RemoteSlots.swift.
 */
@Composable
internal fun RemoteFailureVeil(
    message: String,
    playHere: String?,
    bottomRoomDp: Double,
    onPlayHere: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier
            .background(Color.Black.copy(alpha = PlayerConstants.REMOTE_FAILURE_VEIL_ALPHA))
            .padding(PlayerConstants.REMOTE_FAILURE_VEIL_GAP_DP.dp)
            .padding(bottom = bottomRoomDp.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(PlayerConstants.REMOTE_FAILURE_VEIL_GAP_DP.dp, Alignment.CenterVertically),
    ) {
        FailureMessage(
            message,
            size = PlayerConstants.REMOTE_FAILURE_MESSAGE_SP,
            line = PlayerConstants.REMOTE_FAILURE_MESSAGE_LINE_SP,
            weight = FontWeight.SemiBold,
            maxLines = PlayerConstants.REMOTE_FAILURE_MESSAGE_MAX_LINES,
            modifier = Modifier.weight(1f, fill = false).widthIn(max = PlayerConstants.REMOTE_FAILURE_MESSAGE_MAX_WIDTH_DP.dp),
        )
        if (playHere != null) PlayHereCapsule(playHere, fill = Color.White, ink = Color.Black, onClick = onPlayHere)
    }
}

/**
 * The same failure where the image is too small for the veil (RemoteFailureLayout): a panel of its own, as wide as the
 * place it is given. Twin: RemoteFailurePanel in RemoteSlots.swift.
 */
@Composable
internal fun RemoteFailurePanel(message: String, playHere: String?, onPlayHere: () -> Unit, modifier: Modifier = Modifier) {
    Column(
        modifier
            // Upright, the scrolling column gives no height limit, and the message's weight needs one or it gets nothing.
            .heightIn(max = LocalConfiguration.current.screenHeightDp.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(PlayerConstants.REMOTE_FAILURE_PANEL_RADIUS_DP.dp))
            .background(Color.Black.copy(alpha = PlayerConstants.REMOTE_FAILURE_PANEL_ALPHA))
            .padding(PlayerConstants.REMOTE_FAILURE_PANEL_PADDING_DP.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(PlayerConstants.REMOTE_FAILURE_PANEL_GAP_DP.dp),
    ) {
        FailureMessage(
            message,
            size = PlayerConstants.REMOTE_FAILURE_PANEL_MESSAGE_SP,
            line = PlayerConstants.REMOTE_FAILURE_PANEL_MESSAGE_LINE_SP,
            weight = null,
            maxLines = PlayerConstants.REMOTE_FAILURE_PANEL_MESSAGE_MAX_LINES,
            modifier = Modifier.weight(1f, fill = false),
        )
        if (playHere != null) {
            PlayHereCapsule(
                playHere,
                fill = Color.White.copy(alpha = PlayerConstants.REMOTE_PLAY_HERE_FILL_ALPHA),
                ink = Color.White,
                onClick = onPlayHere,
            )
        }
    }
}

/** A failure's message: [size] in sp, shrunk to fit [maxLines] but never under its size at 100 %, then cut with an ellipsis. */
@Composable
private fun FailureMessage(message: String, size: Int, line: Int, weight: FontWeight?, maxLines: Int, modifier: Modifier = Modifier) {
    val scaled = with(LocalDensity.current) { size.sp.toDp().value.toDouble() }
    val minShare = RemoteFailureLayout.messageMinShare(size.toDouble(), scaled)
    Text(
        text = message,
        color = Color.White,
        autoSize = TextAutoSize.StepBased(minFontSize = (size * minShare).sp, maxFontSize = size.sp, stepSize = 0.5.sp),
        // A share of the size, so the lines close up as it shrinks.
        lineHeight = (line.toFloat() / size).em,
        fontWeight = weight,
        textAlign = TextAlign.Center,
        maxLines = maxLines,
        overflow = TextOverflow.Ellipsis,
        modifier = modifier,
    )
}

// The play triangle, and the air its drawing keeps in its box on each side, which the capsule's margins do not add to.
private val PlayHereIconSize = 24.dp
private val PlayHereIconStartAir = 8.dp
private val PlayHereIconEndAir = 5.dp

/** Play here: a triangle and its label, on one line, shrunk to half its size before it takes a second one. */
@Composable
private fun PlayHereCapsule(label: String, fill: Color, ink: Color, onClick: () -> Unit) {
    // Only once the smallest size is still too long for one line.
    var wraps by remember(label) { mutableStateOf(false) }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .heightIn(min = RemoteButton)
            .clip(RoundedCornerShape(PlayerConstants.REMOTE_PLAY_HERE_RADIUS_DP.dp))
            .background(fill)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(
                start = PlayerConstants.REMOTE_PLAY_HERE_START_DP.dp - PlayHereIconStartAir,
                end = PlayerConstants.REMOTE_PLAY_HERE_END_DP.dp,
                top = 8.dp,
                bottom = 8.dp,
            ),
    ) {
        Icon(Icons.Default.PlayArrow, contentDescription = null, tint = ink, modifier = Modifier.size(PlayHereIconSize))
        Spacer(Modifier.width(PlayerConstants.REMOTE_PLAY_HERE_ICON_GAP_DP.dp - PlayHereIconEndAir))
        Text(
            text = label,
            color = ink,
            fontWeight = FontWeight.SemiBold,
            autoSize = TextAutoSize.StepBased(
                minFontSize = PlayerConstants.REMOTE_PLAY_HERE_LABEL_MIN_SP.sp,
                maxFontSize = PlayerConstants.REMOTE_PLAY_HERE_LABEL_SP.sp,
                stepSize = 0.5.sp,
            ),
            maxLines = if (wraps) PlayerConstants.REMOTE_PLAY_HERE_MAX_LINES else 1,
            overflow = TextOverflow.Ellipsis,
            onTextLayout = { if (!wraps && it.hasVisualOverflow) wraps = true },
            modifier = Modifier.weight(1f, fill = false),
        )
    }
}

/** The skip's band across the artwork's width: one line, cut with an ellipsis past it. */
@Composable
private fun ArtworkBand(label: String, enabled: Boolean, icon: ImageVector, onClick: () -> Unit) {
    Row(
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = PlayerConstants.REMOTE_SKIP_BANNER_HEIGHT_DP.dp)
            // Before the band, so the band dims with its label.
            .inert(!enabled)
            .background(RemoteSkipBannerBackground)
            // TalkBack reaches the button through enabled, not through inert.
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 12.dp),
    ) {
        Text(
            text = label,
            color = Color.White,
            fontWeight = FontWeight.SemiBold,
            fontSize = 14.sp,
            textAlign = TextAlign.Center,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        Spacer(Modifier.width(6.dp))
        Icon(icon, contentDescription = null, tint = Color.White, modifier = Modifier.size(16.dp))
    }
}

// Smoked glass over the artwork: dark enough for white text on any image.
private val RemoteSkipBannerBackground = Color.Black.copy(alpha = 0.62f)

/**
 * A control the TV's state leaves inactive: dimmed, and deaf to taps and drags (taken in the Initial pass, before
 * the control sees them). The screen's drag down still sees them: it does not consume. TalkBack reads each button
 * and the bar as its own node, so each says it disabled itself (`enabled`): a disabled wrapper does not reach them.
 * [dimmed]: drawn so; the audio screen's bar is deaf from the start of a load, greyed only once it has lasted.
 */
internal fun Modifier.inert(inert: Boolean, dimmed: Boolean = inert): Modifier {
    val drawn = if (dimmed) alpha(PlayerConstants.REMOTE_INERT_ALPHA) else this
    if (!inert) return drawn
    return drawn.pointerInput(Unit) {
        awaitPointerEventScope {
            while (true) awaitPointerEvent(PointerEventPass.Initial).changes.forEach { it.consume() }
        }
    }
}

/**
 * Previous, back, play, forward, next, or the audio screen's own buttons: the chrome's transport at the remote sizes,
 * play a white disc.
 */
@Composable
internal fun RemoteTransportRow(
    viewModel: PlayerViewModel,
    screen: RemoteScreenState,
    layout: RemoteLayout,
    spinner: Boolean,
    enabled: Boolean,
    showsPreviousNext: Boolean,
    modifier: Modifier = Modifier,
    showsSeek: Boolean = true,
) {
    val t = RemoteTransport.of(layout)
    CenterControls(
        viewModel = viewModel,
        modifier = modifier,
        style = TransportStyle(side = t.sideDp.dp, seek = t.seekDp.dp, play = t.playDp.dp, gap = t.gapDp.dp, disc = true, fit = true),
        showsSpinner = spinner,
        enabled = enabled,
        showsPreviousNext = showsPreviousNext,
        showsSeek = showsSeek,
        audio = screen.audio?.transport,
        sendAudio = screen.sendAudio,
    )
}

/** The bottom row: the TV on the left, episodes, audio and subtitles on the right, or the audio screen's buttons. */
@Composable
internal fun RemoteBottomRow(
    viewModel: PlayerViewModel,
    screen: RemoteScreenState,
    targetName: String?,
    model: RemoteScreenModel,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        // Weighted without filling, the TV is measured after the track buttons: a long name ends in an ellipsis
        // instead of taking the row and leaving them no width. The buttons keep together in a row of their own.
        RemoteTargetButton(viewModel, targetName, screen.playsOnTarget, Modifier.weight(1f, fill = false))
        Row(verticalAlignment = Alignment.CenterVertically) { RemoteEndButtons(viewModel, screen, model) }
    }
}

/**
 * Couched and wide: the chevron on the left; the TV, the track buttons and "more" on the right, in one bar across the top.
 * The bar reaches past the side margins by the air its end buttons have, so their ink meets the margins.
 */
@Composable
internal fun RemoteTopBar(
    viewModel: PlayerViewModel,
    screen: RemoteScreenState,
    targetName: String?,
    model: RemoteScreenModel,
    modifier: Modifier = Modifier,
) {
    val showsMore = model.showsMoreMenu && moreButtonShows(viewModel, screen)
    val (start, end) = RemoteMetrics.topBarInkInsets(RemoteTopBarEnd.of(showsMore, screen.audio?.bottom?.size ?: trackButtons(viewModel, model).count))
    Row(
        modifier.fillMaxWidth().bleed(start.dp, end.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        RemoteChevron(viewModel)
        // Weighted without filling, as in the bottom row: a long TV name ends in an ellipsis, the buttons keep theirs.
        Row(Modifier.weight(1f, fill = false), verticalAlignment = Alignment.CenterVertically) {
            RemoteTargetButton(viewModel, targetName, screen.playsOnTarget, Modifier.weight(1f, fill = false))
            RemoteEndButtons(viewModel, screen, model)
            if (showsMore) RemoteMoreButton(viewModel, screen)
        }
    }
}

/**
 * Lays the content out wider than its place by [start] and [end], drawn past both edges by as much. Placed relative:
 * right to left, the start is the right edge, where the chevron stands.
 */
private fun Modifier.bleed(start: Dp, end: Dp): Modifier = layout { measurable, constraints ->
    val before = start.roundToPx()
    val wide = constraints.maxWidth + before + end.roundToPx()
    val placeable = measurable.measure(constraints.copy(minWidth = wide, maxWidth = wide))
    layout(constraints.maxWidth, placeable.height) { placeable.placeRelative(-before, 0) }
}

@Composable
private fun RemoteChevron(viewModel: PlayerViewModel) {
    IconButton(onClick = { viewModel.close() }, modifier = Modifier.size(RemoteButton)) {
        Icon(
            imageVector = Icons.Default.KeyboardArrowDown,
            contentDescription = viewModel.strings.get("close", "Close"),
            tint = Color.White,
            modifier = Modifier.size(32.dp),
        )
    }
}

private fun moreButtonShows(viewModel: PlayerViewModel, screen: RemoteScreenState) =
    RemoteMore.shows(viewModel.chapters.size, viewModel.qualityMenu.size, audio = screen.audio != null)

/**
 * Quality and chapters: what the remote capabilities leave of the local "more" menu; nothing when it has neither. On the
 * audio screen, JS's lines and the technical info.
 */
@Composable
private fun RemoteMoreButton(viewModel: PlayerViewModel, screen: RemoteScreenState) {
    if (!moreButtonShows(viewModel, screen)) return
    MoreMenu(viewModel, compact = false, audio = screen.audio?.more, onAudioLine = screen::pickMenuLine) { open ->
        IconButton(onClick = open, modifier = Modifier.size(RemoteButton)) {
            Icon(Icons.Default.MoreVert, contentDescription = viewModel.strings.get("more", "More"), tint = Color.White)
        }
    }
}

/**
 * The TV's name with the Cast icon; opens the Cast sheet, which points at it. In the active color while a TV plays
 * ([connected]), always the case of a TV's video; the audio session on this device has it white, with no dot.
 */
@Composable
private fun RemoteTargetButton(viewModel: PlayerViewModel, targetName: String?, connected: Boolean, modifier: Modifier = Modifier) {
    var anchor by remember { mutableStateOf<Rect?>(null) }
    Row(
        modifier = modifier
            // With no name, the icon alone is narrower than a target.
            .sizeIn(minWidth = RemoteButton, minHeight = RemoteButton)
            .clip(RoundedCornerShape(8.dp))
            .clickable { anchor?.let(viewModel::openOutputSheet) }
            .onGloballyPositioned { coordinates ->
                val b = coordinates.boundsInWindow()
                anchor = Rect(b.left.roundToInt(), b.top.roundToInt(), b.right.roundToInt(), b.bottom.roundToInt())
            }
            .padding(horizontal = 8.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        ActiveIcon(
            icon = if (viewModel.playOnTarget) Icons.Filled.Devices else Icons.Default.Cast,
            description = RemoteSpeech.targetButton(targetName, viewModel.castButtonLabel, viewModel.castButtonState),
            active = connected,
        )
        targetName?.let { name ->
            Spacer(Modifier.width(8.dp))
            // The icon's description already says the name; the text would say it twice.
            Text(
                text = name,
                color = activeColor(),
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.clearAndSetSemantics {},
            )
        }
    }
}

/**
 * Episodes, audio and subtitles, each when it has something to offer and the player is not reduced; subtitles light
 * up while on. Audio and subtitles rest while nothing is loaded on the TV: a track change would have nothing to act on.
 */
@Composable
private fun RemoteTrackButtons(viewModel: PlayerViewModel, screen: RemoteScreenState, model: RemoteScreenModel) {
    val tracksEnabled = model.trackMenusEnabled
    val shown = trackButtons(viewModel, model)
    if (shown.episodes) {
        ActiveIconButton(Icons.AutoMirrored.Filled.FormatListBulleted, viewModel.strings.get("episodes", "Episodes"), active = false) {
            viewModel.showEpisodeList = true
        }
    }
    if (shown.audio) {
        AudioMenu(viewModel, enabled = tracksEnabled) { open ->
            Box(Modifier.inert(!tracksEnabled)) {
                ActiveIconButton(Icons.Default.GraphicEq, viewModel.strings.get("audio", "Audio"), active = false, enabled = tracksEnabled, onClick = open)
            }
        }
    }
    if (shown.subtitles) {
        val on = RemoteActive.subtitlesOn(viewModel.subtitleMenu.firstOrNull { it.selected }?.jellyfinIndex)
        SubtitleMenu(viewModel, enabled = tracksEnabled) { open ->
            Box(Modifier.inert(!tracksEnabled)) {
                ActiveIconButton(Icons.Default.ClosedCaption, viewModel.strings.get("subtitles", "Subtitles"), active = on, enabled = tracksEnabled, onClick = open)
            }
        }
    }
    if (shown.controls) {
        val enabled = model.transportEnabled
        Box(Modifier.inert(!enabled)) {
            ActiveIconButton(Icons.Default.Gamepad, viewModel.strings.get("remotePad", "Navigate and type"), active = false, enabled = enabled) {
                screen.showsControls = true
            }
        }
    }
}

/** Which track buttons the screen shows: [RemoteTrackButtons] draws them, the top bar ends with the last. */
private data class TrackButtons(val episodes: Boolean, val audio: Boolean, val subtitles: Boolean, val controls: Boolean) {
    val count get() = listOf(episodes, audio, subtitles, controls).count { it }
}

private fun trackButtons(viewModel: PlayerViewModel, model: RemoteScreenModel) = TrackButtons(
    episodes = model.showsEpisodes && viewModel.episodeList.isNotEmpty() && !viewModel.syncPlayActive,
    audio = model.showsTrackMenus && model.showsAudio && viewModel.audioMenu.isNotEmpty(),
    subtitles = model.showsTrackMenus && model.showsSubtitles && viewModel.subtitleMenu.isNotEmpty(),
    controls = model.controls.any,
)

/** What ends the bottom row and the top bar: a video's track buttons, or the audio screen's. */
@Composable
private fun RemoteEndButtons(viewModel: PlayerViewModel, screen: RemoteScreenState, model: RemoteScreenModel) {
    val audio = screen.audio ?: return RemoteTrackButtons(viewModel, screen, model)
    audio.bottom.forEach { item ->
        when (item) {
            is AudioBottomItem.Speed -> AudioLinesMenu(audio.speed, onPick = screen::pickMenuLine) { open ->
                SpeedButton(item.label, "${viewModel.strings.get("speed", "Speed")}, ${item.label}", item.on, open)
            }
            is AudioBottomItem.SleepTimer -> Box(contentAlignment = Alignment.BottomCenter) {
                AudioLinesMenu(audio.sleepTimer, onPick = screen::pickMenuLine) { open ->
                    ActiveIconButton(
                        Icons.Default.Bedtime,
                        viewModel.strings.get("sleepTimer", "Sleep timer"),
                        active = item.on,
                        // Read in the semantics, not in composition: TalkBack says the time left, and nothing is drawn
                        // again. In minutes: it reads each new text out.
                        modifier = Modifier.semantics { screen.audioTimerSpoken?.let { stateDescription = it } },
                        showsDot = false,
                        onClick = open,
                    )
                }
                RemoteTimerLabel(screen)
            }
            AudioBottomItem.Queue ->
                ActiveIconButton(Icons.AutoMirrored.Filled.QueueMusic, viewModel.strings.get("queue", "Queue"), active = false) {
                    screen.sendAudio(mapOf("type" to "listOpen", "list" to "queue"))
                }
            AudioBottomItem.BookPanel -> ActiveIconButton(
                Icons.AutoMirrored.Filled.FormatListBulleted,
                viewModel.strings.get("bookPanel", "Chapters, bookmarks and up next"),
                active = false,
            ) { screen.sendAudio(mapOf("type" to "listOpen", "list" to "chapters")) }
        }
    }
}

/**
 * The speed a book plays at, on one line in an icon's place, with an icon's dot: it grows with the text size, and the
 * TV's name gives way.
 */
@Composable
private fun SpeedButton(label: String, description: String, on: Boolean, onClick: () -> Unit) {
    Box(
        Modifier
            .heightIn(min = RemoteButton)
            .widthIn(min = RemoteButton)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = description },
        contentAlignment = Alignment.Center,
    ) {
        ActiveColumn(on) {
            Text(
                text = label,
                color = if (on) activeColor() else Color.White,
                fontSize = PlayerConstants.AUDIO_SPEED_LABEL_SP.sp,
                fontWeight = FontWeight.SemiBold,
                lineHeight = 1.em,
                maxLines = 1,
                softWrap = false,
                modifier = Modifier.heightIn(min = 22.dp).wrapContentHeight().clearAndSetSemantics {},
            )
        }
    }
}

/** The time left under the moon, in the room of its dot: the only place that draws the timer, which ticks each second. */
@Composable
private fun RemoteTimerLabel(screen: RemoteScreenState) {
    val text = screen.audioTimerLabel ?: return
    val largest = PlayerConstants.AUDIO_TIMER_LABEL_SP
    Box(
        Modifier.width(RemoteButton).height(PlayerConstants.AUDIO_TIMER_LABEL_HEIGHT_DP.dp).clearAndSetSemantics {},
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = text,
            color = activeColor(),
            autoSize = TextAutoSize.StepBased(minFontSize = (largest / 2f).sp, maxFontSize = largest.sp, stepSize = 0.5.sp),
            fontWeight = FontWeight.SemiBold,
            lineHeight = 1.em,
            maxLines = 1,
        )
    }
}

@Composable
internal fun ActiveIconButton(
    icon: ImageVector,
    description: String,
    active: Boolean,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    showsDot: Boolean = true,
    onClick: () -> Unit,
) {
    IconButton(onClick = onClick, modifier = modifier.size(RemoteButton), enabled = enabled) {
        ActiveIcon(icon, description, active, showsDot)
    }
}

/** An icon in the active color with a dot under it while [active], white otherwise; the dot keeps its room. */
@Composable
private fun ActiveIcon(icon: ImageVector, description: String?, active: Boolean, showsDot: Boolean = true) {
    ActiveColumn(active && showsDot) {
        Icon(icon, contentDescription = description, tint = if (active) activeColor() else Color.White, modifier = Modifier.size(22.dp))
    }
}

/** [content] over the active color's dot, whose room is kept while [dot] is false. */
@Composable
private fun ActiveColumn(dot: Boolean, content: @Composable () -> Unit) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Spacer(Modifier.size(7.dp))
        content()
        Box(
            Modifier
                .padding(top = 3.dp)
                .size(4.dp)
                .clip(CircleShape)
                .background(if (dot) activeColor() else Color.Transparent),
        )
    }
}
