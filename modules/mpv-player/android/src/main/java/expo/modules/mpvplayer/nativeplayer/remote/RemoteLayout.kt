package expo.modules.mpvplayer.nativeplayer.remote

import expo.modules.mpvplayer.nativeplayer.PlayerConstants

/**
 * The remote screen's three layouts (design §3.1, §3.2), chosen from the window's size class, never from the
 * device model: a short window is couched when wide enough, a wide one that is wider than tall puts the artwork
 * beside the controls, the rest stands upright, a tablet held upright as a phone does. iOS points and Android dp
 * are worth the same here. Twin: RemoteLayout.swift.
 */
enum class RemoteLayout {
    PORTRAIT,
    LANDSCAPE,
    WIDE;

    companion object {
        fun of(widthDp: Double, heightDp: Double): RemoteLayout = when {
            // Short, the window is couched only when the controls still fit beside the artwork.
            heightDp < PlayerConstants.REMOTE_COMPACT_HEIGHT_DP &&
                widthDp >= PlayerConstants.REMOTE_COUCHED_MIN_WIDTH_DP -> LANDSCAPE
            widthDp >= PlayerConstants.REMOTE_WIDE_MIN_WIDTH_DP && widthDp > heightDp -> WIDE
            else -> PORTRAIT
        }
    }
}

/** A box's size, in dp. Twin: RemoteBox in RemoteLayout.swift. */
data class RemoteBox(val widthDp: Double, val heightDp: Double)

/**
 * What ends the top bar on the right: "more" when it has a menu, else the last track button, else the TV.
 * Its ink, not its box, meets the margin (RemoteMetrics.topBarInkInsets). Twin: RemoteTopBarEnd in RemoteLayout.swift.
 */
enum class RemoteTopBarEnd {
    MORE, TRACK_BUTTON, TARGET;

    companion object {
        fun of(showsMore: Boolean, trackButtons: Int): RemoteTopBarEnd = when {
            showsMore -> MORE
            trackButtons > 0 -> TRACK_BUTTON
            else -> TARGET
        }
    }
}

/**
 * How big the artwork is. Upright and wide, a square: what the rest of the screen leaves once its text is counted
 * at the font scale asked for, between REMOTE_ARTWORK_MIN_DP and REMOTE_ARTWORK_MAX_DP (upright, at least
 * REMOTE_PORTRAIT_ARTWORK_MAX_SHARE of the width); the artwork gives up its height first, and when nothing fits even
 * at its minimum, the column scrolls. Couched, the image in its own shape,
 * as large as the left half and the band under the top bar leave it: the text stands beside it, and scrolls there.
 */
object RemoteMetrics {
    /**
     * The height the rest of the screen takes above and below the artwork. Couched and wide, [topBarDp] is the top
     * bar as measured: its target button grows with the font; before the first measure, the height of its buttons.
     */
    fun chromeHeight(layout: RemoteLayout, fontScale: Double, topBarDp: Double? = null): Double = when (layout) {
        RemoteLayout.PORTRAIT ->
            PlayerConstants.REMOTE_PORTRAIT_FIXED_DP + PlayerConstants.REMOTE_PORTRAIT_TEXT_DP * fontScale
        // The top bar, and the image's inset above and below in the band under it.
        RemoteLayout.LANDSCAPE ->
            (topBarDp ?: PlayerConstants.REMOTE_BUTTON_SMALL_DP) + 2 * PlayerConstants.REMOTE_LANDSCAPE_ARTWORK_INSET_DP
        // The top bar, and the side margin above and below the artwork under it.
        RemoteLayout.WIDE ->
            (topBarDp ?: PlayerConstants.REMOTE_BUTTON_SMALL_DP) + 2 * PlayerConstants.REMOTE_HORIZONTAL_PADDING_DP
    }

    /**
     * The width of the box beside the column. Wide, the artwork's share of the whole width, the one its size is
     * reckoned against; couched, one of the two equal halves the side margins and the gutter leave; upright
     * nothing stands beside the column: null.
     */
    fun besideWidth(layout: RemoteLayout, widthDp: Double): Double? = when (layout) {
        RemoteLayout.WIDE -> widthDp * PlayerConstants.REMOTE_WIDE_ARTWORK_FRACTION
        RemoteLayout.LANDSCAPE ->
            ((widthDp - 2 * PlayerConstants.REMOTE_HORIZONTAL_PADDING_DP - landscapeGutter(widthDp)) / 2)
                .coerceAtLeast(0.0)
        RemoteLayout.PORTRAIT -> null
    }

    /**
     * The space between the couched image and the column: REMOTE_LANDSCAPE_GUTTER_DP, less in a window too narrow for
     * it, down to REMOTE_LANDSCAPE_GUTTER_MIN_DP, so each half still holds the five transport buttons.
     */
    fun landscapeGutter(widthDp: Double): Double {
        val t = RemoteTransport.of(RemoteLayout.LANDSCAPE)
        val halves = 2 * (2 * t.sideDp + 2 * t.seekDp + t.playDp)
        return (widthDp - 2 * PlayerConstants.REMOTE_HORIZONTAL_PADDING_DP - halves)
            .coerceIn(PlayerConstants.REMOTE_LANDSCAPE_GUTTER_MIN_DP, PlayerConstants.REMOTE_LANDSCAPE_GUTTER_DP)
    }

    /**
     * The artwork's box. [aspectRatio] is the image's width over its height, as JS sends it (artworkAspectRatio);
     * couched, an unknown or impossible one gives the square the artwork had before the screen knew shapes, and
     * [topBarDp] is the measured top bar (see [chromeHeight]). Upright, [titlesExtraDp] is what the titles take past
     * their first lines, which [chromeHeight] does not count.
     */
    fun artworkBox(
        layout: RemoteLayout,
        widthDp: Double,
        heightDp: Double,
        fontScale: Double,
        aspectRatio: Double?,
        topBarDp: Double? = null,
        titlesExtraDp: Double = 0.0,
    ): RemoteBox {
        val shape = aspectRatio?.takeIf { it.isFinite() && it > 0 }
        if (layout == RemoteLayout.PORTRAIT) {
            val side = artworkHeight(layout, widthDp, heightDp, fontScale)
            // A poster stood in its square, narrower than the column: it grows taller instead, into the height the
            // rest of the screen and the titles' extra lines leave, never narrower than the square.
            val room = heightDp - chromeHeight(layout, fontScale) - titlesExtraDp
            // The square already as tall as that height (a short phone), the extra lines come out of it, whatever the
            // image's shape, down to the artwork's minimum: kept whole, they pushed the bottom row off the screen.
            val floor = minOf(side, room).coerceAtLeast(PlayerConstants.REMOTE_ARTWORK_MIN_DP)
            val tall = shape?.let { minOf(room, side / it) } ?: floor
            return RemoteBox(side, maxOf(floor, tall))
        }
        if (layout != RemoteLayout.LANDSCAPE) return artworkHeight(layout, widthDp, heightDp, fontScale, topBarDp).let { RemoteBox(it, it) }
        val ratio = shape ?: 1.0
        val maxWidth = besideWidth(layout, widthDp) ?: 0.0
        val maxHeight = (heightDp - chromeHeight(layout, fontScale, topBarDp)).coerceAtLeast(0.0)
        // Wider than the room's shape, the width binds; otherwise the height does.
        return if (maxHeight * ratio > maxWidth) RemoteBox(maxWidth, maxWidth / ratio) else RemoteBox(maxHeight * ratio, maxHeight)
    }

    /**
     * The image itself in [box], scaled to fit: the failure's veil and the skip band lie on it, never past it. An
     * unknown or impossible [aspectRatio] fills the box; couched, the box has the image's shape already.
     */
    fun imageSize(box: RemoteBox, aspectRatio: Double?): RemoteBox {
        val ratio = aspectRatio?.takeIf { it.isFinite() && it > 0 } ?: return box
        // Narrower than the box's shape, the height binds; otherwise the width does.
        return if (box.widthDp > box.heightDp * ratio) RemoteBox(box.heightDp * ratio, box.heightDp) else RemoteBox(box.widthDp, box.widthDp / ratio)
    }

    /**
     * The square artwork's side, upright and wide; couched, the height of the box [artworkBox] gives a square.
     * [topBarDp] is the measured top bar (see [chromeHeight]).
     */
    fun artworkHeight(layout: RemoteLayout, widthDp: Double, heightDp: Double, fontScale: Double, topBarDp: Double? = null): Double {
        val byWidth = when (layout) {
            RemoteLayout.PORTRAIT -> widthDp - 2 * PlayerConstants.REMOTE_HORIZONTAL_PADDING_DP
            RemoteLayout.LANDSCAPE -> return artworkBox(layout, widthDp, heightDp, fontScale, null, topBarDp).heightDp
            // Centered in its share, with the side margin on each side: the whole share put it against the titles.
            RemoteLayout.WIDE ->
                widthDp * PlayerConstants.REMOTE_WIDE_ARTWORK_FRACTION - 2 * PlayerConstants.REMOTE_HORIZONTAL_PADDING_DP
        }
        val byHeight = heightDp - chromeHeight(layout, fontScale, topBarDp)
        // Upright, the maximum grows with the window: a tablet's artwork takes the share of it a phone's does.
        val largest = if (layout == RemoteLayout.PORTRAIT) {
            maxOf(PlayerConstants.REMOTE_ARTWORK_MAX_DP, widthDp * PlayerConstants.REMOTE_PORTRAIT_ARTWORK_MAX_SHARE)
        } else {
            PlayerConstants.REMOTE_ARTWORK_MAX_DP
        }
        return minOf(byWidth, byHeight).coerceIn(PlayerConstants.REMOTE_ARTWORK_MIN_DP, largest)
    }

    /**
     * How far the couched titles may rise above their slot (capsAtTop): the height the column, at least [columnDp] tall
     * and centered in [viewportDp], leaves above itself with [slotsDp] and [gapsDp] in it. Past it, the scrolling view
     * cuts them.
     */
    fun titlesLiftRoom(viewportDp: Double, columnDp: Double, slotsDp: Double, gapsDp: Double): Double =
        ((viewportDp - maxOf(columnDp, slotsDp + gapsDp)) / 2).coerceAtLeast(0.0)

    /**
     * How far the top bar reaches past the side margins, start and end, so the ink of its first and last
     * buttons meets them rather than their boxes' air.
     */
    fun topBarInkInsets(end: RemoteTopBarEnd): Pair<Double, Double> =
        PlayerConstants.REMOTE_CHEVRON_INK_INSET_DP to when (end) {
            RemoteTopBarEnd.MORE -> PlayerConstants.REMOTE_MORE_INK_INSET_DP
            RemoteTopBarEnd.TRACK_BUTTON -> PlayerConstants.REMOTE_TRACK_BUTTON_INK_INSET_DP
            RemoteTopBarEnd.TARGET -> 0.0
        }
}

/**
 * Where a failure is said: on a veil over the image, or, under an image too small for the message and its capsule, on
 * a panel as wide as the image's place. Twin: RemoteFailureLayout in RemoteLayout.swift.
 */
enum class RemoteFailureLayout {
    VEIL, PANEL;

    /**
     * What the failure leaves free at its bottom while the skip band shows on the image's bottom edge: the band, and for
     * the panel, at the bottom of the artwork's box, the space under an image shorter than the box.
     */
    fun skipBandRoom(artworkHeightDp: Double, imageHeightDp: Double): Double =
        PlayerConstants.REMOTE_SKIP_BANNER_HEIGHT_DP + if (this == PANEL) (artworkHeightDp - imageHeightDp) / 2 else 0.0

    companion object {
        fun of(imageWidthDp: Double, imageHeightDp: Double): RemoteFailureLayout =
            if (imageWidthDp < PlayerConstants.REMOTE_FAILURE_VEIL_MIN_WIDTH_DP ||
                imageHeightDp < PlayerConstants.REMOTE_FAILURE_VEIL_MIN_HEIGHT_DP
            ) {
                PANEL
            } else {
                VEIL
            }

        /**
         * How far a message too long for its lines shrinks: from [scaled], its size at the phone's text size, down to
         * [size], its size at 100 %. 1 at 100 % and under: it keeps its size.
         */
        fun messageMinShare(size: Double, scaled: Double): Double = minOf(1.0, size / scaled)
    }
}

/**
 * Where the technical info card is drawn: over the artwork, or in the middle of the screen when the artwork has no room
 * for it. Twin: TechnicalInfoPlace in RemoteLayout.swift.
 */
enum class TechnicalInfoPlace {
    ARTWORK, SCREEN;

    companion object {
        /**
         * Null while it is not [asked] for, or waits for a [failure] (null when none): under a veil the two texts would
         * mix, and in the middle of the screen it would hide the panel. [room] is what it may take around the artwork.
         */
        fun of(asked: Boolean, failure: RemoteFailureLayout?, room: RemoteBox, textScale: Double): TechnicalInfoPlace? {
            val scale = maxOf(1.0, textScale)
            // The card is no wider in the middle of the screen: at that width the artwork will do, whatever the text.
            val fullWidth = PlayerConstants.TECHNICAL_INFO_WIDTH_DP + 2 * PlayerConstants.REMOTE_TECHNICAL_INFO_INSET_DP
            val fits = room.widthDp >= minOf(PlayerConstants.REMOTE_TECHNICAL_INFO_MIN_ARTWORK_WIDTH_DP * scale, fullWidth) &&
                room.heightDp >= PlayerConstants.REMOTE_TECHNICAL_INFO_MIN_ARTWORK_HEIGHT_DP * scale
            return when {
                !asked || failure == RemoteFailureLayout.VEIL -> null
                fits -> ARTWORK
                failure != null -> null
                else -> SCREEN
            }
        }
    }
}

/**
 * The remote screen's colors, ARGB, from the tint JS sends (remoteTint): the background's top and bottom and the
 * active color. A missing or unreadable tint gives the neutral background and REMOTE_ACTIVE_COLOR, the screen as it
 * stands before JS knows the artwork's color; half a background falls back whole. Twin: RemoteColors in
 * RemoteLayout.swift.
 */
data class RemoteColors(val top: Long, val bottom: Long, val accent: Long) {
    companion object {
        private val HEX = Regex("^#[0-9A-Fa-f]{6}$")

        fun of(top: String?, bottom: String?, accent: String?): RemoteColors {
            val background = argb(top)?.let { t -> argb(bottom)?.let { b -> t to b } }
            return RemoteColors(
                top = background?.first ?: PlayerConstants.REMOTE_TINT_NEUTRAL_TOP,
                bottom = background?.second ?: PlayerConstants.REMOTE_TINT_NEUTRAL_BOTTOM,
                accent = argb(accent) ?: PlayerConstants.REMOTE_ACTIVE_COLOR,
            )
        }

        /** `#RRGGBB` as opaque ARGB; anything else is null. */
        private fun argb(hex: String?): Long? =
            hex?.takeIf { HEX.matches(it) }?.let { 0xFF000000 or it.substring(1).toLong(16) }
    }
}

/** The six slots every layout places (design §3.1). Twin: RemoteSlot in RemoteLayout.swift. */
enum class RemoteSlot { HEADER, ARTWORK, TITLES, BAR, TRANSPORT, BOTTOM_ROW }

/**
 * Where a layout puts the slots: a bar across the top, the slot beside the rest (the artwork, on the left), the
 * column, top to bottom, and a band across the bottom. Couched and wide, the header and the bottom row's buttons
 * share the top bar, and the titles, the bar and the transport stand beside the image. [spaces] are the column's
 * indices where the free height goes, shared equally when the column is taller than its slots (`column.size`:
 * after the last): upright above and below the artwork, the rest kept together at the bottom as Spotify's player
 * does; couched before the bar and the transport, so the column as tall as the image has the titles level with its
 * top and the transport with its bottom; wide above and below the three, which stand together level with the image.
 */
data class RemoteArrangement(
    val topBar: List<RemoteSlot>,
    val beside: RemoteSlot?,
    val column: List<RemoteSlot>,
    val bottom: List<RemoteSlot>,
    val spaces: List<Int>,
) {
    /** The fixed gap above the column's slot [index]: none above the first, the wider one beside the transport. */
    fun gapAbove(index: Int): Double = when {
        index <= 0 -> 0.0
        column[index] == RemoteSlot.TRANSPORT || column[index - 1] == RemoteSlot.TRANSPORT ->
            PlayerConstants.REMOTE_TRANSPORT_SLOT_GAP_DP
        else -> PlayerConstants.REMOTE_SLOT_GAP_DP
    }

    /**
     * The gaps above the column's slots when the slots, [slotsDp] tall in all, and the fixed gaps outgrow
     * [viewportDp]: the gaps give way, all by the same share, so the column scrolls only once they are gone, and no
     * slot shrinks. With room, or before the slots are measured (0), the design's gaps. Twin: fittingGaps in
     * RemoteLayout.swift.
     */
    fun fittingGaps(viewportDp: Double, slotsDp: Double): List<Double> {
        val design = column.indices.map { gapAbove(it) }
        val total = design.sum()
        if (total <= 0.0) return design
        val share = ((viewportDp - slotsDp) / total).coerceIn(0.0, 1.0)
        return design.map { it * share }
    }

    companion object {
        private val upright = listOf(
            RemoteSlot.HEADER, RemoteSlot.ARTWORK, RemoteSlot.TITLES,
            RemoteSlot.BAR, RemoteSlot.TRANSPORT, RemoteSlot.BOTTOM_ROW,
        )

        fun of(layout: RemoteLayout): RemoteArrangement = when (layout) {
            RemoteLayout.PORTRAIT -> RemoteArrangement(
                emptyList(), null, upright, emptyList(),
                listOf(upright.indexOf(RemoteSlot.ARTWORK), upright.indexOf(RemoteSlot.TITLES)),
            )
            RemoteLayout.LANDSCAPE -> RemoteArrangement(
                topBar = listOf(RemoteSlot.HEADER, RemoteSlot.BOTTOM_ROW),
                beside = RemoteSlot.ARTWORK,
                column = listOf(RemoteSlot.TITLES, RemoteSlot.BAR, RemoteSlot.TRANSPORT),
                bottom = emptyList(),
                spaces = listOf(1, 2),
            )
            RemoteLayout.WIDE -> of(RemoteLayout.LANDSCAPE).let { it.copy(spaces = listOf(0, it.column.size)) }
        }
    }
}

/** The transport's buttons, the chrome's sizes, and the gap between them: narrower upright, to fit the width. */
data class RemoteTransport(val sideDp: Double, val seekDp: Double, val playDp: Double, val gapDp: Double) {
    /** The gap between [count] buttons [buttonsDp] wide in all, in a row [widthDp] wide (fittingGap). */
    fun fittingGap(widthDp: Double, buttonsDp: Double, count: Int): Double = fittingGap(widthDp, buttonsDp, count, gapDp)

    companion object {
        /**
         * [gap] when the row has room for it, less when it has not, never under 0: the gap gives way so that no
         * button shrinks. Five buttons upright (348 at the 20 gap) are wider than a 360dp phone's column (312),
         * and the wide column (0.55w - 48) is under the 372 the 28 gap asks for below about 763. Twin:
         * RemoteTransport.fittingGap in RemoteLayout.swift.
         */
        fun fittingGap(width: Double, buttons: Double, count: Int, gap: Double): Double =
            if (count < 2) gap else ((width - buttons) / (count - 1)).coerceIn(0.0, gap)

        fun of(layout: RemoteLayout) = RemoteTransport(
            sideDp = PlayerConstants.REMOTE_BUTTON_SMALL_DP,
            seekDp = PlayerConstants.REMOTE_BUTTON_MEDIUM_DP,
            playDp = PlayerConstants.REMOTE_BUTTON_PLAY_DP,
            gapDp = if (layout == RemoteLayout.PORTRAIT) {
                PlayerConstants.REMOTE_TRANSPORT_GAP_PORTRAIT_DP
            } else {
                PlayerConstants.REMOTE_TRANSPORT_GAP_DP
            },
        )
    }
}

/** What lights up in the active color on the remote screen (design §3.3). */
object RemoteActive {
    /** Subtitles are on when the chosen entry is a real track: "None" is SUBTITLES_OFF, -1, on the JS side. */
    fun subtitlesOn(selectedIndex: Int?): Boolean = selectedIndex != null && selectedIndex >= 0
}

/**
 * The remote "more" menu: what ChromeCapabilities leaves of the local one, quality and chapters. With neither, its
 * button is not drawn, as it would open an empty menu. The audio screen's has the technical info at least. Twin:
 * RemoteMore in RemoteLayout.swift.
 */
object RemoteMore {
    fun shows(chapters: Int, qualities: Int, audio: Boolean = false): Boolean = audio || chapters > 0 || qualities > 0
}

/** What TalkBack says for the remote screen's own controls. */
object RemoteSpeech {
    /** The TV button: the TV's name, or the Cast label when it has none, then the session state, as on iOS. */
    fun targetButton(name: String?, label: String, state: String): String = "${name ?: label}, $state"
}
