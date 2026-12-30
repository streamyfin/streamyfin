package expo.modules.mpvplayer.nativeplayer

/**
 * The length the bar shows while a stream opens, before the player has read the file's own: a bar at 0% beside a
 * resume time read as a jump to the start. The same rule as iOS (OpeningLength.swift).
 */
internal object OpeningLength {
    /**
     * [sameItem]: a swap of the item already playing (an audio track, a burned-in subtitle, a quality), which keeps
     * the length [shown]. Another item opens at the length the server gives it ([hint]), none when it gives none. A
     * live channel has no length.
     */
    fun value(sameItem: Boolean, shown: Double, hint: Double?, isLive: Boolean): Double = when {
        isLive -> 0.0
        sameItem -> shown
        hint != null && hint.isFinite() && hint > 0 -> hint
        else -> 0.0
    }
}
