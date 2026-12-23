package expo.modules.backgrounddownloader

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.IBinder
import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

data class DownloadTaskInfo(
  val url: String,
  val destinationPath: String?,
  val itemId: String? = null,
  /** Custom proxy auth headers for a server behind an access gateway. */
  val headers: Map<String, String>? = null
)

private data class QueuedDownload(
  val url: String,
  val destinationPath: String?,
  val itemId: String?,
  val headers: Map<String, String>?
)

private data class PausedDownload(
  val url: String,
  val destinationPath: String?,
  /** The task that was paused, if any. JS may still cancel by it before it hears of the pause. */
  val taskId: Int? = null
)

class BackgroundDownloaderModule : Module() {
  companion object {
    private const val TAG = "BackgroundDownloader"
  }

  private val context
    get() = requireNotNull(appContext.reactContext)

  private val downloadManager = OkHttpDownloadManager()

  /// Guards all mutable download state below. The module is entered from the JS thread (function
  /// bodies) and from OkHttp dispatcher threads (download callbacks); the collections must never
  /// be touched from two of them at once. Methods suffixed `Locked` assume the lock is held.
  private val stateLock = Any()
  private val downloadTasks = mutableMapOf<Int, DownloadTaskInfo>()
  private val downloadQueue = mutableListOf<QueuedDownload>()
  /// Paused downloads by item id. While any is here the queue is held, as on iOS. Only in memory:
  /// after a process death JS hands each pause back with restorePausedDownload, and resuming finds
  /// the .part file on its own.
  private val pausedDownloads = mutableMapOf<String, PausedDownload>()
  /// Counts the cancels of each paused item. A resume waits for the paused writer outside the
  /// lock, and a cancel in that wait must stop it: otherwise it would start a transfer for an item
  /// the user dropped, possibly next to a fresh start of the same item.
  private val pauseCancels = mutableMapOf<String, Int>()
  private var taskIdCounter = 1

  @Volatile
  private var downloadService: DownloadService? = null
  @Volatile
  private var serviceBound = false

  private val serviceConnection = object : ServiceConnection {
    override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
      Log.d(TAG, "Service connected")
      val binder = service as DownloadService.DownloadServiceBinder
      synchronized(stateLock) {
        downloadService = binder.getService()
        serviceBound = true
        // bindService is async, so the first download could not reach the service.
        syncServiceLocked()
      }
    }

    override fun onServiceDisconnected(name: ComponentName?) {
      Log.d(TAG, "Service disconnected")
      downloadService = null
      serviceBound = false
    }
  }

  override fun definition() = ModuleDefinition {
    Name("BackgroundDownloader")

    Events(
      "onDownloadProgress",
      "onDownloadComplete",
      "onDownloadError",
      "onDownloadStarted",
      "onDownloadPaused"
    )

    OnCreate {
      Log.d(TAG, "Module created")
    }

    OnDestroy {
      Log.d(TAG, "Module destroyed")
      downloadManager.cancelAllDownloads()
      if (serviceBound) {
        try {
          context.unbindService(serviceConnection)
          serviceBound = false
        } catch (e: Exception) {
          Log.e(TAG, "Error unbinding service: ${e.message}")
        }
      }
    }

    // `metadata` carries the iOS Live Activity payload; here only `itemId` is used, echoed back in
    // events so JS can correlate them without a taskId bookkeeping layer. The parameter must exist
    // on both platforms regardless — JS always passes three arguments.
    AsyncFunction("startDownload") { urlString: String, destinationPath: String?, metadata: Map<String, Any?>?, headers: Map<String, String>?, promise: Promise ->
      try {
        val taskId = synchronized(stateLock) {
          startDownloadLocked(urlString, destinationPath, metadata?.get("itemId") as? String, headers)
        }
        promise.resolve(taskId)
      } catch (e: Exception) {
        promise.reject("DOWNLOAD_ERROR", "Failed to start download: ${e.message}", e)
      }
    }

    AsyncFunction("enqueueDownload") { urlString: String, destinationPath: String?, metadata: Map<String, Any?>?, headers: Map<String, String>?, promise: Promise ->
      try {
        Log.d(TAG, "Enqueuing download: url=${redactCredentials(urlString)}")

        val taskId = synchronized(stateLock) {
          // Add to queue
          val wasEmpty = downloadQueue.isEmpty()
          downloadQueue.add(
            QueuedDownload(
              url = urlString,
              destinationPath = destinationPath,
              itemId = metadata?.get("itemId") as? String,
              headers = headers
            )
          )
          Log.d(TAG, "Queue size: ${downloadQueue.size}")

          // If queue was empty and no active downloads, start processing immediately
          if (wasEmpty && downloadTasks.isEmpty()) {
            processNextInQueueLocked()
          } else {
            // Return placeholder taskId for queued items
            -1
          }
        }
        promise.resolve(taskId)
      } catch (e: Exception) {
        promise.reject("DOWNLOAD_ERROR", "Failed to enqueue download: ${e.message}", e)
      }
    }

    Function("cancelDownload") { taskId: Int ->
      Log.d(TAG, "Cancelling download: taskId=$taskId")
      synchronized(stateLock) {
        downloadManager.cancelDownload(taskId)
        downloadTasks.remove(taskId)
        // Native may have paused the task itself (connection lost) before JS heard of it, and JS
        // cancels by the task id it still has. The pause must go too, or it holds the queue with
        // no card left to resume or cancel it from.
        pausedDownloads.entries.firstOrNull { it.value.taskId == taskId }?.let { (itemId, paused) ->
          pausedDownloads.remove(itemId)
          pauseCancels[itemId] = (pauseCancels[itemId] ?: 0) + 1
          paused.destinationPath?.let { downloadManager.discardPartial(it) }
        }
        // Process next item in queue after cancellation
        processNextInQueueLocked()
        syncServiceLocked()
      }
    }

    // "kept", "discarded" (stopped, but it has to start again: a transcode) or "failed".
    AsyncFunction("pauseDownload") { taskId: Int, promise: Promise ->
      val result = synchronized(stateLock) {
        val info = downloadTasks[taskId]
        val itemId = info?.itemId
        if (info == null || itemId == null) {
          "failed"
        } else {
          when (val kept = downloadManager.pauseDownload(taskId)) {
            null -> "failed"
            else -> {
              downloadTasks.remove(taskId)
              pausedDownloads[itemId] = PausedDownload(info.url, info.destinationPath, taskId)
              syncServiceLocked()
              if (kept) "kept" else "discarded"
            }
          }
        }
      }
      promise.resolve(result)
    }

    AsyncFunction("resumeDownload") { itemId: String, urlString: String, destinationPath: String?, metadata: Map<String, Any?>?, headers: Map<String, String>?, promise: Promise ->
      try {
        requireNotNull(destinationPath) { "no destination path" }
        val cancelsBefore = synchronized(stateLock) { pauseCancels[itemId] ?: 0 }
        // Outside the lock: the paused writer reports progress, which takes it, before it closes.
        // A writer that does not close in time fails the resume rather than racing a second
        // writer on the same .part: the pause stays, and JS can offer resume again.
        check(downloadManager.awaitWriter(destinationPath)) { "previous writer is still closing" }
        val taskId = synchronized(stateLock) {
          check((pauseCancels[itemId] ?: 0) == cancelsBefore) { "cancelled while resuming" }
          // No pause to resume — a cancel that landed before cancelsBefore was read has
          // already removed it. Starting anyway would resurrect a cancelled item (and the
          // started handler would cancel the new task without discarding its partial), so
          // fail the resume instead: JS sees the record is gone and stays silent.
          val paused = checkNotNull(pausedDownloads.remove(itemId)) { "no paused download to resume" }
          try {
            startDownloadLocked(urlString, destinationPath, itemId, headers, resume = true)
          } catch (e: Exception) {
            // Still paused: the queue stays held and JS keeps a card to resume or cancel from.
            pausedDownloads[itemId] = paused
            throw e
          }
        }
        promise.resolve(taskId)
      } catch (e: Exception) {
        promise.reject("DOWNLOAD_ERROR", "Failed to resume download: ${e.message}", e)
      }
    }

    // A pause JS still has but this process never saw (the pause map dies with the process).
    // Reconciliation hands it back before re-enqueueing anything, so the queue stays held.
    Function("restorePausedDownload") { itemId: String, urlString: String, destinationPath: String? ->
      synchronized(stateLock) {
        if (!pausedDownloads.containsKey(itemId)) {
          pausedDownloads[itemId] = PausedDownload(urlString, destinationPath)
        }
      }
    }

    AsyncFunction("cancelPausedDownload") { itemId: String, destinationPath: String?, promise: Promise ->
      try {
        // The pause goes first, under the lock, so a resume that already passed its wait either
        // lands before this (and is found as the active task below) or after (and finds its
        // pause gone). A transfer a racing resume just started for this item is cancelled too:
        // discarding its .part under a live writer would corrupt whatever comes next.
        val (activeTaskId, path) = synchronized(stateLock) {
          pauseCancels[itemId] = (pauseCancels[itemId] ?: 0) + 1
          val paused = pausedDownloads.remove(itemId)
          val active = downloadTasks.entries.firstOrNull { it.value.itemId == itemId }
          // Removed from the task map NOW, before the writer wait: an interruption landing in
          // between must find no task to pause, or it would resurrect a paused entry for a
          // download JS has already cancelled -- holding the queue with no card to reach it by.
          if (active != null) {
            downloadTasks.remove(active.key)
          }
          active?.key to (paused?.destinationPath ?: destinationPath ?: active?.value?.destinationPath)
        }
        if (activeTaskId != null) {
          downloadManager.cancelDownload(activeTaskId)
        }
        // Outside the lock, as in resume: the writer reports progress through it before closing.
        // A writer that outlasts the wait is still discarded under, best effort: the alternative
        // (keeping the pause alive) would strand a download JS has already cancelled.
        if (path != null && !downloadManager.awaitWriter(path)) {
          Log.w(TAG, "Paused writer still closing while its partial is discarded: itemId=$itemId")
        }
        synchronized(stateLock) {
          // JS passes the path too: after a process death this map has forgotten the pause.
          path?.let { downloadManager.discardPartial(it) }
          processNextInQueueLocked()
          syncServiceLocked()
        }
        promise.resolve(null)
      } catch (e: Exception) {
        promise.reject("DOWNLOAD_ERROR", "Failed to cancel paused download: ${e.message}", e)
      }
    }

    Function("cancelQueuedDownload") { url: String ->
      synchronized(stateLock) {
        // Remove from queue by URL
        downloadQueue.removeAll { queuedItem ->
          queuedItem.url == url
        }
        Log.d(TAG, "Removed queued download: ${redactCredentials(url)}, queue size: ${downloadQueue.size}")
      }
    }

    Function("cancelAllDownloads") {
      Log.d(TAG, "Cancelling all downloads")
      // Under the lock: a resume past its writer wait takes this lock to start its transfer, and
      // must land either before (and be cancelled here) or after (and find its pause gone).
      // Lock order is stateLock, then the manager's callLock.
      synchronized(stateLock) {
        downloadManager.cancelAllDownloads()
        downloadTasks.clear()
        downloadQueue.clear()
        pausedDownloads.forEach { (itemId, paused) ->
          pauseCancels[itemId] = (pauseCancels[itemId] ?: 0) + 1
          paused.destinationPath?.let { downloadManager.discardPartial(it) }
        }
        pausedDownloads.clear()
      }
      stopDownloadService()
    }

    AsyncFunction("getActiveDownloads") { promise: Promise ->
      try {
        // Running and queued are snapshotted under one lock, so an item mid-transition
        // (dequeued and started) can never be missing from both lists.
        val downloads = synchronized(stateLock) {
          val running = downloadTasks.map { (taskId, taskInfo) ->
            val entry = mutableMapOf<String, Any>(
              "taskId" to taskId,
              "url" to taskInfo.url,
              "state" to "running"
            )
            taskInfo.itemId?.let { entry["itemId"] = it }
            taskInfo.destinationPath?.let { entry["destinationPath"] = it }
            entry
          }
          val queued = downloadQueue.map { queuedItem ->
            val entry = mutableMapOf<String, Any>(
              "taskId" to -1,
              "url" to queuedItem.url,
              "state" to "queued"
            )
            queuedItem.itemId?.let { entry["itemId"] = it }
            queuedItem.destinationPath?.let { entry["destinationPath"] = it }
            entry
          }
          val paused = pausedDownloads.map { (itemId, pausedItem) ->
            val entry = mutableMapOf<String, Any>(
              "taskId" to -1,
              "url" to pausedItem.url,
              "itemId" to itemId,
              "state" to "paused"
            )
            pausedItem.destinationPath?.let {
              entry["destinationPath"] = it
              // Whether a resume continues the bytes on disk: the same pair a resume needs.
              // JS resets the card's progress when this is false, so a pause that kept
              // nothing never shows a percentage the next resume cannot reach.
              entry["kept"] = downloadManager.hasContinuablePartial(it)
            }
            entry
          }
          running + queued + paused
        }
        promise.resolve(downloads)
      } catch (e: Exception) {
        promise.reject("ERROR", "Failed to get active downloads: ${e.message}", e)
      }
    }
  }

  private fun startDownloadLocked(
    urlString: String,
    destinationPath: String?,
    itemId: String?,
    headers: Map<String, String>? = null,
    resume: Boolean = false
  ): Int {
    val taskId = taskIdCounter++

    if (destinationPath == null) {
      throw IllegalArgumentException("Destination path is required")
    }

    downloadTasks[taskId] = DownloadTaskInfo(
      url = urlString,
      destinationPath = destinationPath,
      itemId = itemId,
      headers = headers
    )

    // Start foreground service if not running
    startDownloadService()
    syncServiceLocked()

    Log.d(TAG, "Starting download: taskId=$taskId, url=${redactCredentials(urlString)}")

    // Start the download with OkHttp. A synchronous throw here (an invalid URL or header) must
    // not leave the registered task behind: nothing would ever remove it, and the queue would
    // wait on a transfer that does not exist. The started event goes out only after the call is
    // enqueued: announcing a task that never started left JS marking the download downloading
    // (and, on a failed resume, having lost its paused record to resume from).
    try {
      downloadManager.startDownload(
      taskId = taskId,
      url = urlString,
      destinationPath = destinationPath,
      headers = headers,
      resume = resume,
      onProgress = { bytesWritten, totalBytes ->
        handleProgress(taskId, itemId, bytesWritten, totalBytes)
      },
      onComplete = { filePath ->
        handleDownloadComplete(taskId, filePath)
      },
      onError = { error ->
        handleError(taskId, error)
      },
      onInterrupted = { reason, kept ->
        handleInterrupted(taskId, reason, kept)
      }
      )
      val payload = mutableMapOf<String, Any>(
        "taskId" to taskId,
        "url" to urlString
      )
      itemId?.let { payload["itemId"] = it }
      sendEvent("onDownloadStarted", payload)
    } catch (e: Exception) {
      downloadTasks.remove(taskId)
      syncServiceLocked()
      throw e
    }

    return taskId
  }

  private fun processNextInQueueLocked(): Int {
    // Check if queue has items
    if (downloadQueue.isEmpty()) {
      Log.d(TAG, "Queue is empty")
      return -1
    }

    // Check if there are active downloads (one at a time)
    if (downloadTasks.isNotEmpty()) {
      Log.d(TAG, "Active downloads in progress (${downloadTasks.size}), waiting...")
      return -1
    }

    // A paused download holds the queue until it is resumed or cancelled
    if (pausedDownloads.isNotEmpty()) {
      Log.d(TAG, "Queue held behind ${pausedDownloads.size} paused download(s)")
      return -1
    }

    // Get next item from queue
    val next = downloadQueue.removeAt(0)
    Log.d(TAG, "Processing next in queue: ${redactCredentials(next.url)}")

    return try {
      startDownloadLocked(next.url, next.destinationPath, next.itemId, next.headers)
    } catch (e: Exception) {
      Log.e(TAG, "Error processing queue item: ${e.message}", e)
      // Try to process next item
      processNextInQueueLocked()
    }
  }

  // Called from OkHttp dispatcher threads.

  private fun handleProgress(taskId: Int, itemId: String?, bytesWritten: Long, totalBytes: Long) {
    val progress = if (totalBytes > 0) {
      bytesWritten.toDouble() / totalBytes.toDouble()
    } else {
      0.0
    }

    // The item id is the caller's, captured when the download was started, not looked up in the
    // task map: the manager reports progress while holding its call lock, and taking the state
    // lock here would be the reverse of the order every pause path takes them in. It also keeps
    // the event correlated when a pause has just removed the task.
    if (itemId != null) {
      val progressPercent = (progress * 100).toInt()
      downloadService?.updateProgress("Downloading video", progressPercent)
    }

    val payload = mutableMapOf<String, Any>(
      "taskId" to taskId,
      "bytesWritten" to bytesWritten,
      "totalBytes" to totalBytes,
      "progress" to progress
    )
    itemId?.let { payload["itemId"] = it }
    sendEvent("onDownloadProgress", payload)
  }

  private fun handleDownloadComplete(taskId: Int, filePath: String) {
    val taskInfo = synchronized(stateLock) { downloadTasks[taskId] }

    if (taskInfo == null) {
      // Only a cancel removes the task info of a running transfer, so this one finished while
      // it was being cancelled: the last bytes were already read when the call was cancelled.
      // JS has dropped its record and gets no event for a cancelled task, so nothing would ever
      // remove the file.
      Log.d(TAG, "Download completed after it was cancelled, removing file: taskId=$taskId")
      File(filePath).delete()
      return
    }

    Log.d(TAG, "Download completed: taskId=$taskId, filePath=$filePath")

    val payload = mutableMapOf<String, Any>(
      "taskId" to taskId,
      "filePath" to filePath,
      "url" to taskInfo.url
    )
    taskInfo.itemId?.let { payload["itemId"] = it }
    sendEvent("onDownloadComplete", payload)

    synchronized(stateLock) {
      downloadTasks.remove(taskId)
      // Process next item in queue
      processNextInQueueLocked()
      syncServiceLocked()
    }
  }

  private fun handleError(taskId: Int, error: String) {
    val taskInfo = synchronized(stateLock) { downloadTasks[taskId] }

    Log.e(TAG, "Download error: taskId=$taskId, error=$error")

    val payload = mutableMapOf<String, Any>(
      "taskId" to taskId,
      "error" to error
    )
    taskInfo?.itemId?.let { payload["itemId"] = it }
    sendEvent("onDownloadError", payload)

    synchronized(stateLock) {
      downloadTasks.remove(taskId)
      // Process next item in queue even on error
      processNextInQueueLocked()
      syncServiceLocked()
    }
  }

  /**
   * The connection dropped and the manager kept the bytes: the download becomes a pause, as if the
   * user had tapped it, so it holds the queue (nothing else would get through offline either) and
   * resumes from where it stopped. Downloads with no item id have no pause to come back to, so
   * they fail as before.
   */
  private fun handleInterrupted(taskId: Int, reason: String, kept: Boolean) {
    val (info, itemId) = synchronized(stateLock) {
      val info = downloadTasks[taskId] ?: return
      val itemId = info.itemId
      if (itemId != null) {
        downloadTasks.remove(taskId)
        pausedDownloads[itemId] = PausedDownload(info.url, info.destinationPath, taskId)
        syncServiceLocked()
      }
      info to itemId
    }

    if (itemId == null) {
      info.destinationPath?.let { downloadManager.discardPartial(it) }
      handleError(taskId, reason)
      return
    }

    Log.w(TAG, "Connection lost, download paused: taskId=$taskId, reason=$reason, kept=$kept")
    sendEvent(
      "onDownloadPaused",
      mapOf("taskId" to taskId, "itemId" to itemId, "reason" to "connection", "kept" to kept)
    )
  }

  /** Assumes `stateLock` is held. */
  private fun syncServiceLocked() {
    downloadService?.syncActiveDownloads(downloadTasks.size)
  }

  private fun startDownloadService() {
    if (!serviceBound) {
      val intent = Intent(context, DownloadService::class.java)
      context.startForegroundService(intent)
      context.bindService(intent, serviceConnection, Context.BIND_AUTO_CREATE)
    }
  }

  private fun stopDownloadService() {
    val idle = synchronized(stateLock) { downloadTasks.isEmpty() }
    if (serviceBound && idle) {
      try {
        context.unbindService(serviceConnection)
        serviceBound = false
        downloadService = null

        val intent = Intent(context, DownloadService::class.java)
        context.stopService(intent)
      } catch (e: Exception) {
        Log.e(TAG, "Error stopping service: ${e.message}")
      }
    }
  }
}
