package expo.modules.backgrounddownloader

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException

/** Encrypts what must not be on disk in clear. Neither call throws. */
internal interface SecretBox {
  /** Changes when the key was replaced: what was sealed before no longer opens. */
  val renewals: Int

  /** Null when the device cannot encrypt. */
  fun seal(text: String): String?

  /** Null when it can no longer be read. */
  fun open(sealed: String): String?
}

/** A download that failed for good, until the app takes note. It has no secret left. */
internal data class FailedTransfer(
  val destinationPath: String,
  val itemId: String?,
  val failure: TransferFailure,
  val keptBytes: Long,
  val failedAt: Long
)

internal data class SavedQueue(
  val downloads: List<QueuedDownload> = emptyList(),
  val failed: List<FailedTransfer> = emptyList()
)

/**
 * The queue on disk. Address and headers are encrypted one download at a time, so that a lost key
 * costs the addresses and not the queue. Not thread safe.
 */
internal class DownloadQueueStore(private val file: File, private val box: SecretBox) {
  /** What is already encrypted: the queue is written far more often than an address changes. */
  private var sealedAccess = emptyMap<DownloadAccess, String>()

  private var renewals = box.renewals

  /** What did not open, by destination. The key may only be out of reach until the next launch. */
  private var unopened = emptyMap<String, String>()

  /** Whatever can be read. A damaged file is an empty queue, a damaged entry is skipped alone. */
  fun load(): SavedQueue {
    val root = try {
      JSONObject(file.readText())
    } catch (e: IOException) {
      return SavedQueue()
    } catch (e: JSONException) {
      return SavedQueue()
    }
    val sealed = mutableMapOf<DownloadAccess, String>()
    val closed = mutableMapOf<String, String>()
    val downloads = readEach(root.optJSONArray("queue")) { entry ->
      val download = readDownload(entry)
      val secret = entry.stringOrNull("access") ?: return@readEach download
      val access = box.open(secret)?.let(::readAccess)
      if (access != null) sealed[access] = secret else closed[download.destinationPath] = secret
      download.copy(access = access)
    }
    sealedAccess = sealed
    unopened = closed
    return SavedQueue(downloads, readEach(root.optJSONArray("failed"), ::readFailed))
  }

  /** False when it could not be written, a full disk for one. The last saved queue is then kept. */
  fun save(queue: SavedQueue): Boolean {
    var sealed = sealEach(queue)
    if (box.renewals != renewals) {
      renewals = box.renewals
      sealedAccess = emptyMap()
      sealed = sealEach(queue)
    }
    sealedAccess = sealed
    unopened = unopened.filterKeys { path ->
      queue.downloads.any { it.destinationPath == path && it.access == null }
    }

    val root = JSONObject()
      .put("queue", JSONArray(queue.downloads.map { download ->
        val secret = download.access?.let(sealed::get) ?: unopened[download.destinationPath]
        write(download).putOpt("access", secret)
      }))
      .put("failed", JSONArray(queue.failed.map(::write)))
    return writeAtomically(root.toString())
  }

  private fun sealEach(queue: SavedQueue): Map<DownloadAccess, String> {
    val sealed = mutableMapOf<DownloadAccess, String>()
    for (access in queue.downloads.mapNotNull { it.access }) {
      (sealedAccess[access] ?: box.seal(write(access).toString()))?.let { sealed[access] = it }
    }
    return sealed
  }

  private fun writeAtomically(text: String): Boolean {
    val written = File("${file.path}.tmp")
    return try {
      file.parentFile?.mkdirs()
      FileOutputStream(written).use {
        it.write(text.toByteArray())
        // Orders the bytes before the rename, or a power cut could leave an empty queue.
        it.fd.sync()
      }
      written.renameTo(file)
    } catch (e: IOException) {
      false
    }
  }

  private fun write(access: DownloadAccess) =
    JSONObject().put("url", access.url).put("headers", JSONObject(access.headers))

  private fun readAccess(text: String): DownloadAccess? = try {
    val json = JSONObject(text)
    DownloadAccess(json.getString("url"), json.getJSONObject("headers").toStringMap())
  } catch (e: JSONException) {
    null
  }

  // putOpt leaves a null out.
  private fun write(download: QueuedDownload) = JSONObject()
    .put("destinationPath", download.destinationPath)
    .putOpt("itemId", download.details.itemId)
    .putOpt("title", download.details.title)
    .put("labels", JSONObject(download.details.labels))
    .put("estimatedTotalBytes", download.details.estimatedTotalBytes)
    .put("transcoded", download.transcoded)
    .put("allowMetered", download.allowMetered)
    .putOpt("retry", download.retry?.let(::write))
    .put("state", download.state.name)
    .put("keptBytes", download.keptBytes)
    .put("reachedBytes", download.reachedBytes)
    .put("totalBytes", download.totalBytes)
    .put("attempts", download.attempts)
    .put("tries", download.tries)
    .putOpt("retryAt", download.retryAt)
    .putOpt("cutAt", download.cutAt)
    .putOpt("failsAt", download.failsAt)
    .put("restarted", download.restarted)

  private fun readDownload(json: JSONObject) = QueuedDownload(
    destinationPath = json.getString("destinationPath"),
    access = null,
    details = DownloadDetails(
      itemId = json.stringOrNull("itemId"),
      title = json.stringOrNull("title"),
      labels = json.getJSONObject("labels").toStringMap(),
      estimatedTotalBytes = json.getLong("estimatedTotalBytes")
    ),
    transcoded = json.getBoolean("transcoded"),
    allowMetered = json.getBoolean("allowMetered"),
    retry = json.optJSONObject("retry")?.let(::readPolicy),
    state = QueueState.valueOf(json.getString("state")),
    keptBytes = json.getLong("keptBytes"),
    reachedBytes = json.getLong("reachedBytes"),
    totalBytes = json.getLong("totalBytes"),
    attempts = json.getInt("attempts"),
    tries = json.getInt("tries"),
    retryAt = json.longOrNull("retryAt"),
    cutAt = json.longOrNull("cutAt"),
    failsAt = json.longOrNull("failsAt"),
    restarted = json.getBoolean("restarted")
  )

  private fun write(policy: RetryPolicy) = JSONObject()
    .put("limit", policy.limit)
    .put("delaysMs", JSONArray(policy.delaysMs))
    .put("intervalMs", policy.intervalMs)
    .put("networkLossGraceMs", policy.networkLossGraceMs)

  private fun readPolicy(json: JSONObject): RetryPolicy {
    val delays = json.getJSONArray("delaysMs")
    return RetryPolicy(
      limit = json.getInt("limit"),
      delaysMs = (0 until delays.length()).map(delays::getLong),
      intervalMs = json.getLong("intervalMs"),
      networkLossGraceMs = json.getLong("networkLossGraceMs")
    )
  }

  private fun write(failed: FailedTransfer) = JSONObject()
    .put("destinationPath", failed.destinationPath)
    .putOpt("itemId", failed.itemId)
    .put("kind", failed.failure.kind.name)
    .putOpt("status", failed.failure.status)
    .put("keptBytes", failed.keptBytes)
    .put("failedAt", failed.failedAt)

  private fun readFailed(json: JSONObject) = FailedTransfer(
    destinationPath = json.getString("destinationPath"),
    itemId = json.stringOrNull("itemId"),
    failure = TransferFailure(
      TransferFailure.Kind.valueOf(json.getString("kind")),
      json.longOrNull("status")?.toInt()
    ),
    keptBytes = json.getLong("keptBytes"),
    failedAt = json.getLong("failedAt")
  )

  private fun <T> readEach(array: JSONArray?, read: (JSONObject) -> T): List<T> =
    (0 until (array?.length() ?: 0)).mapNotNull { index ->
      try {
        read(array!!.getJSONObject(index))
      } catch (e: JSONException) {
        null
      } catch (e: IllegalArgumentException) {
        // A state or a kind that this version does not know.
        null
      }
    }

  private fun JSONObject.stringOrNull(name: String) = if (isNull(name)) null else getString(name)

  private fun JSONObject.longOrNull(name: String) = if (isNull(name)) null else getLong(name)

  private fun JSONObject.toStringMap() = keys().asSequence().associateWith(::getString)
}
