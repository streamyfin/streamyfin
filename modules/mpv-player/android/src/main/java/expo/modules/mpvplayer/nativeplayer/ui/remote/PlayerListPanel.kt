package expo.modules.mpvplayer.nativeplayer.ui.remote

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitTouchSlopOrCancellation
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.BookmarkBorder
import androidx.compose.material.icons.filled.Cast
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.DeleteOutline
import androidx.compose.material.icons.filled.Devices
import androidx.compose.material.icons.filled.DragHandle
import androidx.compose.material.icons.filled.Equalizer
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.text
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.audio.ListRowDrag
import expo.modules.mpvplayer.nativeplayer.audio.PlayerList
import expo.modules.mpvplayer.nativeplayer.audio.PlayerListAction
import expo.modules.mpvplayer.nativeplayer.audio.PlayerListActionRow
import expo.modules.mpvplayer.nativeplayer.audio.PlayerListPanelModel
import expo.modules.mpvplayer.nativeplayer.audio.PlayerListPrompt
import expo.modules.mpvplayer.nativeplayer.audio.PlayerListRow
import expo.modules.mpvplayer.nativeplayer.audio.PlayerListTab
import expo.modules.mpvplayer.nativeplayer.remote.RemoteScreenState
import expo.modules.mpvplayer.nativeplayer.ui.DestructiveColor
import expo.modules.mpvplayer.nativeplayer.ui.LocalPlayerActiveColor
import expo.modules.mpvplayer.nativeplayer.ui.RemoteImage
import expo.modules.mpvplayer.nativeplayer.ui.cursorTag
import expo.modules.mpvplayer.nativeplayer.ui.formatTimeSec
import expo.modules.mpvplayer.nativeplayer.ui.rememberSpokenPosition
import kotlin.math.roundToInt
import kotlinx.coroutines.delay

private val Secondary = Color.White.copy(alpha = PlayerConstants.LIST_SECONDARY_ALPHA)
private val Fill = Color.White.copy(alpha = PlayerConstants.LIST_FILL_ALPHA)
private val SideMargin = PlayerConstants.LIST_SIDE_MARGIN_DP.dp
private val RowGap = PlayerConstants.LIST_ROW_GAP_DP.dp
private val RowHeight = PlayerConstants.LIST_ROW_HEIGHT_DP.dp
private val ImageShape = RoundedCornerShape(PlayerConstants.LIST_IMAGE_RADIUS_DP.dp)
private val FieldShape = RoundedCornerShape(PlayerConstants.LIST_FIELD_RADIUS_DP.dp)
private val GlyphSize = PlayerConstants.LIST_GLYPH_DP.dp
private val TextSize = PlayerConstants.LIST_TEXT_SP.sp
private val TitleSize = PlayerConstants.LIST_TITLE_SP.sp
private val BodySize = PlayerConstants.LIST_BODY_SP.sp
private val Target = PlayerConstants.REMOTE_BUTTON_SMALL_DP.dp
private const val POSITION_ROW = "player-list-position"

@Composable
private fun accent(): Color = LocalPlayerActiveColor.current ?: RemoteActiveColor

/**
 * The audio screen's list: the queue, a playlist to choose, a name to type in the rows' place, or a book's panes. A
 * sheet of the system's own. It decides nothing: what it shows and what each gesture asks come from
 * PlayerListPanelModel. Twin: PlayerListPanel.swift.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PlayerListPanel(viewModel: PlayerViewModel, screen: RemoteScreenState) {
    val panel = screen.audioList
    val list = panel.list ?: return
    ModalBottomSheet(
        onDismissRequest = { screen.askList { close() } },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = Color(PlayerConstants.LIST_SHEET_COLOR),
        contentColor = Color.White,
    ) {
        Said(panel.announcement)
        val prompt = panel.prompt
        if (prompt != null) {
            PromptForm(
                prompt = prompt,
                canSubmit = panel::canSubmit,
                onSubmit = { text -> screen.askList { this to submit(text) } },
                onLeave = { screen.askList { this to leavePrompt() } },
            )
        } else {
            // The large sheet, whatever the number of rows.
            Column(Modifier.fillMaxWidth().fillMaxHeight()) {
                Header(list, screen.audio?.outputName?.takeIf { panel.namesOutput }, viewModel.playOnTarget) { id -> screen.askList { this to selectTab(id) } }
                // Each pane opens on its own row: the scroll is not carried from one to the other.
                key(list.id) { Rows(viewModel, screen, panel, list) }
            }
        }
    }
}

/** Tells TalkBack [text] when it changes, once: the same one published again says nothing. */
@Composable
private fun Said(text: String?) {
    val view = LocalView.current
    @Suppress("DEPRECATION")
    LaunchedEffect(text) { text?.let(view::announceForAccessibility) }
}

@Composable
private fun Header(list: PlayerList, outputName: String?, playOn: Boolean, onTab: (String) -> Unit) {
    val inset = Modifier.padding(horizontal = SideMargin)
    Column(
        verticalArrangement = Arrangement.spacedBy(PlayerConstants.LIST_HEADER_GAP_DP.dp),
        modifier = Modifier.padding(bottom = PlayerConstants.LIST_HEADER_BOTTOM_DP.dp),
    ) {
        if (list.tabs.isEmpty()) Heading(list.title, inset) else Tabs(list.tabs, list.id, onTab)
        Row(
            horizontalArrangement = Arrangement.spacedBy(PlayerConstants.LIST_CAST_GAP_DP.dp),
            verticalAlignment = Alignment.CenterVertically,
            modifier = inset,
        ) {
            outputName?.let { tv ->
                Icon(if (playOn) Icons.Filled.Devices else Icons.Default.Cast, contentDescription = null, tint = accent(), modifier = Modifier.size(PlayerConstants.LIST_CAST_DP.dp))
                Text(
                    tv, color = accent(), fontSize = TextSize, fontWeight = FontWeight.SemiBold, maxLines = 1,
                    overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false),
                )
            }
            // The line keeps its height without a caption.
            Text(list.caption.orEmpty(), color = Secondary, fontSize = TextSize, maxLines = 1)
        }
        list.note?.let { Text(it, color = Secondary, fontSize = TextSize, modifier = inset) }
        list.error?.let { Text(it, color = DestructiveColor, fontSize = TextSize, modifier = inset) }
    }
}

/** On one line whatever the text size: past the sheet's width it scrolls sideways, to the pane [shown]. */
@Composable
private fun Tabs(tabs: List<PlayerListTab>, shown: String, onTab: (String) -> Unit) {
    val scroll = rememberScrollState()
    Row(
        horizontalArrangement = Arrangement.spacedBy(PlayerConstants.LIST_TAB_GAP_DP.dp),
        modifier = Modifier.fillMaxWidth().horizontalScroll(scroll).padding(horizontal = SideMargin).selectableGroup(),
    ) {
        tabs.forEach { tab ->
            val selected = tab.id == shown
            val place = remember { BringIntoViewRequester() }
            var size by remember { mutableStateOf(IntSize.Zero) }
            val room = scroll.viewportSize
            // Again at another width: a turned screen leaves the row where the first one put it.
            LaunchedEffect(selected, room) {
                // No width yet, it is not laid out: it has no place to scroll to.
                if (!selected || room == 0) return@LaunchedEffect
                // In the middle, so that what is left of its neighbours shows there are more: asked with the room on both sides.
                val beside = ((room - size.width) / 2f).coerceAtLeast(0f)
                place.bringIntoView(Rect(-beside, 0f, size.width + beside, size.height.toFloat()))
            }
            Text(
                tab.title, fontSize = PlayerConstants.LIST_HEADING_SP.sp, fontWeight = FontWeight.Bold, maxLines = 1,
                color = if (selected) Color.White else Color.White.copy(alpha = PlayerConstants.LIST_TAB_ALPHA),
                modifier = Modifier.onSizeChanged { size = it }.bringIntoViewRequester(place)
                    .selectable(selected, role = Role.Tab) { onTab(tab.id) },
            )
        }
    }
}

@Composable
private fun Heading(text: String, modifier: Modifier = Modifier) = Text(
    text, fontSize = PlayerConstants.LIST_HEADING_SP.sp, fontWeight = FontWeight.Bold, color = Color.White,
    modifier = modifier.semantics { heading() },
)

/** The row a finger holds by its handle. It is drawn over the list, which scrolls under it: its own place may leave the screen. */
private class RowDrag(private val scroll: LazyListState) {
    var id by mutableStateOf<String?>(null)
        private set
    var pointer = PointerId(0)
        private set
    var height = 0
        private set

    /** Its top from the list's, which only the finger moves. */
    private var top by mutableFloatStateOf(0f)

    /** Where it is drawn: over the rows, even when the finger is past them. */
    val shownTop: Float get() = top.coerceIn(0f, (scroll.layoutInfo.viewportSize.height - height).coerceAtLeast(0).toFloat())

    private val middle: Float get() = top + height / 2f

    fun hold(id: String, pointer: PointerId, by: Float) {
        val item = scroll.layoutInfo.visibleItemsInfo.firstOrNull { it.key == id } ?: return
        height = item.size
        top = item.offset + by
        this.pointer = pointer
        this.id = id
    }

    fun moveBy(distance: Float) {
        top += distance
    }

    /** Where the held row was and where it would land, by their indexes in the panel's rows; null when none is held. */
    fun place(panel: PlayerListPanelModel): Pair<Int, Int>? {
        val from = panel.rows.indexOfFirst { it.id == id && panel.canMove(it) }.takeIf { it >= 0 } ?: return null
        val middles = scroll.layoutInfo.visibleItemsInfo.associate { it.key.toString() to it.offset + it.size / 2f }
        return from to (ListRowDrag.landing(panel, middle, middles) ?: from)
    }

    fun letGo() {
        id = null
    }

    fun drop(screen: RemoteScreenState) {
        val place = place(screen.audioList)
        letGo()
        val (from, to) = place?.takeIf { (from, to) -> from != to } ?: return
        // The list follows the row at its top by its key: when that one is the row that moved, it would jump after it.
        scroll.requestScrollToItem(scroll.firstVisibleItemIndex, scroll.firstVisibleItemScrollOffset)
        screen.moveListRow(from, to)
    }

    /** Scrolls the list while the held row is near its top or bottom, until cancelled. */
    suspend fun scrollAtEdges() {
        var last = withFrameNanos { it }
        while (true) {
            val now = withFrameNanos { it }
            val step = ListRowDrag.scrollStep(middle, scroll.layoutInfo.viewportSize.height.toFloat(), (now - last) / 1e9f)
            if (step != 0f) scroll.scrollBy(step)
            last = now
        }
    }
}

/**
 * A new window leaves the row at the top of the screen where it is. The list finds it again by its key only some hundred
 * rows around where it was: past that it keeps the index, on other rows, near the edge again. [before]: the items above
 * the rows.
 */
private fun LazyListState.keepPlace(panel: PlayerListPanelModel, before: Int) {
    val places = panel.rows.withIndex().associate { (index, row) -> row.id to index }
    val top = layoutInfo.visibleItemsInfo.firstOrNull { it.key in places } ?: return
    val index = places.getValue(top.key.toString())
    val labels = panel.rows.take(index + 1).count { panel.labelAbove(it) != null }
    requestScrollToItem(before + index + labels, -top.offset)
}

/**
 * Asks for the rows past the window as the first or the last one on screen nears its edge. On screen, not composed: the
 * list composes the next ones ahead by their index, which is another row's once a new window comes. Again once the held
 * row is let go: what it kept from being asked for is.
 */
private suspend fun askAtEdges(screen: RemoteScreenState, scroll: LazyListState, drag: RowDrag) = snapshotFlow {
    val panel = screen.audioList
    val seen = scroll.layoutInfo.visibleItemsInfo.mapTo(HashSet()) { it.key }
    val from = panel.rows.indexOfFirst { it.id == drag.id }
    val ends = listOf(panel.rows.indexOfFirst { it.id in seen }, panel.rows.indexOfLast { it.id in seen })
    // The list with them: a new one may leave them at the same indexes.
    panel.list to ends.filter { it >= 0 && (from < 0 || ListRowDrag.keepsHeldRow(from, it, panel.rows.size)) }
}.collect { (_, ends) -> ends.forEach { index -> screen.askList { edge(visible = index) } } }

@Composable
private fun Rows(viewModel: PlayerViewModel, screen: RemoteScreenState, panel: PlayerListPanelModel, list: PlayerList) {
    val rows = panel.rows
    val before = if (list.action == null) 0 else 1
    // The first row is at the top already, with what stands above it.
    val opensOn = remember { rows.indexOfFirst { it.id == panel.scrollTarget() }.let { if (it > 0) before + it else 0 } }
    val scroll = rememberLazyListState(initialFirstVisibleItemIndex = opensOn)
    // Before the new window is measured.
    DisposableEffect(list.offset) {
        scroll.keepPlace(panel, before)
        onDispose {}
    }
    val drag = remember(scroll) { RowDrag(scroll) }

    LaunchedEffect(scroll, drag) { askAtEdges(screen, scroll, drag) }

    // A move nobody answers sends no list to put the row back.
    LaunchedEffect(screen.listMoves) {
        delay(PlayerConstants.LIST_MOVE_RESET_MS)
        screen.dropDraggedOrder()
    }

    val held = rows.firstOrNull { it.id == drag.id && panel.canMove(it) }
    LaunchedEffect(held?.id) {
        // Removed from the list, or playing by now: nothing is held any more.
        if (held == null) drag.letGo() else drag.scrollAtEdges()
    }

    Box(Modifier.drags(screen, drag)) {
        RowList(viewModel, screen, panel, list, scroll, drag)
        held?.let { row ->
            // TalkBack has the one in the list.
            val over = Modifier.graphicsLayer { translationY = drag.shownTop }.clearAndSetSemantics {}
            ListRow(viewModel, screen, panel, row, over, color = PlayerConstants.LIST_HELD_ROW_COLOR)
        }
    }
}

@Composable
private fun RowList(
    viewModel: PlayerViewModel,
    screen: RemoteScreenState,
    panel: PlayerListPanelModel,
    list: PlayerList,
    scroll: LazyListState,
    drag: RowDrag,
) {
    val rows = panel.rows
    // Derived: the rows are drawn again as the held one passes another, not at each pixel.
    val place by remember(panel) { derivedStateOf { drag.place(panel) } }
    LazyColumn(state = scroll, modifier = Modifier.fillMaxWidth()) {
        list.action?.let { action -> item(key = "action") { ActionRow(viewModel, action) { screen.askList { this to pressAction() } } } }
        if (rows.isEmpty()) item(key = "empty") { Empty(list) }
        rows.forEachIndexed { index, row ->
            panel.labelAbove(row)?.let { label -> item(key = "label:$label", contentType = "label") { RowLabel(label) } }
            item(key = row.id, contentType = "row") {
                // The rows between where the held one was and where it is make room for it.
                val shift = place?.let { (from, to) ->
                    when (index) {
                        from -> 0
                        in from..to -> -drag.height
                        in to..from -> drag.height
                        else -> 0
                    }
                } ?: 0
                // Once dropped, the list itself has the new order.
                val room by animateFloatAsState(shift.toFloat(), if (drag.id == null) snap() else spring(), label = "listShift")
                val inPlace = Modifier.graphicsLayer {
                    translationY = room
                    alpha = if (row.id == drag.id) 0f else 1f
                }
                ListRow(viewModel, screen, panel, row, inPlace, handle = Modifier.holds(row.id, drag))
            }
        }
    }
}

@Composable
private fun RowLabel(text: String) = Text(
    text, color = Secondary, fontSize = TextSize, fontWeight = FontWeight.SemiBold,
    modifier = Modifier
        .padding(horizontal = SideMargin)
        .padding(top = PlayerConstants.LIST_LABEL_TOP_DP.dp, bottom = PlayerConstants.LIST_LABEL_BOTTOM_DP.dp),
)

@Composable
private fun Empty(list: PlayerList) {
    val padding = PlayerConstants.LIST_EMPTY_PADDING_DP.dp
    val title = list.emptyTitle
    if (title == null) {
        Text(
            list.emptyText, color = Secondary, fontSize = TitleSize, textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth().padding(padding),
        )
        return
    }
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.fillMaxWidth().padding(horizontal = padding).padding(top = PlayerConstants.LIST_EMPTY_TOP_DP.dp),
    ) {
        Icon(
            Icons.Default.BookmarkBorder, contentDescription = null, tint = Secondary,
            modifier = Modifier.size(PlayerConstants.LIST_EMPTY_GLYPH_DP.dp),
        )
        Text(
            title, color = Color.White, fontSize = PlayerConstants.LIST_EMPTY_TITLE_SP.sp, fontWeight = FontWeight.SemiBold,
            textAlign = TextAlign.Center, modifier = Modifier.padding(top = PlayerConstants.LIST_EMPTY_TITLE_TOP_DP.dp),
        )
        Text(
            list.emptyText, color = Secondary, fontSize = BodySize, textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = PlayerConstants.LIST_EMPTY_TEXT_TOP_DP.dp),
        )
    }
}

@Composable
private fun ActionRow(viewModel: PlayerViewModel, action: PlayerListActionRow, onClick: () -> Unit) = Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(RowGap),
    modifier = Modifier
        .fillMaxWidth()
        .heightIn(min = RowHeight)
        .clickable(role = Role.Button, onClick = onClick)
        // The cursor stops on the row, the time is a part of what it says.
        .semantics { if (action.showsPosition) cursorTag(POSITION_ROW) }
        .padding(horizontal = SideMargin),
) {
    Boxed(Icons.Default.Add, accent())
    Text(
        action.title, color = accent(), fontSize = TitleSize, fontWeight = FontWeight.Medium, maxLines = 1,
        overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
    )
    if (action.showsPosition) Position(viewModel)
}

/** Where the bar is. It alone follows the clock, and is written once a second. */
@Composable
private fun Position(viewModel: PlayerViewModel) {
    val text by remember(viewModel) { derivedStateOf { formatTimeSec(viewModel.displayPosition) } }
    val said by rememberSpokenPosition(viewModel, POSITION_ROW)
    Text(
        text, color = Secondary, fontSize = TextSize, maxLines = 1,
        modifier = Modifier.clearAndSetSemantics { this.text = AnnotatedString(formatTimeSec(said)) },
    )
}

/** The bar again, under the current row's title. Only its drawing follows the clock. */
@Composable
private fun Progress(viewModel: PlayerViewModel) {
    val played = accent()
    Box(
        Modifier
            .padding(top = PlayerConstants.LIST_PROGRESS_TOP_DP.dp)
            .fillMaxWidth()
            .height(PlayerConstants.LIST_PROGRESS_HEIGHT_DP.dp)
            .clip(RoundedCornerShape(PlayerConstants.LIST_PROGRESS_RADIUS_DP.dp))
            .background(Color.White.copy(alpha = PlayerConstants.LIST_PROGRESS_ALPHA))
            .drawBehind {
                val duration = viewModel.duration
                val share = if (duration > 0) (viewModel.displayPosition / duration).coerceIn(0.0, 1.0) else 0.0
                drawRect(played, size = size.copy(width = size.width * share.toFloat()))
            },
    )
}

/** A drawing in the image's place. */
@Composable
private fun Boxed(icon: ImageVector, tint: Color) = Box(
    contentAlignment = Alignment.Center,
    modifier = Modifier.size(PlayerConstants.LIST_IMAGE_DP.dp).clip(ImageShape).background(Fill),
) { Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(GlyphSize)) }

@Composable
private fun Lead(row: PlayerListRow, current: Boolean, headers: Map<String, String>?) {
    val number = row.number
    when {
        number != null -> Text(
            number, color = if (current) accent() else Secondary, fontSize = BodySize, maxLines = 1,
            modifier = Modifier.widthIn(min = with(LocalDensity.current) { PlayerConstants.LIST_NUMBER_WIDTH_SP.sp.toDp() }),
        )
        row.icon == "bookmark" -> Boxed(Icons.Default.BookmarkBorder, Color.White)
        else -> RemoteImage(
            url = row.imageUrl,
            headers = headers,
            modifier = Modifier.size(PlayerConstants.LIST_IMAGE_DP.dp).clip(ImageShape),
        )
    }
}

@Composable
private fun ListRow(
    viewModel: PlayerViewModel,
    screen: RemoteScreenState,
    panel: PlayerListPanelModel,
    row: PlayerListRow,
    modifier: Modifier,
    handle: Modifier = Modifier,
    color: Long = PlayerConstants.LIST_SHEET_COLOR,
) {
    val listId = panel.list?.id.orEmpty()
    val current = row.id == panel.list?.currentId
    val removable = panel.canRemove(row)
    val movable = panel.canMove(row)
    val progress = panel.showsProgress(row)
    val playing = viewModel.strings.get("listPlaying", "Now playing")
    val hasTarget = (current && !progress) || row.mark != null || removable || movable
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = modifier
            .fillMaxWidth()
            .background(Color(color))
            .heightIn(min = RowHeight)
            .padding(start = SideMargin, end = if (hasTarget) PlayerConstants.LIST_TARGET_MARGIN_DP.dp else SideMargin),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .weight(1f)
                .heightIn(min = RowHeight)
                .clickable(role = Role.Button) { screen.askList { this to PlayerListAction.Play(listId, row.id) } }
                // Said by the glyph where there is one.
                .semantics { if (progress) stateDescription = playing },
        ) {
            Lead(row, current, screen.imageHeaders)
            Column(Modifier.weight(1f).padding(start = RowGap)) {
                Text(
                    row.title, color = if (current) accent() else Color.White, fontSize = TitleSize,
                    fontWeight = if (current) FontWeight.SemiBold else FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
                row.subtitle?.let { Text(it, color = Secondary, fontSize = TextSize, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                if (progress) Progress(viewModel)
            }
            row.trailing?.let {
                Text(it, color = Secondary, fontSize = TextSize, maxLines = 1, modifier = Modifier.padding(start = RowGap))
            }
            // In the row's own button: TalkBack says them after its texts.
            if (row.busy != null) {
                // In the check's place and room: what takes over from it moves nothing.
                Box(contentAlignment = Alignment.Center, modifier = Modifier.size(Target)) { Spinner(row.busy, accent()) }
            } else {
                row.check?.let { Glyph(Icons.Default.Check, it, accent()) }
            }
            if (current && !progress) Glyph(Icons.Default.Equalizer, playing, accent())
        }
        if (removable) {
            IconButton({ screen.askList { this to PlayerListAction.Remove(listId, row.id) } }, Modifier.size(Target)) {
                val glyph = if (panel.removesWithABin) Icons.Default.DeleteOutline else Icons.Default.Close
                Glyph(glyph, viewModel.strings.get("listRemove", "Remove"))
            }
        }
        if (movable) {
            Glyph(Icons.Default.DragHandle, viewModel.strings.get("listMove", "Reorder"), modifier = handle)
        }
    }
}

/** A glyph in the middle of a touch target's room, whether it is one or only lines up with them. */
@Composable
private fun Glyph(icon: ImageVector, description: String, tint: Color = Secondary, modifier: Modifier = Modifier) =
    Box(contentAlignment = Alignment.Center, modifier = modifier.size(Target)) {
        Icon(icon, contentDescription = description, tint = tint, modifier = Modifier.size(GlyphSize))
    }

/** Of a glyph's size. It says [description] alone, without the indicator's own "in progress". */
@Composable
private fun Spinner(description: String, color: Color) = CircularProgressIndicator(
    color = color, strokeWidth = 2.dp,
    modifier = Modifier.size(GlyphSize).clearAndSetSemantics { contentDescription = description },
)

/** The handle: its row is held once a finger drags it. */
private fun Modifier.holds(id: String, drag: RowDrag) = pointerInput(id, drag) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false)
        var past = 0f
        val moved = awaitTouchSlopOrCancellation(down.id) { change, over ->
            change.consume()
            past = over.y
        }
        if (moved != null) drag.hold(id, moved.id, by = past)
    }
}

/**
 * The held row's drag, which asks for the move once let go. On the whole list: the handle leaves the screen with its row,
 * and takes its gesture along. Before the rows and their scroll, which then see nothing of it.
 */
private fun Modifier.drags(screen: RemoteScreenState, drag: RowDrag) = pointerInput(screen, drag) {
    awaitEachGesture {
        do {
            val event = awaitPointerEvent(PointerEventPass.Initial)
            if (drag.id != null) {
                val finger = event.changes.firstOrNull { it.id == drag.pointer }
                when {
                    finger?.pressed == true -> drag.moveBy(finger.positionChange().y)
                    // Taken by the system, it comes up already consumed.
                    finger == null || finger.isConsumed -> drag.letGo()
                    else -> drag.drop(screen)
                }
                event.changes.forEach { it.consume() }
            }
        } while (event.changes.any { it.pressed })
    }
}

/**
 * The name field in the rows' place. The text typed lives here: a list published again (an error, a wait, a second of
 * the timer) leaves it alone.
 */
@Composable
private fun PromptForm(prompt: PlayerListPrompt, canSubmit: (String) -> Boolean, onSubmit: (String) -> Unit, onLeave: () -> Unit) {
    var field by rememberSaveable(stateSaver = TextFieldValue.Saver) {
        mutableStateOf(TextFieldValue(prompt.value, TextRange(0, prompt.value.length)))
    }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    val ready = canSubmit(field.text)
    // It scrolls: with the keyboard up on a short screen, a phone on its side, it does not all fit. The field shows, or
    // the failure's whole sentence with what fits of the field above it; the button is a scroll away.
    val scroll = rememberScrollState()
    var fieldTop by remember { mutableIntStateOf(0) }
    var sentence by remember { mutableStateOf(0..0) }
    val room = scroll.viewportSize
    val showsFrom = if (prompt.error == null) fieldTop else (sentence.last - room).coerceIn(fieldTop, maxOf(fieldTop, sentence.first))
    LaunchedEffect(showsFrom, room, scroll.maxValue) { scroll.scrollTo(showsFrom) }
    Column(
        verticalArrangement = Arrangement.spacedBy(RowGap),
        modifier = Modifier
            .fillMaxWidth()
            .fillMaxHeight()
            .imePadding()
            .verticalScroll(scroll)
            .padding(horizontal = SideMargin)
            .padding(bottom = PlayerConstants.LIST_HEADER_BOTTOM_DP.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Heading(prompt.title, Modifier.weight(1f))
            IconButton(onClick = onLeave, modifier = Modifier.size(Target)) {
                Icon(Icons.Default.Close, contentDescription = prompt.cancel, tint = Color.White)
            }
        }
        BasicTextField(
            value = field,
            onValueChange = { field = it },
            singleLine = true,
            textStyle = TextStyle(color = Color.White, fontSize = TitleSize),
            cursorBrush = SolidColor(accent()),
            // A name is sent as it was typed.
            keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { onSubmit(field.text) }),
            modifier = Modifier
                .fillMaxWidth()
                .onPlaced { fieldTop = it.positionInParent().y.roundToInt() }
                .focusRequester(focus)
                .semantics { contentDescription = prompt.placeholder },
        ) { inner ->
            Box(
                Modifier
                    .fillMaxWidth()
                    .clip(FieldShape)
                    .background(Color(PlayerConstants.LIST_FIELD_COLOR))
                    .padding(horizontal = PlayerConstants.LIST_FIELD_PADDING_X_DP.dp, vertical = PlayerConstants.LIST_FIELD_PADDING_Y_DP.dp),
            ) {
                if (field.text.isEmpty()) {
                    Text(prompt.placeholder, color = Color(PlayerConstants.LIST_PLACEHOLDER_COLOR), fontSize = TitleSize, maxLines = 1)
                }
                inner()
            }
        }
        Said(prompt.error)
        prompt.error?.let {
            Text(
                it, color = DestructiveColor, fontSize = TextSize,
                modifier = Modifier.onPlaced { place ->
                    val top = place.positionInParent().y.roundToInt()
                    sentence = top..top + place.size.height
                },
            )
        }
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = PlayerConstants.LIST_BUTTON_HEIGHT_DP.dp)
                .clip(FieldShape)
                .background(if (ready) accent() else Fill)
                .clickable(enabled = ready, role = Role.Button) { onSubmit(field.text) }
                .semantics { contentDescription = prompt.confirm },
        ) {
            if (prompt.busy != null) {
                // Said after the button's name, as a row's is after its texts.
                Spinner(prompt.busy, Color.White)
            } else {
                Text(
                    prompt.confirm, fontSize = TitleSize, fontWeight = FontWeight.SemiBold,
                    color = if (ready) Color.Black else Color.White.copy(alpha = PlayerConstants.LIST_DISABLED_ALPHA),
                )
            }
        }
    }
}
