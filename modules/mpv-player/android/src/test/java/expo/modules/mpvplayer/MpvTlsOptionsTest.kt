package expo.modules.mpvplayer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MpvTlsOptionsTest {
    private val set = mutableListOf<Pair<String, String>>()
    private val warnings = mutableListOf<String>()
    private val record: (String, String) -> Int = { name, value -> set.add(name to value); 0 }

    // mpv 0.42 has no CA store on Android: it can only check certificates
    // against the CAs the app hands it.
    @Test
    fun checksCertificatesAgainstTheAppsCas() {
        applyMpvTlsOptions("/data/mpv-ca.pem", record, warnings::add)

        assertEquals(listOf("tls-verify" to "yes", "tls-ca-file" to "/data/mpv-ca.pem"), set)
        assertEquals(emptyList<String>(), warnings)
    }

    // Without the file, https fails like the app's own requests to a server it
    // does not trust, instead of opening with no check at all.
    @Test
    fun keepsCheckingWithoutACaFile() {
        applyMpvTlsOptions(null, record, warnings::add)

        assertEquals(listOf("tls-verify" to "yes"), set)
    }

    // A refused option changes what mpv trusts; the app log is the only place that says so.
    @Test
    fun saysWhenMpvRefusesAnOption() {
        applyMpvTlsOptions("/data/mpv-ca.pem", { _, _ -> -5 }, warnings::add)

        assertEquals(2, warnings.size)
        assertTrue(warnings[0], warnings[0].contains("tls-verify"))
        assertTrue(warnings[1], warnings[1].contains("tls-ca-file"))
    }
}
