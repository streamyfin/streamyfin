package expo.modules.mpvplayer.nativeplayer.ui

import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class RemoteImageDiskCacheTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val dir by lazy { File(folder.root, "images") }

    private fun cache(maxBytes: Long = 1_000) = RemoteImageDiskCache(dir, maxBytes)

    private fun files() = dir.listFiles().orEmpty().toList()

    private fun image(size: Int, fill: Int = 7) = ByteArray(size) { fill.toByte() }

    /** Each file older than the next: the clock of a file system is too coarse for a test. */
    private fun RemoteImageDiskCache.writeAt(ms: Long, url: String, bytes: ByteArray) {
        val before = files().toSet()
        write(url, bytes)
        (files() - before).single().setLastModified(ms)
    }

    @Test
    fun whatWasWrittenIsReadBackByANewCache() {
        cache().write("https://a/1", image(100))
        assertArrayEquals(image(100), cache().read("https://a/1"))
        assertNull(cache().read("https://a/2"))
    }

    // An address can carry a token.
    @Test
    fun theAddressIsNotWrittenDown() {
        cache().write("https://a/1?api_key=secret", image(100))
        val file = files().single()
        assertFalse(file.name.contains("secret"))
        assertFalse(file.readText(Charsets.ISO_8859_1).contains("secret"))
    }

    @Test
    fun theOldestGoPastTheBound() {
        val cache = cache(maxBytes = 1_000)
        cache.writeAt(1_000, "a", image(400))
        cache.writeAt(2_000, "b", image(400))
        // Read again, the first is the one seen last.
        assertArrayEquals(image(400), cache.read("a"))
        cache.write("c", image(400))

        assertTrue(files().sumOf { it.length() } <= 1_000)
        assertNull(cache.read("b"))
        assertArrayEquals(image(400), cache.read("a"))
        assertArrayEquals(image(400), cache.read("c"))
    }

    @Test
    fun anImageLargerThanTheBoundIsNotKept() {
        val cache = cache(maxBytes = 1_000)
        cache.write("a", image(400))
        cache.write("b", image(2_000))
        assertNull(cache.read("b"))
        assertArrayEquals(image(400), cache.read("a"))
    }

    // Half an image still decodes, its bottom grey: it must not pass for the whole.
    @Test
    fun aCutOrAlteredFileCountsAsNoneAndGoes() {
        val cache = cache()
        for (damage in listOf<(ByteArray) -> ByteArray>({ it.copyOf(it.size / 2) }, { ByteArray(0) }, { it.also { b -> b[b.size - 1] = 0 } })) {
            cache.write("a", image(100))
            val file = files().single()
            file.writeBytes(damage(file.readBytes()))
            assertNull(cache.read("a"))
            assertEquals(emptyList<File>(), files())
        }
    }

    @Test
    fun aFolderThatCannotBeMadeKeepsNothing() {
        dir.writeText("a file in its place")
        cache().write("a", image(100))
        assertNull(cache().read("a"))
    }
}
