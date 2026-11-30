@file:OptIn(androidx.media3.common.util.UnstableApi::class)

package expo.modules.mpvplayer.nativeplayer.engine

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.text.Cue
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.DefaultSubtitleParserFactory
import androidx.media3.extractor.text.SubtitleParser
import java.util.Arrays

/**
 * Pure, player-independent subtitle cue timeline parsed via Media3's text
 * parsers. Feeds [ExoPlayerEngine]'s caption funnel so mid-play
 * `addSubtitleFile` calls never rebuild the `MediaItem` or re-prepare the
 * playing stream.
 */
class SidecarCueTrack internal constructor(
    rawEntries: List<CuesWithTiming>,
) {
    private val entries: List<CuesWithTiming>
    private val boundaries: LongArray

    init {
        val sorted = rawEntries
            .filter { it.startTimeUs != C.TIME_UNSET }
            .sortedBy { it.startTimeUs }

        // Resolve unset durations before dropping empty-cue entries so an
        // explicit empty cue still terminates the preceding open-ended cue.
        val normalized = ArrayList<CuesWithTiming>(sorted.size)
        for (i in sorted.indices) {
            val entry = sorted[i]
            if (entry.cues.isEmpty()) continue
            val durationUs = if (entry.durationUs != C.TIME_UNSET) {
                entry.durationUs
            } else {
                val nextStartUs = nextDistinctStartUs(sorted, i)
                if (nextStartUs != C.TIME_UNSET) nextStartUs - entry.startTimeUs else C.TIME_UNSET
            }
            if (durationUs != C.TIME_UNSET && durationUs <= 0L) continue
            normalized.add(CuesWithTiming(entry.cues, entry.startTimeUs, durationUs))
        }
        entries = normalized

        val boundarySet = LinkedHashSet<Long>(normalized.size * 2)
        for (entry in normalized) {
            boundarySet.add(entry.startTimeUs)
            if (entry.endTimeUs != C.TIME_UNSET) {
                boundarySet.add(entry.endTimeUs)
            }
        }
        val sortedBoundaries = boundarySet.toLongArray()
        Arrays.sort(sortedBoundaries)
        boundaries = sortedBoundaries
    }

    /** Every cue active at [positionUs] (`[startTimeUs, endTimeUs)`), overlaps allowed. */
    fun cuesAt(positionUs: Long): List<Cue> {
        if (entries.isEmpty()) return emptyList()
        var result: MutableList<Cue>? = null
        for (entry in entries) {
            if (entry.startTimeUs > positionUs) break
            if (entry.endTimeUs == C.TIME_UNSET || positionUs < entry.endTimeUs) {
                if (result == null) result = ArrayList(entry.cues.size)
                result.addAll(entry.cues)
            }
        }
        return result ?: emptyList()
    }

    /** Next start or end boundary strictly after [positionUs], or null past the last one. */
    fun nextBoundaryAfter(positionUs: Long): Long? {
        if (boundaries.isEmpty()) return null
        val idx = Arrays.binarySearch(boundaries, positionUs)
        val nextIdx = if (idx >= 0) idx + 1 else -idx - 1
        return if (nextIdx < boundaries.size) boundaries[nextIdx] else null
    }

    internal val isEmpty: Boolean get() = entries.isEmpty()

    companion object {
        private val parserFactory = DefaultSubtitleParserFactory()

        fun parse(bytes: ByteArray, mimeType: String): SidecarCueTrack? {
            if (bytes.isEmpty()) return null
            val format = Format.Builder()
                .setSampleMimeType(mimeType)
                .build()
            if (!parserFactory.supportsFormat(format)) return null
            val collected = mutableListOf<CuesWithTiming>()
            try {
                val parser = parserFactory.create(format)
                parser.parse(bytes, SubtitleParser.OutputOptions.allCues()) { cuesWithTiming ->
                    collected.add(cuesWithTiming)
                }
            } catch (_: Exception) {
                return null
            }
            val track = SidecarCueTrack(collected)
            return if (track.isEmpty) null else track
        }

        private fun nextDistinctStartUs(sorted: List<CuesWithTiming>, fromIndex: Int): Long {
            val currentStart = sorted[fromIndex].startTimeUs
            for (j in fromIndex + 1 until sorted.size) {
                if (sorted[j].startTimeUs > currentStart) {
                    return sorted[j].startTimeUs
                }
            }
            return C.TIME_UNSET
        }
    }
}
