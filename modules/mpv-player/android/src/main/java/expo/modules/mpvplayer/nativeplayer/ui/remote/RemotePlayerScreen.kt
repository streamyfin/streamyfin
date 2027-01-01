package expo.modules.mpvplayer.nativeplayer.ui.remote

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Button
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.AbsoluteAlignment
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.input.pointer.util.addPointerInputChange
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import expo.modules.mpvplayer.cast.playback.PlayOnEngine
import expo.modules.mpvplayer.nativeplayer.NextEpisodeRecord
import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.remote.RemoteArrangement
import expo.modules.mpvplayer.nativeplayer.remote.RemoteBox
import expo.modules.mpvplayer.nativeplayer.remote.RemoteFailureLayout
import expo.modules.mpvplayer.nativeplayer.remote.RemoteGestures
import expo.modules.mpvplayer.nativeplayer.remote.RemoteLayout
import expo.modules.mpvplayer.nativeplayer.remote.RemoteMetrics
import expo.modules.mpvplayer.nativeplayer.remote.RemoteScreenModel
import expo.modules.mpvplayer.nativeplayer.remote.RemoteScreenState
import expo.modules.mpvplayer.nativeplayer.remote.RemoteSlot
import expo.modules.mpvplayer.nativeplayer.remote.TargetLabel
import expo.modules.mpvplayer.nativeplayer.remote.TechnicalInfoPlace
import expo.modules.mpvplayer.nativeplayer.ui.DoubleTapSeekPill
import expo.modules.mpvplayer.nativeplayer.ui.SegmentSkippedNotice
import expo.modules.mpvplayer.nativeplayer.ui.EpisodeListSheet
import expo.modules.mpvplayer.nativeplayer.ui.LocalPlayerActiveColor
import expo.modules.mpvplayer.nativeplayer.ui.RemoteImage
import expo.modules.mpvplayer.nativeplayer.ui.SubtitleSearchSheet
import expo.modules.mpvplayer.nativeplayer.ui.TechnicalInfoLayer
import expo.modules.mpvplayer.nativeplayer.ui.TechnicalInfoOverlay
import expo.modules.mpvplayer.nativeplayer.ui.remoteImageHeaders
import kotlin.math.floor

/**
 * The remote player's screen. Its layout follows the window's size class (RemoteLayout): upright, the six slots
 * stand top to bottom; couched, the menus share a bar across the top, and the image fills the left half with the
 * titles, the bar and the transport in the right one; wide, the same bar, and the three centered beside the artwork.
 * Where each slot goes is RemoteArrangement's; the artwork's size is RemoteMetrics', so it shrinks before anything is cut.
 */
@Composable
fun RemotePlayerScreen(viewModel: PlayerViewModel, screen: RemoteScreenState) {
    // What the TV does: read here, the screen follows each snapshot, the next episode and the engine's error.
    val model = screen.model
    val targetName = targetLabel(viewModel, model)
    // A new tint fades in; the gradient reaches its bottom color two thirds down and holds it to the edge.
    val fade = tween<Color>(PlayerConstants.REMOTE_TINT_FADE_MS)
    val top by animateColorAsState(Color(screen.colors.top), fade, label = "remoteTintTop")
    val bottom by animateColorAsState(Color(screen.colors.bottom), fade, label = "remoteTintBottom")
    val accent by animateColorAsState(Color(screen.colors.accent), fade, label = "remoteAccent")
    val columnScroll = rememberScrollState()
    val density = LocalDensity.current
    var topBarHeight by remember { mutableStateOf<Double?>(null) }
    // What the titles take past their first lines: an upright poster gives it up, so the column does not scroll.
    var titlesExtra by remember { mutableStateOf(0.0) }
    // The technical info panel is drawn in the artwork's slot, which a rotation remounts: asked for here, the lines
    // JS writes of what the TV plays survive it.
    val technicalInfoShown = viewModel.showTechnicalInfo && viewModel.capabilities.technicalInfo
    DisposableEffect(technicalInfoShown) {
        if (technicalInfoShown) viewModel.technicalInfoShown(true)
        onDispose { if (technicalInfoShown) viewModel.technicalInfoShown(false) }
    }
    CompositionLocalProvider(LocalPlayerActiveColor provides accent) {
        BoxWithConstraints(
            modifier = Modifier
                .fillMaxSize()
                .background(Brush.verticalGradient(0f to top, PlayerConstants.REMOTE_TINT_GRADIENT_END to bottom))
                .closeOnDragDown(viewModel, columnScroll)
                .windowInsetsPadding(WindowInsets.safeDrawing),
        ) {
            val width = maxWidth.value.toDouble()
            val height = maxHeight.value.toDouble()
            val layout = RemoteLayout.of(width, height)
            val fontScale = LocalDensity.current.fontScale.toDouble()
            val artwork = RemoteMetrics
                .artworkBox(layout, width, height, fontScale, viewModel.metadata?.artworkAspectRatio, topBarHeight, titlesExtra)
                .let { DpSize(it.widthDp.dp, it.heightDp.dp) }
            val arrangement = RemoteArrangement.of(layout)
            // A failure is said on the image, or on a panel of its own when the image is too small.
            val image = RemoteMetrics.imageSize(
                RemoteBox(artwork.width.value.toDouble(), artwork.height.value.toDouble()),
                viewModel.metadata?.artworkAspectRatio,
            )
            val failureLayout = model.failure?.let { RemoteFailureLayout.of(image.widthDp, image.heightDp) }
            // Couched, the card centers on the image within the whole half, wider than a poster.
            val infoRoom = if (layout == RemoteLayout.LANDSCAPE) {
                RemoteBox(
                    RemoteMetrics.besideWidth(layout, width) ?: 0.0,
                    height - (topBarHeight ?: PlayerConstants.REMOTE_BUTTON_SMALL_DP),
                )
            } else {
                RemoteBox(artwork.width.value.toDouble(), artwork.height.value.toDouble())
            }
            val infoPlace = TechnicalInfoPlace.of(technicalInfoShown, failureLayout, infoRoom, fontScale)
            val art = ArtworkSlot(artwork, DpSize(image.widthDp.dp, image.heightDp.dp), failureLayout, infoPlace)

            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = PlayerConstants.REMOTE_HORIZONTAL_PADDING_DP.dp),
            ) {
                // Measured: the image takes the height under it, and its target button grows with the font.
                if (arrangement.topBar.isNotEmpty()) {
                    val measured = Modifier.onSizeChanged { topBarHeight = with(density) { it.height.toDp().value.toDouble() } }
                    RemoteTopBar(viewModel, screen, targetName, model, measured)
                }

                Row(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    arrangement.beside?.let { slot ->
                        // A width, not a weight: weighed against the column's, the share would be of the row.
                        val besideWidth = RemoteMetrics.besideWidth(layout, width)?.let { Modifier.width(it.dp) } ?: Modifier
                        Box(besideWidth.fillMaxHeight(), contentAlignment = Alignment.Center) {
                            Slot(slot, viewModel, screen, model, layout, art)
                        }
                        if (layout == RemoteLayout.LANDSCAPE) Spacer(Modifier.width(RemoteMetrics.landscapeGutter(width).dp))
                    }
                    // The column fills the height it is given, so its free height lands where `spaces` says;
                    // taller than the screen, the weighted spacers get nothing, the fixed gaps give way, and only
                    // then does the column scroll. Couched, it is as tall as the image and centered on it: the
                    // titles level with its top, the transport with its bottom.
                    BoxWithConstraints(Modifier.weight(1f).fillMaxHeight()) {
                        val viewport = maxHeight
                        val slotsHeight = if (layout == RemoteLayout.LANDSCAPE) minOf(artwork.height, viewport) else viewport
                        // Measured: the slots' own heights, which the gaps give way to (RemoteArrangement.fittingGaps).
                        val slotHeights = remember(layout) { mutableStateMapOf<RemoteSlot, Int>() }
                        val slots = with(density) { arrangement.column.sumOf { slotHeights[it] ?: 0 }.toDp().value.toDouble() }
                        val gaps = with(density) {
                            // Floored to the pixel: rounded up, two gaps could leave the column a pixel to scroll.
                            arrangement.fittingGaps(viewport.value.toDouble(), slots).map { floor(it.dp.toPx()).toDp() }
                        }
                        // Couched, the title's capitals start level with the image's top, where there is room above them.
                        val liftRoom = RemoteMetrics.titlesLiftRoom(
                            viewportDp = viewport.value.toDouble(),
                            columnDp = slotsHeight.value.toDouble(),
                            slotsDp = slots,
                            gapsDp = gaps.sumOf { it.value.toDouble() },
                        ).dp
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .verticalScroll(columnScroll)
                                .heightIn(min = viewport),
                            verticalArrangement = Arrangement.Center,
                        ) {
                            Column(Modifier.fillMaxWidth().heightIn(min = slotsHeight)) {
                                arrangement.column.forEachIndexed { index, slot ->
                                    if (index > 0) Spacer(Modifier.height(gaps[index]))
                                    if (index in arrangement.spaces) Spacer(Modifier.weight(1f))
                                    val lifted = layout == RemoteLayout.LANDSCAPE && slot == RemoteSlot.TITLES
                                    val lift = if (lifted) Modifier.capsAtTop(liftRoom) else Modifier
                                    Box(lift.onSizeChanged { slotHeights[slot] = it.height }) {
                                        Slot(slot, viewModel, screen, model, layout, art) { titlesExtra = it }
                                    }
                                }
                                if (arrangement.column.size in arrangement.spaces) Spacer(Modifier.weight(1f))
                            }
                        }
                    }
                }

                arrangement.bottom.forEach { slot -> Slot(slot, viewModel, screen, model, layout, art) }
            }

            // In the middle of the screen, over the controls, when the artwork has no room for it.
            if (infoPlace == TechnicalInfoPlace.SCREEN) TechnicalInfoLayer(viewModel, compact = true, reportsShown = false)

            // Over the top bar, not in the column: showing it moves nothing.
            RemoteVolumeIndicator(screen.volumeIndicator, viewModel.playOnTarget, Modifier.align(Alignment.TopCenter))

            if (viewModel.showEpisodeList) {
                EpisodeListSheet(viewModel = viewModel, onDismiss = { viewModel.showEpisodeList = false })
            }

            // The subtitle menu's search, drawn as the local player draws it.
            if (viewModel.showSubtitleSearch) {
                SubtitleSearchSheet(viewModel = viewModel, onDismiss = { viewModel.showSubtitleSearch = false })
            }

            // A Play On device's pad and fields, while it has any.
            val playOn = viewModel.engine as? PlayOnEngine
            if (playOn != null && screen.showsControls && model.controls.any) {
                RemoteControlsPanel(
                    playOn,
                    model.controls,
                    enabled = model.transportEnabled,
                    text = { key, fallback -> viewModel.strings.get(key, fallback) },
                    onVolumeKey = screen.onVolumeKey,
                    onDismiss = { screen.showsControls = false },
                    onPress = viewModel::haptic,
                )
            }

            // The audio screen's list, up as long as JS publishes one.
            if (screen.audioList.isShown) PlayerListPanel(viewModel, screen)

            // What JS says of an add once its panel is closed: a toast would show under this screen.
            if (screen.audio != null) viewModel.skippedSegmentNotice?.let { notice ->
                Box(Modifier.align(Alignment.TopCenter).padding(top = 16.dp)) { SegmentSkippedNotice(notice) }
            }
        }
    }
}

/** The TV button's text: the TV's name, or that the session is coming back. */
@Composable
private fun targetLabel(viewModel: PlayerViewModel, model: RemoteScreenModel): String? =
    when (val label = model.targetLabel) {
        is TargetLabel.Name -> label.name
        TargetLabel.Reconnecting -> viewModel.strings.get("reconnecting", "Reconnecting")
    }

/**
 * Where the double tap's pill shows on the artwork: on the half that seeks that way. Absolute, as the halves are
 * (RemoteGestures.artworkTapSeek): right to left, the forward half is still the right one.
 */
internal fun seekPillAlignment(forward: Boolean): Alignment =
    if (forward) AbsoluteAlignment.CenterRight else AbsoluteAlignment.CenterLeft

/** What the artwork's slot draws: its box, the image within it, where a failure is said and where the technical info is. */
private data class ArtworkSlot(
    val box: DpSize,
    val image: DpSize,
    val failureLayout: RemoteFailureLayout?,
    val infoPlace: TechnicalInfoPlace?,
)

/** One slot, alone in its place: the column, the side or the bottom band. The top bar draws its own three. */
@Composable
private fun Slot(
    slot: RemoteSlot,
    viewModel: PlayerViewModel,
    screen: RemoteScreenState,
    model: RemoteScreenModel,
    layout: RemoteLayout,
    art: ArtworkSlot,
    onTitlesExtra: (Double) -> Unit = {},
) {
    val targetName = targetLabel(viewModel, model)
    val couched = layout == RemoteLayout.LANDSCAPE
    when (slot) {
        RemoteSlot.HEADER -> RemoteHeader(viewModel, screen, model)
        RemoteSlot.ARTWORK -> Box(
            contentAlignment = Alignment.Center,
            modifier = when (layout) {
                RemoteLayout.PORTRAIT, RemoteLayout.WIDE -> Modifier.fillMaxWidth()
                // The whole half: the panel centers on the image within it, wider than a poster.
                RemoteLayout.LANDSCAPE -> Modifier.fillMaxSize()
            },
        ) {
            // The bands lie on the image, not its square: a poster is narrower, a wide image shorter.
            val (artwork, image, failureLayout, infoPlace) = art
            // A failure is said here, whatever the TV does, with Play here when it offers it.
            val failure = model.failure
            val playHere = viewModel.strings.get("playHere", "Play on this device").takeIf { model.canPlayHere }
            val veiled = failureLayout == RemoteFailureLayout.VEIL
            val skipRoom = failureLayout?.takeIf { model.showsSkip && skipBannerShows(viewModel) }
                ?.skipBandRoom(artwork.height.value.toDouble(), image.height.value.toDouble()) ?: 0.0
            // A panel taller than the artwork's box grows the slot upwards while the skip band shows: around its middle, the
            // image and its band would come under the panel.
            val place = if (skipRoom > 0 && !couched) Alignment.BottomCenter else Alignment.Center
            // The artwork's double tap seeks like the bar, so it rests when the bar does. A book has none: it would stop at
            // the chapter's edge, where the buttons go past it.
            val taps = if (model.seekEnabled && screen.audio?.skipsByAction != true) Modifier.seekOnDoubleTap(viewModel) else Modifier
            RemoteArtwork(viewModel, artwork, image, veiled, screen.audio?.emptyArtwork, screen.imageHeaders, Modifier.align(place).then(taps))
            // Over the image and never over the titles or the controls; the skip band and the seek pill are drawn
            // over it. Touches on the card stay on it. It waits under a failure's veil.
            if (infoPlace == TechnicalInfoPlace.ARTWORK) {
                Box(
                    (if (couched) Modifier.matchParentSize() else Modifier.size(artwork))
                        .padding(PlayerConstants.REMOTE_TECHNICAL_INFO_INSET_DP.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    TechnicalInfoOverlay(
                        viewModel = viewModel,
                        onDismiss = { viewModel.showTechnicalInfo = false },
                        compact = true,
                        reportsShown = false,
                        modifier = Modifier.pointerInput(Unit) {},
                    )
                }
            }
            Box(Modifier.align(place).size(artwork), contentAlignment = Alignment.Center) {
                Box(Modifier.size(image).clip(RoundedCornerShape(8.dp))) {
                    if (failure != null && veiled) RemoteFailureVeil(failure, playHere, skipRoom, screen::playHere, Modifier.matchParentSize())
                    // The segment skip rests with the bar too, as it did above it, and waits while Play here is there.
                    RemoteSkipBanner(viewModel, enabled = model.seekEnabled, allowed = model.showsSkip, Modifier.align(Alignment.BottomCenter))
                    // The chrome's pill, on the half that was tapped.
                    viewModel.doubleTapSeekForward?.let { forward ->
                        Box(Modifier.matchParentSize(), contentAlignment = seekPillAlignment(forward)) {
                            DoubleTapSeekPill(
                                forward = forward,
                                seconds = if (forward) viewModel.uiOptions.seekForwardSec else viewModel.uiOptions.seekBackwardSec,
                            )
                        }
                    }
                }
            }
            if (failure != null && !veiled) {
                // At the bottom of the artwork's box, over the skip band when it shows; taller than the box, it grows
                // the slot rather than losing its button.
                Box(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = artwork.height)
                        // Wide, the box beside the column has no gutter: the panel keeps the artwork's margin.
                        .padding(horizontal = if (layout == RemoteLayout.WIDE) PlayerConstants.REMOTE_HORIZONTAL_PADDING_DP.dp else 0.dp)
                        .padding(bottom = skipRoom.dp),
                    contentAlignment = Alignment.BottomCenter,
                ) {
                    RemoteFailurePanel(failure, playHere, screen::playHere)
                }
            }
        }
        RemoteSlot.TITLES -> RemoteTitles(viewModel, screen, modifier = Modifier.fillMaxWidth(), onExtraHeight = onTitlesExtra)
        RemoteSlot.BAR -> Column(Modifier.fillMaxWidth()) {
            // The list the TV got is over and the phone knows what comes after it: offered, never counted down.
            viewModel.nextEpisode?.takeIf { model.nextUpVisible }?.let { next ->
                NextUpCard(viewModel, next, screen.imageHeaders, screen::continueNextUp)
            }
            // Couched, the track's ink runs from one edge of the column to the other.
            RemoteBar(
                viewModel,
                screen,
                enabled = model.seekEnabled,
                inkToEdges = couched,
                modifier = Modifier.inert(!model.seekEnabled, dimmed = model.barDimmed),
            )
        }
        RemoteSlot.TRANSPORT -> Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
            RemoteTransportRow(
                viewModel,
                screen,
                layout,
                spinner = model.playShowsSpinner,
                enabled = model.transportEnabled,
                showsPreviousNext = model.showsPreviousNext,
                showsSeek = model.showsSeek,
                modifier = Modifier.inert(!model.transportEnabled),
            )
        }
        RemoteSlot.BOTTOM_ROW -> RemoteBottomRow(viewModel, screen, targetName, model)
    }
}

/** A double tap on a half of the artwork seeks back or forward; the offset runs from the physical left edge. */
private fun Modifier.seekOnDoubleTap(viewModel: PlayerViewModel): Modifier =
    pointerInput(viewModel) {
        detectTapGestures(onDoubleTap = { offset ->
            viewModel.seekWithPill(forward = RemoteGestures.artworkTapSeek(offset.x.toDouble() / size.width) > 0)
        })
    }

/**
 * Watches each drag on the screen in the Initial pass without consuming it, so the bar, the buttons and the column's
 * scroll keep theirs, and closes the screen like the chevron when RemoteGestures accepts the drag down. A drag that
 * scrubbed the bar, began with the column scrolled, or never passed the touch slop (a tap) leaves it open.
 */
private fun Modifier.closeOnDragDown(viewModel: PlayerViewModel, columnScroll: ScrollState): Modifier =
    pointerInput(viewModel, columnScroll) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            val startedAtTop = columnScroll.value == 0
            // Each event's batched history goes in too: the latest position alone reads a flick slower than it is.
            val tracker = VelocityTracker().apply { addPointerInputChange(down) }
            var scrubbed = viewModel.isScrubbing
            var passedSlop = false
            var lastY = down.position.y
            while (true) {
                val change = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == down.id } ?: return@awaitEachGesture
                if (viewModel.isScrubbing) scrubbed = true
                tracker.addPointerInputChange(change)
                lastY = change.position.y
                if (lastY - down.position.y > viewConfiguration.touchSlop) passedSlop = true
                if (!change.pressed) break
            }
            if (scrubbed || !startedAtTop || !passedSlop) return@awaitEachGesture
            val close = RemoteGestures.shouldDismissOnDrag(
                distanceDp = ((lastY - down.position.y) / density).toDouble(),
                velocityDpPerSec = (tracker.calculateVelocity().y / density).toDouble(),
                heightDp = (size.height / density).toDouble(),
            )
            if (close) viewModel.close()
        }
    }

/**
 * The next episode, at the end of the list the TV got: its image (asked for with the user's proxy headers), the label,
 * its titles, and Continue, which sends it. No countdown: the TV waits as long as the phone does.
 */
@Composable
private fun NextUpCard(viewModel: PlayerViewModel, next: NextEpisodeRecord, imageHeaders: Map<String, String>?, onContinue: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp)) {
        RemoteImage(
            url = next.imageUrl,
            headers = remoteImageHeaders(null, imageHeaders),
            modifier = Modifier
                .width(PlayerConstants.REMOTE_NEXT_UP_IMAGE_WIDTH_DP.dp)
                .aspectRatio(16f / 9f)
                .clip(RoundedCornerShape(6.dp)),
        )
        Spacer(Modifier.width(12.dp))
        // Read as one by TalkBack: "Next Episode", then the episode.
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}) {
            Text(text = viewModel.strings.get("nextEpisode", "Next Episode"), color = Color.White.copy(alpha = 0.7f), fontSize = 12.sp)
            Text(
                text = next.title,
                color = Color.White,
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            next.subtitle?.let { subtitle ->
                Text(
                    text = subtitle,
                    color = Color.White.copy(alpha = 0.7f),
                    fontSize = 13.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
    PillButton(viewModel.strings.get("continueWatching", "Continue Watching"), onContinue)
}

/** A pill under a message: Continue under the next episode. */
@Composable
private fun PillButton(label: String, onClick: () -> Unit) {
    Button(
        onClick = onClick,
        colors = ButtonDefaults.buttonColors(
            containerColor = Color.White.copy(alpha = PlayerConstants.REMOTE_PLAY_HERE_FILL_ALPHA),
            contentColor = Color.White,
        ),
        shape = RoundedCornerShape(percent = 50),
        modifier = Modifier
            .padding(bottom = 8.dp)
            .heightIn(min = PlayerConstants.REMOTE_BUTTON_SMALL_DP.dp),
    ) {
        Text(text = label, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
    }
}
