package expo.modules.mpvplayer

import org.junit.Assert.*
import org.junit.Test

class MpvLogLevelTest {
    // mpv's levels, most severe first (mpv_request_log_messages).
    private val levels = listOf("no", "fatal", "error", "warn", "info", "status", "v", "debug", "trace")
    private val requested = mutableListOf<String>()
    private val warnings = mutableListOf<String>()

    // The session token reached logcat on every playback: libmpv printed mpv's
    // messages from "v" up, `Set property: http-header-fields=...` among them.
    @Test fun mpvIsAskedForNoMessageThatCanCarryAUrlOrAHeader() {
        applyMpvLogLevel({ requested += it; 0 }, { warnings += it })
        assertEquals(1, requested.size)
        // "Failed to open <url>" is an error; a refused choice or flag value is echoed as fatal.
        assertTrue(
            "${requested.single()} lets fatal messages through",
            levels.indexOf(requested.single()) in 0 until levels.indexOf("fatal"),
        )
        assertEquals(emptyList<String>(), warnings)
    }

    @Test fun aRefusedLevelIsReported() {
        applyMpvLogLevel({ -4 }, { warnings += it })
        assertEquals(1, warnings.size)
    }
}
