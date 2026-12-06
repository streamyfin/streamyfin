package expo.modules.mpvplayer

import java.io.File
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import okhttp3.tls.HeldCertificate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MpvTrustAnchorsTest {
    @get:Rule
    val dir = TemporaryFolder()

    private val warnings = mutableListOf<String>()
    private val systemCa = ca("System CA")
    private val userCa = ca("User CA")

    private fun ca(name: String): X509Certificate =
        HeldCertificate.Builder().commonName(name).certificateAuthority(0).build().certificate

    private fun write(read: () -> List<X509Certificate>) = MpvTrustAnchors.write(dir.root, read, warnings::add)

    private fun readBack(file: File): List<X509Certificate> = file.inputStream().use { input ->
        CertificateFactory.getInstance("X.509").generateCertificates(input).map { it as X509Certificate }
    }

    // mpv reads the file as a PEM bundle: every CA of the store must come back out of it.
    @Test
    fun writesEveryCaAsPem() {
        val file = write { listOf(systemCa, userCa) }

        assertEquals(listOf(systemCa, userCa), file?.let(::readBack))
        assertEquals(emptyList<String>(), warnings)
    }

    // A CA the user removed leaves mpv's trust at the next player start.
    @Test
    fun dropsACaTheUserRemoved() {
        write { listOf(systemCa, userCa) }

        val file = write { listOf(systemCa) }

        assertEquals(listOf(systemCa), file?.let(::readBack))
    }

    // Keeping the previous file could still trust a removed CA: https fails instead, and the log says why.
    @Test
    fun leavesNoFileWhenTheStoreGivesNoCa() {
        val failedReads = listOf<() -> List<X509Certificate>>({ error("keystore unavailable") }, { emptyList() })
        for (read in failedReads) {
            write { listOf(systemCa) }

            assertNull(write(read))
            assertFalse(File(dir.root, "mpv-ca.pem").exists())
        }
        assertEquals(2, warnings.size)
    }

    // A start that is never posted keeps the mpv ownership until the process dies: every later player stays black.
    // What the export throws stays on its worker: an Error reaching the thread's uncaught handler ends the app.
    @Test
    fun startsWithoutTheFileWhenTheExportDies() {
        val started = mutableListOf<File?>()

        for (failure in listOf(OutOfMemoryError("pem"), IllegalStateException("no-backup dir"))) {
            MpvTrustAnchors.exportThen({ throw failure }, warnings::add, started::add)
        }

        assertEquals(listOf<File?>(null, null), started)
        assertEquals(2, warnings.size)
    }
}
