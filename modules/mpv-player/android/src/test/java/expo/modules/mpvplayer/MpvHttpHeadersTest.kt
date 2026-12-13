package expo.modules.mpvplayer

import org.junit.Assert.assertEquals
import org.junit.Test

class MpvHttpHeadersTest {
    private val clear = listOf("no-osd", "change-list", "http-header-fields", "clr", "")

    @Test
    fun aCommaStaysInsideOneHeaderAndTheListIsReplaced() {
        val commands = mutableListOf<List<String>>()
        val send: (Array<String>) -> Unit = { commands.add(it.toList()) }

        replaceMpvHttpHeaders(
            linkedMapOf("User-Agent" to "Browser (KHTML, like Gecko)", "Accept-Language" to "en"),
            send,
        )
        replaceMpvHttpHeaders(null, send)

        assertEquals(
            listOf(
                clear,
                listOf("no-osd", "change-list", "http-header-fields", "append", "User-Agent: Browser (KHTML, like Gecko)"),
                listOf("no-osd", "change-list", "http-header-fields", "append", "Accept-Language: en"),
                clear,
            ),
            commands,
        )
    }

    @Test
    fun anEmptyMapAlsoClearsTheList() {
        val commands = mutableListOf<List<String>>()
        replaceMpvHttpHeaders(emptyMap()) { commands.add(it.toList()) }
        assertEquals(listOf(clear), commands)
    }
}
