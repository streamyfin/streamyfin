package expo.modules.backgrounddownloader

import java.io.File

/**
 * The transfers that the app starts outside of the queue, for its music: at once, a single try,
 * and nothing kept. They end with the app that asked, which is the [QueueListener] of each.
 */
internal class DirectDownloads(
  private val nextTaskId: () -> Int,
  private val execute: (() -> Unit) -> Unit,
  /** How many there are, after each change. Under the lock. */
  private val onCount: (Int) -> Unit,
  private val newTransfer: (TransferRequest, (Long, Long) -> Unit) -> Transfer
) {
  private class Direct(
    val download: QueuedDownload,
    val owner: QueueListener,
    val keepsService: Boolean
  ) {
    lateinit var transfer: Transfer
    var hasStarted = false
  }

  private val lock = Any()

  /** A cancelled one is not in here any more, even while its transfer still stops. */
  private val running = mutableMapOf<Int, Direct>()

  /** The task whose files are at each destination: the last one asked for, until it is over. */
  private val owners = mutableMapOf<String, Int>()

  /** @param download its access is known. */
  fun start(
    download: QueuedDownload,
    owner: QueueListener,
    keepsService: Boolean = true
  ): Int = synchronized(lock) {
    val access = requireNotNull(download.access)
    val taskId = nextTaskId()
    val direct = Direct(download, owner, keepsService)
    val request = TransferRequest(
      access.url, File(download.destinationPath), access.headers, transcoded = false, resume = false
    )
    direct.transfer = newTransfer(request) { bytesWritten, totalBytes ->
      synchronized(lock) { progressed(taskId, bytesWritten, totalBytes) }
    }
    running[taskId] = direct
    owners[download.destinationPath] = taskId
    countChanged(direct)
    execute {
      val result = direct.transfer.runGuarded()
      synchronized(lock) { ended(taskId, direct, result) }
    }
    taskId
  }

  /** @return false when the task is not one of these. */
  fun cancel(taskId: Int): Boolean = synchronized(lock) {
    val direct = running.remove(taskId) ?: return false
    direct.transfer.stop()
    countChanged(direct)
    true
  }

  /** @param owner null for all of them. */
  fun stopAll(owner: QueueListener? = null) = synchronized(lock) {
    running.filterValues { owner == null || it.owner === owner }.keys.forEach(::cancel)
  }

  fun active(): List<ActiveDownload> = synchronized(lock) {
    running.mapNotNull { (taskId, direct) ->
      val download = direct.download
      download.access?.let {
        ActiveDownload(taskId, it.url, download.details.itemId, download.destinationPath, "running")
      }
    }
  }

  // Everything below assumes the lock is held.

  private fun countChanged(direct: Direct) {
    if (direct.keepsService) onCount(running.values.count { it.keepsService })
  }

  private fun progressed(taskId: Int, bytesWritten: Long, totalBytes: Long) {
    val direct = running[taskId] ?: return
    if (!direct.hasStarted) {
      direct.hasStarted = true
      direct.owner.onStarted(taskId, direct.download)
    }
    direct.owner.onProgress(taskId, direct.download, bytesWritten, totalBytes)
  }

  private fun ended(taskId: Int, direct: Direct, result: TransferResult) {
    val download = direct.download
    val isWanted = running.remove(taskId) != null
    val path = download.destinationPath
    // Asked for again before this one was done stopping: the files are the other one's.
    if (owners[path] == taskId) {
      owners.remove(path)
      // Too late to stop it: nobody wants that file any more.
      if (!isWanted && result == TransferResult.Completed) File(path).delete()
      if (result != TransferResult.Completed) PartialFile(File(path)).discard()
    }
    if (!isWanted) return
    when (result) {
      TransferResult.Completed -> direct.owner.onCompleted(taskId, download)
      is TransferResult.Failed ->
        direct.owner.onFailed(taskId, download, result.failure, 0, result.message)
      // Only a cancel stops one, and it is then not wanted.
      is TransferResult.Stopped -> Unit
    }
    countChanged(direct)
  }
}
