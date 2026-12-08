package expo.modules.mpvplayer

import java.io.File
import java.security.KeyStore
import java.security.cert.X509Certificate
import java.util.Base64

/**
 * The CAs the app trusts, written as a PEM file for mpv's tls-ca-file.
 *
 * mpv 0.42 opens https sources, HLS segments and external subtitles included,
 * through curl on mbedtls, which has no CA store on Android. The app's own
 * requests trust the system CAs and the ones the user added
 * (plugins/network_security_config.xml); AndroidCAStore lists exactly those,
 * without the system CAs the user turned off.
 */
internal object MpvTrustAnchors {
    private const val FILE_NAME = "mpv-ca.pem"

    /** Parses every certificate of the store: keep it off the main thread. */
    fun androidCertificates(): List<X509Certificate> {
        val store = KeyStore.getInstance("AndroidCAStore").apply { load(null) }
        // Sorted, so an unchanged store gives the same bytes.
        return store.aliases().toList().sorted().mapNotNull { store.getCertificate(it) as? X509Certificate }
    }

    /**
     * Writes the CAs [read] returns to [dir], which must be app-private, and
     * returns the file; null when there is no CA to write.
     */
    fun write(dir: File, read: () -> List<X509Certificate>, warn: (String) -> Unit): File? {
        val file = File(dir, FILE_NAME)
        val temp = File(dir, "$FILE_NAME.tmp")
        return try {
            val certificates = read()
            check(certificates.isNotEmpty()) { "the store has no CA" }
            val pem = pemOf(certificates)
            if (!file.isFile || file.readText() != pem) {
                // Renamed into place: a reader never sees half a file.
                temp.writeText(pem)
                check(temp.renameTo(file)) { "could not rename ${temp.name}" }
            }
            file
        } catch (e: Exception) {
            // The previous file could still trust a CA the user removed.
            file.delete()
            temp.delete()
            warn("No CA file for mpv (${e.message}), https streams will not open")
            null
        }
    }

    /**
     * Runs [export], then [start] with the file it gave, or null when it
     * threw: a start never posted would hold the mpv ownership until the
     * process dies. Nothing it throws leaves the worker, since an Error
     * reaching the thread's uncaught handler ends the app; without the file
     * the check stays on and https fails instead.
     */
    fun exportThen(export: () -> File?, warn: (String) -> Unit, start: (File?) -> Unit) {
        var file: File? = null
        try {
            file = export()
        } catch (t: Throwable) {
            warn("No CA file for mpv (${t.javaClass.simpleName}: ${t.message}), https streams will not open")
        } finally {
            start(file)
        }
    }

    private fun pemOf(certificates: List<X509Certificate>): String {
        val encoder = Base64.getMimeEncoder(64, "\n".toByteArray())
        return certificates.joinToString("") {
            "-----BEGIN CERTIFICATE-----\n${encoder.encodeToString(it.encoded)}\n-----END CERTIFICATE-----\n"
        }
    }
}
