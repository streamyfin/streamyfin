package expo.modules.mpvplayer.nativeplayer.onscreen

import java.io.File
import kotlin.math.hypot
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/**
 * Replays the cases it shares with the Apple player (tests/native/Fixtures/on-screen-match.json). Robolectric only
 * provides a real org.json.
 */
@RunWith(RobolectricTestRunner::class)
class OnScreenMatchTest {
    private val cases = JSONObject(
        File(System.getProperty("nativeSubtitleFixtures") ?: error("nativeSubtitleFixtures is not set"), "on-screen-match.json")
            .readText(),
    )

    private fun JSONObject.cases(key: String) = getJSONArray(key).let { list ->
        assertTrue(list.length() > 0)
        (0 until list.length()).map { list.getJSONObject(it) }
    }

    private fun JSONArray.strings() = (0 until length()).map { getString(it) }
    private fun JSONArray.floats() = FloatArray(length()) { getDouble(it).toFloat() }

    /** Points as x and y in turn. */
    private fun JSONArray.points() = FloatArray(length() * 2) { getJSONArray(it / 2).getDouble(it % 2).toFloat() }

    @Test
    fun theNumbersAreThoseOfTheApplePlayer() {
        val shared = cases.getJSONObject("constants")
        assertEquals(shared.getDouble("sameFace").toFloat(), OnScreenConstants.SAME_FACE)
        assertEquals(shared.getDouble("minFaceHeight").toFloat(), OnScreenConstants.MIN_FACE_HEIGHT)
        assertEquals(shared.getDouble("hold"), OnScreenConstants.HOLD_SEC, 0.0)
        assertEquals((shared.getDouble("interval") * 1_000).toLong(), OnScreenConstants.INTERVAL_MS)
        assertEquals(shared.getInt("maxShown"), OnScreenConstants.MAX_SHOWN)
    }

    @Test
    fun facesGetTheNamesOfTheCastMembersTheyAreMostLike() {
        for (case in cases.cases("matching")) {
            val people = case.getJSONObject("people")
            val portraits = people.keys().asSequence().sorted()
                .map { Portrait(it, FaceEmbedding(people.getJSONArray(it).floats())) }.toList()
            val faces = case.getJSONArray("faces").let { list ->
                (0 until list.length()).map { FaceEmbedding(list.getJSONArray(it).floats()) }
            }
            assertEquals(case.getString("name"), case.getJSONArray("found").strings(), matchFaces(faces, portraits))
        }
    }

    @Test
    fun aPersonStaysListedForTheHold() {
        for (case in cases.cases("tracker")) {
            val name = case.getString("name")
            val tracker = OnScreenTracker()
            val steps = case.cases("steps")
            for (step in steps) {
                val now = step.getDouble("now")
                if (step.has("saw")) tracker.saw(step.getJSONArray("saw").strings(), step.getDouble("at"), now)
                if (step.has("listed")) {
                    assertEquals("$name, at $now", step.getJSONArray("listed").strings(), tracker.listed(now))
                }
            }
            tracker.clear()
            assertEquals("$name: cleared", emptyList<String>(), tracker.listed(steps.last().getDouble("now")))
        }
    }

    @Test
    fun aFaceIsTurnedIntoTheModelsSquare() {
        for (case in cases.cases("alignment")) {
            val name = case.getString("name")
            val points = case.getJSONArray("points").points()
            val template = case.getJSONArray("template").points()
            val back = Alignment.of(points, template)
            assertEquals(name, case.getBoolean("lands"), back != null)
            if (back == null) continue
            for (i in points.indices step 2) {
                val x = back.a * points[i] - back.b * points[i + 1] + back.dx
                val y = back.b * points[i] + back.a * points[i + 1] + back.dy
                assertTrue("$name: $x, $y", hypot(x - template[i], y - template[i + 1]) < 0.001)
            }
        }
    }
}
