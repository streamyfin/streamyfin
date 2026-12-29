package expo.modules.mpvplayer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class MpvYtdlOptionTest {
    private val set = mutableListOf<Pair<String, String>>()
    private val warnings = mutableListOf<String>()

    // A stream that failed to open (http 500 on an empty file) had mpv's ytdl hook
    // fork the app to look for yt-dlp, and fdsan aborted the app.
    @Test
    fun turnsOffTheYtdlHook() {
        applyMpvYtdlOption({ name, value -> set.add(name to value); 0 }, warnings::add)

        assertEquals(listOf("ytdl" to "no"), set)
        assertEquals(emptyList<String>(), warnings)
    }

    // A refused option leaves the hook on; the app log is the only place that says so.
    @Test
    fun saysWhenMpvRefusesIt() {
        applyMpvYtdlOption({ _, _ -> -5 }, warnings::add)

        assertEquals(1, warnings.size)
        assertTrue(warnings[0], warnings[0].contains("ytdl"))
    }

    // The audio engine once left the hook on: set where every handle is made, no engine can.
    @Test
    fun everyHandleIsMadeWithTheHookOff() {
        val creators = File("src/main/java").walk().filter { it.extension == "kt" }.filter { file ->
            file.readLines().any { "LibMPV.create(" in it && !it.trimStart().startsWith("*") }
        }.toList()

        assertEquals(listOf("MPVLib.kt"), creators.map { it.name })
        val create = creators.single().readText().substringAfter("fun create(").substringBefore("return wrapper")
        assertTrue("MPVLib.create leaves mpv's ytdl hook on", "applyMpvYtdlOption(" in create)
    }
}
