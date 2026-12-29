package expo.modules.mpvplayer.nativeplayer.ui

import java.io.File
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.zip.CRC32

/**
 * The server's images kept in [dir], [maxBytes] of files at most, the ones seen longest ago going first. A file is named
 * by its address's hash, since an address can carry a token, and starts with its content's checksum: half an image still
 * decodes, its bottom grey, so a cut file counts as none. Whatever fails here counts as none too, never as an error: the
 * image is then asked of the server.
 */
internal class RemoteImageDiskCache(private val dir: File, private val maxBytes: Long) {
    @Synchronized
    fun read(url: String): ByteArray? = runCatching {
        val file = fileOf(url)
        if (!file.isFile) return null
        val stored = file.readBytes()
        val image = stored.takeIf { it.size > Long.SIZE_BYTES }?.copyOfRange(Long.SIZE_BYTES, stored.size)
        if (image == null || ByteBuffer.wrap(stored).long != checksum(image)) {
            file.delete()
            return null
        }
        file.setLastModified(System.currentTimeMillis())
        image
    }.getOrNull()

    @Synchronized
    fun write(url: String, bytes: ByteArray) {
        val size = Long.SIZE_BYTES + bytes.size
        if (size > maxBytes) return
        runCatching {
            dir.mkdirs()
            fileOf(url).writeBytes(ByteBuffer.allocate(size).putLong(checksum(bytes)).put(bytes).array())
            trim()
        }
    }

    private fun trim() {
        // Read once: the date of a file must not change under the sort.
        val files = dir.listFiles().orEmpty().map { Triple(it, it.lastModified(), it.length()) }
        var total = files.sumOf { it.third }
        for ((file, _, length) in files.sortedBy { it.second }) {
            if (total <= maxBytes) return
            if (file.delete()) total -= length
        }
    }

    private fun checksum(bytes: ByteArray) = CRC32().apply { update(bytes) }.value

    private fun fileOf(url: String): File =
        File(dir, MessageDigest.getInstance("SHA-256").digest(url.toByteArray()).joinToString("") { "%02x".format(it) })
}
