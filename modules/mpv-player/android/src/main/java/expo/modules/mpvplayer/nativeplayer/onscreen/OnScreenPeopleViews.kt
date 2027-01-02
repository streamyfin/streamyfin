package expo.modules.mpvplayer.nativeplayer.onscreen

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import expo.modules.mpvplayer.nativeplayer.OnScreenPersonRecord
import expo.modules.mpvplayer.nativeplayer.ui.PlayerPillBackground
import expo.modules.mpvplayer.nativeplayer.ui.RemoteImage
import expo.modules.mpvplayer.nativeplayer.ui.tv.TvMetrics
import expo.modules.mpvplayer.nativeplayer.ui.tv.tvGlass
import kotlin.math.max
import kotlin.math.min

// The people on screen: portrait, name and character. To read, not to press: neither view takes touches or the
// focus. Both take a plain list, whoever made it. Twin: OnScreenPeopleViews.swift.

private const val FADE_MS = 250

/** Android TV: a list in the top corner, across from the title. */
@Composable
fun OnScreenPeoplePanel(people: List<OnScreenPersonRecord>, headers: Map<String, String>?, modifier: Modifier = Modifier) {
    // Empty, it draws nothing: the glass would stand there alone.
    if (people.isEmpty()) return
    Column(
        modifier = modifier
            .widthIn(max = 300.dp)
            .tvGlass(RoundedCornerShape(TvMetrics.RADIUS_PANEL), sheen = false)
            .padding(12.dp)
            .padding(end = 8.dp),
        verticalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        for (person in people) key(person.id) {
            Person(person, headers, portrait = 44.dp, nameSize = 16.sp, roleSize = 14.sp, modifier = Modifier.fadesIn())
        }
    }
}

/**
 * Phones and tablets: cards side by side under the title, where they cover the fewest faces. [keepsFree] is the
 * height at the bottom of the screen that is not theirs: a row that reaches into it is left out.
 */
@Composable
fun OnScreenPeopleStrip(
    people: List<OnScreenPersonRecord>,
    headers: Map<String, String>?,
    keepsFree: Dp,
    modifier: Modifier = Modifier,
) {
    Layout(
        modifier = modifier,
        content = {
            for (person in people) key(person.id) {
                Person(
                    person, headers, portrait = CARD_PORTRAIT, nameSize = 13.sp, roleSize = 11.sp,
                    modifier = Modifier
                        .fadesIn()
                        .background(PlayerPillBackground, CircleShape)
                        .padding(CARD_PADDING)
                        .padding(end = CARD_END),
                )
            }
        },
    ) { cards, constraints ->
        val gap = CARD_GAP.roundToPx()
        val widths = cards.map { it.maxIntrinsicWidth(Constraints.Infinity) }
        val chrome = (CARD_PORTRAIT * 1.25f + CARD_PADDING * 2 + CARD_END).roundToPx()
        // Narrow, two go side by side on a phone 360 dp wide.
        val arrangement = CardArrangement.of(
            widths, constraints.maxWidth, gap, wide = chrome + 140.dp.roundToPx(), narrow = chrome + 95.dp.roundToPx(),
        )
        val placed = cards.mapIndexed { index, card ->
            card.measure(Constraints(maxWidth = min(widths[index], arrangement.maxCard)))
        }
        val (rowCount, rowGap, lift) = CardArrangement.rowsIn(
            constraints.maxHeight - keepsFree.roundToPx(), placed.chunked(arrangement.inRow).size,
            height = placed.maxOfOrNull { it.height } ?: 0, gap, spare = CARD_LIFT.roundToPx(),
        )
        val rows = placed.chunked(arrangement.inRow).take(rowCount)
        val height = rows.sumOf { row -> row.maxOf { it.height } } + rowGap * max(0, rows.size - 1)
        layout(constraints.maxWidth, height) {
            var y = -lift
            for (row in rows) {
                var x = 0
                for (card in row) {
                    card.placeRelative(x, y)
                    x += card.width + gap
                }
                y += row.maxOf { it.height } + rowGap
            }
        }
    }
}

private val CARD_PORTRAIT = 34.dp
private val CARD_PADDING = 4.dp
private val CARD_END = 10.dp
private val CARD_GAP = 8.dp
/** The title bar's own padding, free under it. */
private val CARD_LIFT = 8.dp

/**
 * As few rows as fit, since they reach for the controls in the middle: long names are cut before a row more is
 * taken. In pixels.
 */
internal data class CardArrangement(val inRow: Int, val maxCard: Int) {
    companion object {
        fun of(widths: List<Int>, available: Int, gap: Int, wide: Int, narrow: Int): CardArrangement {
            val choices = listOf(
                CardArrangement(OnScreenConstants.MAX_SHOWN, wide), CardArrangement(3, wide), CardArrangement(2, wide),
                CardArrangement(2, narrow),
            )
            return choices.firstOrNull { choice ->
                widths.chunked(choice.inRow).all { row ->
                    row.sumOf { min(it, choice.maxCard) } + gap * (row.size - 1) <= available
                }
                // The narrowest window of a split screen.
            } ?: CardArrangement(1, min(wide, available))
        }

        /** The rows that go in [room]: they move closer, and up into the [spare] height above, before one is left out. */
        fun rowsIn(room: Int, rows: Int, height: Int, gap: Int, spare: Int): CardRows {
            if (rows * height + (rows - 1) * gap <= room) return CardRows(rows, gap, lift = 0)
            val tight = gap / 2
            return CardRows(((room + spare + tight) / (height + tight)).coerceIn(0, rows), tight, spare)
        }
    }
}

internal data class CardRows(val count: Int, val gap: Int, val lift: Int)

@Composable
private fun Person(
    person: OnScreenPersonRecord,
    headers: Map<String, String>?,
    portrait: Dp,
    nameSize: TextUnit,
    roleSize: TextUnit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier.semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(portrait / 4),
    ) {
        RemoteImage(
            url = person.imageUrl,
            headers = headers,
            // Portraits are tall, the face in their upper half.
            alignment = Alignment.TopCenter,
            modifier = Modifier.size(portrait).clip(CircleShape),
        )
        Column {
            Line(person.name, Color.White, nameSize, FontWeight.SemiBold)
            person.role?.takeIf { it.isNotBlank() }?.let { Line(it, Color.White.copy(alpha = 0.7f), roleSize, FontWeight.Normal) }
        }
    }
}

@Composable
private fun Line(text: String, color: Color, size: TextUnit, weight: FontWeight) = Text(
    text = text,
    color = color,
    fontSize = size,
    // The theme's is the same for every size, and pushes the two lines apart.
    lineHeight = size * 1.25f,
    fontWeight = weight,
    maxLines = 1,
    overflow = TextOverflow.Ellipsis,
)

@Composable
private fun Modifier.fadesIn(): Modifier {
    val alpha = remember { Animatable(0f) }
    LaunchedEffect(Unit) { alpha.animateTo(1f, tween(FADE_MS)) }
    return graphicsLayer { this.alpha = alpha.value }
}
