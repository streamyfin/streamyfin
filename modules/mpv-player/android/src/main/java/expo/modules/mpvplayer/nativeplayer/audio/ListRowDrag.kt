package expo.modules.mpvplayer.nativeplayer.audio

import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import kotlin.math.abs

/**
 * A row of the list panel held by its handle, as decisions the panel asks for. Pure. No iOS twin: `.onMove` scrolls the
 * list and places the row itself.
 */
object ListRowDrag {
    /**
     * How far a list [height] high scrolls in [seconds] while the held row's middle is at [middle]: up near its top,
     * down near its bottom, faster as the row nears the edge. No unit of its own: pixels in, pixels out.
     */
    fun scrollStep(middle: Float, height: Float, seconds: Float): Float {
        if (height <= 0f) return 0f
        val zone = height * PlayerConstants.LIST_DRAG_SCROLL_ZONE
        val into = when {
            middle < zone -> middle - zone
            middle > height - zone -> middle - (height - zone)
            else -> 0f
        }
        return (into / zone).coerceIn(-1f, 1f) * height * PlayerConstants.LIST_DRAG_SCROLL_SPEED * seconds
    }

    /**
     * Where a row let go at [middle] lands, as an index in the panel's rows: the nearest of the rows on screen that can
     * move, whose [middles] are by id. Null when none can.
     */
    fun landing(panel: PlayerListPanelModel, middle: Float, middles: Map<String, Float>): Int? =
        panel.rows.withIndex()
            .filter { (_, row) -> row.id in middles && panel.canMove(row) }
            .minByOrNull { (_, row) -> abs(middles.getValue(row.id) - middle) }
            ?.index

    /**
     * Whether the window JS would send around [visible], half of [count] each way, still has the row [held]: past that
     * the list stops at the window's edge until the row is let go.
     */
    fun keepsHeldRow(held: Int, visible: Int, count: Int): Boolean = abs(visible - held) < count / 2
}
