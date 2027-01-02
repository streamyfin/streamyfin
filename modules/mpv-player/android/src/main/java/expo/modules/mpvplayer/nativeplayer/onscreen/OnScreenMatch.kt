package expo.modules.mpvplayer.nativeplayer.onscreen

import kotlin.math.abs
import kotlin.math.sqrt

/**
 * The numbers of who is on screen, those of the Apple player (OnScreenMatch.swift): the shared cases in
 * tests/native/Fixtures/on-screen-match.json hold both to them. Measured with this player's models on the same
 * 1,000 frames of ten films and episodes: as many faces named as there, and about 1.6 % of the names wrong.
 */
internal object OnScreenConstants {
    /** Two faces at least this alike are one person. */
    const val SAME_FACE = 0.35f

    /** Smaller faces, as a share of the picture's height, are left alone. */
    const val MIN_FACE_HEIGHT = 0.05f

    /** A person stays listed this long, in the film's seconds, after they were last seen. */
    const val HOLD_SEC = 4.0

    /** How often a new picture is looked at while the controls are up. */
    const val INTERVAL_MS = 1_000L

    /** People shown at once, at most. */
    const val MAX_SHOWN = 5

    /**
     * No chip to go by as on Apple's: the first portraits are timed instead, and past this for one the names are
     * off. A cast is some fifteen portraits, so at the limit the names take ten seconds to come, once a title.
     */
    const val MAX_PORTRAIT_MS = 700L

    /** How many portraits are timed, after the first, which also loads the models. The middle one counts. */
    const val TIMED_PORTRAITS = 3
}

/** A face as a direction in the model's space: two faces of one person point the same way. */
internal class FaceEmbedding(raw: FloatArray) {
    private val values: FloatArray

    init {
        var sum = 0f
        for (value in raw) sum += value * value
        val length = sqrt(sum)
        values = if (length > 0) FloatArray(raw.size) { raw[it] / length } else raw
    }

    /** -1 to 1, the cosine of the angle between the two. */
    fun similarity(other: FaceEmbedding): Float {
        var sum = 0f
        for (i in values.indices) sum += values[i] * other.values[i]
        return sum
    }
}

/** A cast member's portrait, read. */
internal class Portrait(val id: String, val face: FaceEmbedding)

/**
 * Which cast member each face is. A person is in a picture once, so the surest pair goes first and takes both its
 * face and its person out.
 */
internal fun matchFaces(faces: List<FaceEmbedding>, people: List<Portrait>): List<String> {
    class Pair(val face: Int, val id: String, val score: Float)

    val pairs = faces.flatMapIndexed { index, face -> people.map { Pair(index, it.id, face.similarity(it.face)) } }
        .filter { it.score >= OnScreenConstants.SAME_FACE }
        .sortedByDescending { it.score }
    val usedFaces = mutableSetOf<Int>()
    val found = mutableListOf<String>()
    for (pair in pairs) {
        if (pair.face in usedFaces || pair.id in found) continue
        usedFaces += pair.face
        found += pair.id
    }
    return found
}

/** Who was seen when, by the film's clock, so the list neither flickers at every cut nor survives a seek. */
internal class OnScreenTracker {
    private class Sighting(val id: String, var at: Double)

    private val seen = mutableListOf<Sighting>()

    /**
     * Those in a picture at [position], with the film at [now]. A person already listed keeps their place. A
     * picture kept from before a skip says nothing about now, and must not push out who is in the current one.
     */
    fun saw(ids: List<String>, position: Double, now: Double) {
        seen.removeAll { abs(now - it.at) > OnScreenConstants.HOLD_SEC }
        if (abs(now - position) > OnScreenConstants.HOLD_SEC) return
        for (id in ids) {
            val known = seen.firstOrNull { it.id == id }
            // A picture from just before may be looked at after a newer one.
            if (known != null) known.at = maxOf(known.at, position) else seen += Sighting(id, position)
        }
    }

    fun listed(position: Double): List<String> =
        seen.filter { abs(position - it.at) <= OnScreenConstants.HOLD_SEC }.map { it.id }

    fun clear() = seen.clear()
}
