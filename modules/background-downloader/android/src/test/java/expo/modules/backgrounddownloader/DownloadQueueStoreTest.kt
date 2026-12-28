package expo.modules.backgrounddownloader

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** Stands for the Keystore: what it seals cannot be read, and its key can be lost. */
internal class FakeSecretBox : SecretBox {
  var sealed = 0
  var works = true
  private var key = 1

  fun loseKey() {
    key++
  }

  override val renewals get() = key

  override fun seal(text: String): String? {
    if (!works) return null
    sealed++
    return "$key:${text.reversed()}"
  }

  override fun open(sealed: String): String? =
    sealed.takeIf { works && it.startsWith("$key:") }?.substringAfter(':')?.reversed()
}

class DownloadQueueStoreTest {
  @get:Rule
  val folder = TemporaryFolder()

  private val box = FakeSecretBox()
  private lateinit var file: File

  @Before
  fun setUp() {
    file = File(folder.root, "queue/downloads-queue.json")
  }

  /** A new one each time, as after the process died. */
  private fun store() = DownloadQueueStore(file, box)

  private fun save(vararg downloads: QueuedDownload) =
    assertTrue(store().save(SavedQueue(downloads.toList())))

  @Test
  fun `a queue is read back as it was, in its order`() {
    val waiting = managed("b").copy(
      details = DownloadDetails("b", "Title b", mapOf("queued" to "En attente"), 5_000),
      transcoded = true, allowMetered = false, state = QueueState.WAITING_SERVER, keptBytes = 10,
      reachedBytes = 20, totalBytes = 30, attempts = 1, tries = 2, retryAt = 3, cutAt = 4,
      failsAt = 5, restarted = true
    )
    val bare = QueuedDownload("/files/c.mp4", DownloadAccess("https://media.test/c", emptyMap()))
    val queue = SavedQueue(
      listOf(waiting, managed("a"), bare),
      listOf(
        FailedTransfer("/files/d.mp4", "d", TransferFailure(TransferFailure.Kind.HTTP, 404), 7, 8),
        FailedTransfer("/files/e.mp4", null, TransferFailure.CUT, 0, 9)
      )
    )

    assertTrue(store().save(queue))

    assertEquals(queue, store().load())
  }

  @Test
  fun `nothing was saved yet`() {
    assertEquals(SavedQueue(), store().load())
  }

  @Test
  fun `the address and the headers are not readable in the file`() {
    save(managed("a"))

    val text = file.readText()
    for (secret in listOf("media.test", "X-Proxy", "secret")) assertFalse(secret, secret in text)
  }

  @Test
  fun `without a way to encrypt them, they are left out`() {
    box.works = false
    save(managed("a"))

    assertFalse("media.test" in file.readText())
    assertEquals(listOf(managed("a").copy(access = null)), store().load().downloads)
  }

  @Test
  fun `a lost key costs the address, not the download`() {
    save(managed("a").copy(keptBytes = 10), managed("b"))
    box.loseKey()

    val downloads = store().load().downloads
    assertEquals(listOf("a", "b"), downloads.map { it.details.itemId })
    assertTrue(downloads.all { it.access == null })
    assertEquals(10, downloads.first().keptBytes)
  }

  @Test
  fun `a key that is out of reach for a moment does not cost the address`() {
    save(managed("a"))
    box.works = false
    val store = store()
    val queue = store.load()
    assertNull(queue.downloads.single().access)
    assertTrue(store.save(queue))
    box.works = true

    assertEquals(managed("a").access, store().load().downloads.single().access)
  }

  @Test
  fun `the secrets of a download that left the queue leave the file`() {
    val store = store()
    store.save(SavedQueue(listOf(managed("a"))))
    val sealed = box.seal("x")!!.substringBefore(':') + ":"
    assertTrue(sealed in file.readText())

    store.save(SavedQueue(emptyList(), listOf(FailedTransfer("/files/a.mp4", "a", TransferFailure.OTHER, 0, 1))))

    assertFalse(sealed in file.readText())
    assertEquals(listOf(file.name), file.parentFile!!.list()!!.toList())
  }

  @Test
  fun `an address is encrypted once, not at each write`() {
    val store = store()
    store.save(SavedQueue(listOf(managed("a"), managed("b"))))
    store.save(SavedQueue(listOf(managed("a").copy(totalBytes = 9), managed("b"))))
    assertEquals(2, box.sealed)

    val reopened = store()
    reopened.save(reopened.load())
    assertEquals(2, box.sealed)
  }

  @Test
  fun `a damaged file is an empty queue, and can be written again`() {
    file.parentFile!!.mkdirs()
    for (text in listOf("", "{\"queue\":[{", "[]", "\u0000\u0000")) {
      file.writeText(text)
      assertEquals(text, SavedQueue(), store().load())
    }
    save(managed("a"))
    assertEquals(1, store().load().downloads.size)
  }

  @Test
  fun `a damaged entry is skipped alone`() {
    save(managed("a"), managed("b"), managed("c"))
    val root = JSONObject(file.readText())
    root.getJSONArray("queue").getJSONObject(1).put("state", "GONE")
    file.writeText(root.toString())

    assertEquals(listOf("a", "c"), store().load().downloads.map { it.details.itemId })
  }

  @Test
  fun `a write that fails says so and keeps the last one`() {
    save(managed("a"))
    // A folder in the way of the file that is written first.
    File("${file.path}.tmp").mkdirs()

    assertFalse(store().save(SavedQueue(listOf(managed("b")))))
    assertEquals("a", store().load().downloads.single().details.itemId)
  }

  @Test
  fun `a key replaced along the way takes the addresses known here with it`() {
    val store = store()
    store.save(SavedQueue(listOf(managed("a"))))
    box.loseKey()
    store.save(SavedQueue(listOf(managed("a"), managed("b"))))

    assertEquals(
      listOf(managed("a").access, managed("b").access),
      store().load().downloads.map { it.access }
    )
  }
}
