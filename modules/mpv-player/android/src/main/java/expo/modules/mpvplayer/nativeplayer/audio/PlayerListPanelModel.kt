package expo.modules.mpvplayer.nativeplayer.audio

import expo.modules.mpvplayer.nativeplayer.PlayerConstants

/** A pane of the panel (JS: AudioPlayerListTab). */
data class PlayerListTab(val id: String, val title: String)

/** One row of the list panel (JS: AudioPlayerListRow). */
data class PlayerListRow(
    val id: String,
    val title: String,
    val subtitle: String? = null,
    val imageUrl: String? = null,
    /** In the image's place, as [icon] is. */
    val number: String? = null,
    val icon: String? = null,
    val trailing: String? = null,
    /** Being worked on: a spinner on its right; the sentence is what TalkBack says of it. */
    val busy: String? = null,
    /** A check on its right, in the spinner's place; the sentence is what TalkBack says of it. */
    val check: String? = null,
) {
    /** What the mark on its right says. */
    val mark: String? get() = busy ?: check
}

/** A first row that acts, above the rows (JS: AudioPlayerListAction). */
data class PlayerListActionRow(
    val id: String,
    val title: String,
    /** Where the bar is, on its right. */
    val showsPosition: Boolean = false,
)

/** A name field in the rows' place (JS: AudioPlayerListPrompt). */
data class PlayerListPrompt(
    val title: String,
    val value: String,
    val placeholder: String,
    val confirm: String,
    val cancel: String,
    val error: String?,
    /** The request is on its way: the button waits; the sentence is what TalkBack says of it. */
    val busy: String?,
)

/** A window of a list, as JS published it (AudioPlayerList). */
data class PlayerList(
    val id: String,
    val title: String,
    /** The panes this list is one of, in the title's place. */
    val tabs: List<PlayerListTab> = emptyList(),
    val caption: String?,
    val note: String?,
    val emptyTitle: String? = null,
    val emptyText: String,
    val editable: Boolean,
    /** False: what is editable is removed, not moved. */
    val reorder: Boolean = true,
    /** The current row draws where the bar is. */
    val showsProgress: Boolean = false,
    val currentId: String?,
    val currentLabel: String?,
    val nextLabel: String?,
    /** The first row's index in the whole list. */
    val offset: Int,
    val total: Int,
    /** The first index the panel may show. */
    val first: Int,
    val rows: List<PlayerListRow>,
    val action: PlayerListActionRow? = null,
    val prompt: PlayerListPrompt? = null,
    val error: String? = null,
)

/** What a gesture in the panel asks of JS. */
sealed interface PlayerListAction {
    data class Open(val list: String, val around: Int?) : PlayerListAction
    data class Close(val list: String) : PlayerListAction
    data class Play(val list: String, val id: String) : PlayerListAction

    /** Indexes in the whole list. */
    data class Move(val list: String, val from: Int, val to: Int) : PlayerListAction
    data class Remove(val list: String, val id: String) : PlayerListAction
    data class Submit(val list: String, val text: String) : PlayerListAction

    /** JS's AudioPlayerAction. */
    fun body(): Map<String, Any> = when (this) {
        is Open -> buildMap {
            put("type", "listOpen")
            put("list", list)
            around?.let { put("around", it) }
        }
        is Close -> mapOf("type" to "listClose", "list" to list)
        is Play -> mapOf("type" to "listPlay", "list" to list, "id" to id)
        is Move -> mapOf("type" to "listMove", "list" to list, "from" to from, "to" to to)
        is Remove -> mapOf("type" to "listRemove", "list" to list, "id" to id)
        is Submit -> mapOf("type" to "listSubmit", "list" to list, "text" to text)
    }
}

/**
 * What the list panel shows and what each gesture asks. JS owns the list: a gesture is a request, shown at once and
 * replaced by the list JS answers with. A gesture that changes the panel gives it back with what it asks. Pure. Twin:
 * PlayerListPanelModel.swift.
 */
data class PlayerListPanelModel(
    val list: PlayerList? = null,
    /** In the order a drag left on screen, until the answer replaces it. */
    val rows: List<PlayerListRow> = emptyList(),
    /** Closed by hand: the list stays hidden until JS takes it away. */
    private val closed: Boolean = false,
    /** The rows past an edge are asked for: once a window. */
    private val asked: Boolean = false,
) {
    /** A list is published and the user has not closed it. */
    val isShown: Boolean get() = list != null && !closed

    /** The name field to draw in the rows' place. */
    val prompt: PlayerListPrompt? get() = list?.prompt

    /** What TalkBack is told when it changes: the failure, else the wait for a new playlist or the first row's mark. */
    val announcement: String? get() = list?.error ?: prompt?.busy ?: list?.rows?.firstNotNullOfOrNull { it.mark }

    fun labelAbove(row: PlayerListRow): String? {
        val list = list ?: return null
        val current = rows.indexOfFirst { it.id == list.currentId }
        return when {
            current < 0 -> null
            row.id == list.currentId -> list.currentLabel
            rows.getOrNull(current + 1)?.id == row.id -> list.nextLabel
            else -> null
        }
    }

    /** The current row stays where it is. */
    fun canMove(row: PlayerListRow): Boolean = list?.reorder == true && canRemove(row)

    fun canRemove(row: PlayerListRow): Boolean = list?.editable == true && row.id != list.currentId

    /** Next to a handle, a cross takes the row out; alone, a bin deletes it. */
    val removesWithABin: Boolean get() = list?.editable == true && !list.reorder

    /** The TV's name says why its queue cannot be edited; a book's panes never could. */
    val namesOutput: Boolean get() = list?.editable == false && list.tabs.isEmpty()

    fun showsProgress(row: PlayerListRow): Boolean = list?.showsProgress == true && row.id == list.currentId

    /** The row the panel opens on, two before the current one; null when that one is not in the window. */
    fun scrollTarget(): String? =
        rows.indexOfFirst { it.id == list?.currentId }.takeIf { it >= 0 }?.let { rows[maxOf(it - 2, 0)].id }

    /** What JS published, null once it has no list to show. */
    fun apply(list: PlayerList?) = PlayerListPanelModel(list, list?.rows.orEmpty(), closed = closed && list != null)

    fun close(): Pair<PlayerListPanelModel, PlayerListAction?> =
        if (list == null || closed) this to null else copy(closed = true) to PlayerListAction.Close(list.id)

    /** [from] and [to] are indexes in [rows], [to] the one the row ends at. */
    fun move(from: Int, to: Int): Pair<PlayerListPanelModel, PlayerListAction?> {
        if (list == null || from == to || from !in rows.indices || to !in rows.indices || !canMove(rows[from])) {
            return this to null
        }
        // A list that starts on the current row has nothing above it.
        if (to == 0 && rows[0].id == list.currentId) return this to null
        val moved = rows.toMutableList().apply { add(to, removeAt(from)) }
        return copy(rows = moved) to PlayerListAction.Move(list.id, placeOf(from, list), placeOf(to, list))
    }

    /** Nobody answered a move: the row goes back. */
    fun dropDraggedOrder() = copy(rows = list?.rows.orEmpty())

    /** The row at [visible] came on screen: near an edge of the window, the rows past it are asked for, around that row. */
    fun edge(visible: Int): Pair<PlayerListPanelModel, PlayerListAction?> {
        if (list == null || asked) return this to null
        val above = visible < PlayerConstants.LIST_EDGE_THRESHOLD && list.offset > list.first
        val below = visible >= rows.size - PlayerConstants.LIST_EDGE_THRESHOLD && list.offset + rows.size < list.total
        if (!above && !below) return this to null
        return copy(asked = true) to PlayerListAction.Open(list.id, placeOf(visible, list))
    }

    /** The rows stay until JS publishes the pane's own. */
    fun selectTab(id: String): PlayerListAction? =
        if (list == null || id == list.id) null else PlayerListAction.Open(id, around = null)

    fun pressAction(): PlayerListAction? = list?.action?.let { PlayerListAction.Play(list.id, it.id) }

    fun canSubmit(text: String): Boolean = prompt.let { it != null && it.busy == null } && text.isNotBlank()

    fun submit(text: String): PlayerListAction? =
        if (list != null && canSubmit(text)) PlayerListAction.Submit(list.id, text.trim()) else null

    /** Back from the name field to the rows, which JS publishes again. */
    fun leavePrompt(): PlayerListAction? = list?.prompt?.let { PlayerListAction.Open(list.id, around = null) }

    /** A row's index in the whole list, the one place that knows how a window stands in it. */
    private fun placeOf(index: Int, list: PlayerList): Int = list.offset + index
}
